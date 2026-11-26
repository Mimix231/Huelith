//! Shares the decoder and encoder's D3D11 device. The composited MP4 frame
//! stays on that device through RGB rendering and conversion to NV12.
use std::{collections::HashMap, mem::ManuallyDrop, sync::Arc};
use windows::{core::{s, Interface, PCSTR}, Win32::{
    Graphics::{Direct3D::{Fxc::D3DCompile, ID3DBlob, ID3DInclude, D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST},
        Direct3D11::*, Dxgi::Common::*},
    Media::MediaFoundation::{IMFDXGIBuffer, IMFSample},
}};
use crate::media::gpu_decode::D3dDecodeDevice;
use super::retained_gpu::Filter;

const SHADER: &str = include_str!("dxgi_composite.hlsl");

fn shader(entry:PCSTR, profile:PCSTR)->Result<Vec<u8>,String> {
    let mut code=None;
    let mut errors=None;
    let result=unsafe { D3DCompile(SHADER.as_ptr().cast(),SHADER.len(),s!("Huelith DXGI composite"),
        None,None::<&ID3DInclude>,entry,profile,1<<15,0,&mut code,Some(&mut errors)) };
    let read_blob=|blob:ID3DBlob| unsafe {
        std::slice::from_raw_parts(blob.GetBufferPointer().cast::<u8>(),blob.GetBufferSize()).to_vec()
    };
    result.map_err(|error|errors.map(read_blob)
        .map(|bytes|String::from_utf8_lossy(&bytes).into_owned()).unwrap_or_else(||error.to_string()))?;
    code.map(read_blob).ok_or_else(||"Shader compiler returned no code".into())
}

fn texture(device:&ID3D11Device,width:u32,height:u32,format:DXGI_FORMAT,bind:D3D11_BIND_FLAG)
    ->Result<ID3D11Texture2D,String> {
    let mut texture=None;
    unsafe {device.CreateTexture2D(&D3D11_TEXTURE2D_DESC {
        Width:width, Height:height, MipLevels:1, ArraySize:1, Format:format,
        SampleDesc:DXGI_SAMPLE_DESC{Count:1,Quality:0}, Usage:D3D11_USAGE_DEFAULT,
        BindFlags:bind.0 as u32, ..Default::default()
    },None,Some(&mut texture))}.map_err(|error|error.to_string())?;
    texture.ok_or_else(||"Could not allocate a D3D11 texture".into())
}

pub(super) fn sample_texture(sample:&IMFSample)->Result<(ID3D11Texture2D,u32),String> {
    let buffer=unsafe{sample.GetBufferByIndex(0)}.map_err(|error|error.to_string())?;
    let dxgi=buffer.cast::<IMFDXGIBuffer>().map_err(|_|"Video decoder did not provide a GPU surface")?;
    let mut raw=std::ptr::null_mut();
    unsafe{dxgi.GetResource(&ID3D11Texture2D::IID,&mut raw)}.map_err(|error|error.to_string())?;
    if raw.is_null(){return Err("GPU sample returned no texture".into());}
    let texture=unsafe{ID3D11Texture2D::from_raw(raw)};
    let index=unsafe{dxgi.GetSubresourceIndex()}.map_err(|error|error.to_string())?;
    Ok((texture,index))
}

struct Input {
    size:(u32,u32), format:DXGI_FORMAT,
    texture:ID3D11Texture2D, view:ID3D11ShaderResourceView,
    last_pixels:Option<Arc<Vec<u8>>>,
}

pub(super) enum Pixels<'a> { Surface(ID3D11Texture2D,u32), Rgba(&'a Arc<Vec<u8>>) }

pub(super) struct Compositor {
    device:D3dDecodeDevice,
    vertex:ID3D11VertexShader, pixel:ID3D11PixelShader, constants:ID3D11Buffer,
    sampler:ID3D11SamplerState, raster:ID3D11RasterizerState, blend:ID3D11BlendState,
    output:ID3D11RenderTargetView, viewport:D3D11_VIEWPORT,
    inputs:HashMap<String,Input>, cubes:HashMap<String,ID3D11ShaderResourceView>,
    video_device:ID3D11VideoDevice, video_context:ID3D11VideoContext1,
    processor:ID3D11VideoProcessor, processor_enum:ID3D11VideoProcessorEnumerator,
    processor_input:ID3D11VideoProcessorInputView,
}

impl Compositor {
    pub fn new(device:D3dDecodeDevice,width:u32,height:u32,fps:u32)->Result<Self,String> {
        let vs=shader(s!("vertex_main"),s!("vs_5_0"))?;
        let ps=shader(s!("pixel_main"),s!("ps_5_0"))?;
        let (mut vertex,mut pixel,mut constants,mut sampler,mut raster,mut blend,mut output)=(None,None,None,None,None,None,None);
        let gpu=&device.device;
        let rgba=texture(gpu,width,height,DXGI_FORMAT_B8G8R8A8_UNORM,D3D11_BIND_RENDER_TARGET)?;
        let video_device=gpu.cast::<ID3D11VideoDevice>().map_err(|error|error.to_string())?;
        let video_context=device.context.cast::<ID3D11VideoContext1>().map_err(|error|error.to_string())?;
        let rate=DXGI_RATIONAL{Numerator:fps,Denominator:1};
        let mut processor_input=None;
        let processor_enum;
        let processor;
        // The context's multithread protection is enabled for decoder and
        // encoder callbacks. All compositor commands are issued in order.
        unsafe {
            let mut init=|| -> windows::core::Result<_> {
                gpu.CreateVertexShader(&vs,None::<&ID3D11ClassLinkage>,Some(&mut vertex))?;
                gpu.CreatePixelShader(&ps,None::<&ID3D11ClassLinkage>,Some(&mut pixel))?;
                gpu.CreateBuffer(&D3D11_BUFFER_DESC {ByteWidth:96,Usage:D3D11_USAGE_DEFAULT,
                    BindFlags:D3D11_BIND_CONSTANT_BUFFER.0 as u32,..Default::default()},None,Some(&mut constants))?;
                gpu.CreateSamplerState(&D3D11_SAMPLER_DESC {Filter:D3D11_FILTER_MIN_MAG_LINEAR_MIP_POINT,
                    AddressU:D3D11_TEXTURE_ADDRESS_CLAMP,AddressV:D3D11_TEXTURE_ADDRESS_CLAMP,
                    AddressW:D3D11_TEXTURE_ADDRESS_CLAMP,ComparisonFunc:D3D11_COMPARISON_NEVER,
                    MaxLOD:f32::MAX,..Default::default()},Some(&mut sampler))?;
                gpu.CreateRasterizerState(&D3D11_RASTERIZER_DESC {FillMode:D3D11_FILL_SOLID,
                    CullMode:D3D11_CULL_NONE,DepthClipEnable:true.into(),..Default::default()},Some(&mut raster))?;
                let mut desc=D3D11_BLEND_DESC::default();
                desc.RenderTarget[0]=D3D11_RENDER_TARGET_BLEND_DESC {BlendEnable:true.into(),SrcBlend:D3D11_BLEND_ONE,
                    DestBlend:D3D11_BLEND_INV_SRC_ALPHA,BlendOp:D3D11_BLEND_OP_ADD,SrcBlendAlpha:D3D11_BLEND_ONE,
                    DestBlendAlpha:D3D11_BLEND_INV_SRC_ALPHA,BlendOpAlpha:D3D11_BLEND_OP_ADD,
                    RenderTargetWriteMask:D3D11_COLOR_WRITE_ENABLE_ALL.0 as u8};
                gpu.CreateBlendState(&desc,Some(&mut blend))?;
                gpu.CreateRenderTargetView(&rgba,None,Some(&mut output))?;
                let enumeration=video_device.CreateVideoProcessorEnumerator(&D3D11_VIDEO_PROCESSOR_CONTENT_DESC {
                    InputFrameFormat:D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,InputFrameRate:rate,InputWidth:width,InputHeight:height,
                    OutputFrameRate:rate,OutputWidth:width,OutputHeight:height,Usage:D3D11_VIDEO_USAGE_PLAYBACK_NORMAL,
                })?;
                let processor=video_device.CreateVideoProcessor(&enumeration,0)?;
                video_device.CreateVideoProcessorInputView(&rgba,&enumeration,&D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC {
                    ViewDimension:D3D11_VPIV_DIMENSION_TEXTURE2D,..Default::default()},Some(&mut processor_input))?;
                video_context.VideoProcessorSetStreamAutoProcessingMode(&processor,0,false);
                video_context.VideoProcessorSetStreamColorSpace1(&processor,0,DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709);
                video_context.VideoProcessorSetOutputColorSpace1(&processor,DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P709);
                Ok((enumeration,processor))
            };
            (processor_enum,processor)=init().map_err(|error|format!("D3D11 compositor setup failed: {error}"))?;
        }
        let viewport=D3D11_VIEWPORT{Width:width as f32,Height:height as f32,MaxDepth:1.,..Default::default()};
        Ok(Self{device,vertex:vertex.ok_or("Vertex shader unavailable")?,pixel:pixel.ok_or("Pixel shader unavailable")?,
            constants:constants.ok_or("Layer constants unavailable")?,sampler:sampler.ok_or("Texture sampler unavailable")?,
            raster:raster.ok_or("Rasterizer unavailable")?,blend:blend.ok_or("Layer blend state unavailable")?,
            output:output.ok_or("Composition target unavailable")?,viewport,inputs:HashMap::new(),cubes:HashMap::new(),
            video_device,video_context,processor,processor_enum,processor_input:processor_input.ok_or("RGB input unavailable")?})
    }

    pub fn begin(&mut self,background:[u8;3],active:&[&str]) {
        self.inputs.retain(|id,_|active.contains(&id.as_str()));
        let ctx=&self.device.context;
        let color=[background[0] as f32/255.,background[1] as f32/255.,background[2] as f32/255.,1.];
        unsafe {
            ctx.OMSetRenderTargets(Some(&[Some(self.output.clone())]),None::<&ID3D11DepthStencilView>);
            ctx.ClearRenderTargetView(&self.output,&color);
            ctx.OMSetBlendState(&self.blend,None,u32::MAX);
            ctx.RSSetState(&self.raster);
            ctx.RSSetViewports(Some(&[self.viewport]));
            ctx.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
            ctx.VSSetShader(&self.vertex,None);
            ctx.PSSetShader(&self.pixel,None);
            ctx.VSSetConstantBuffers(0,Some(&[Some(self.constants.clone())]));
            ctx.PSSetConstantBuffers(0,Some(&[Some(self.constants.clone())]));
            ctx.PSSetSamplers(0,Some(&[Some(self.sampler.clone())]));
        }
    }

    fn cube_view(&mut self,filter:&Filter)->Result<ID3D11ShaderResourceView,String> {
        if let Some(view)=self.cubes.get(&filter.key){return Ok(view.clone());}
        if self.cubes.len()>=24{self.cubes.clear();}
        let mut cube=None;
        let mut view=None;
        unsafe {
            self.device.device.CreateTexture3D(&D3D11_TEXTURE3D_DESC {Width:33,Height:33,Depth:33,MipLevels:1,
                Format:DXGI_FORMAT_R32G32B32A32_FLOAT,Usage:D3D11_USAGE_IMMUTABLE,
                BindFlags:D3D11_BIND_SHADER_RESOURCE.0 as u32,..Default::default()},Some(&D3D11_SUBRESOURCE_DATA {
                    pSysMem:filter.cube.as_ptr().cast(),SysMemPitch:33*16,SysMemSlicePitch:33*33*16,
                }),Some(&mut cube)).map_err(|error|error.to_string())?;
            self.device.device.CreateShaderResourceView(cube.as_ref().ok_or("LUT texture unavailable")?,None,Some(&mut view))
                .map_err(|error|error.to_string())?;
        }
        let view=view.ok_or("LUT resource unavailable")?;
        self.cubes.insert(filter.key.clone(),view.clone());
        Ok(view)
    }

    pub fn layer(&mut self,id:&str,width:u32,height:u32,geometry:[f32;20],pixels:Pixels<'_>,filter:Option<&Filter>)
        ->Result<(),String> {
        let cube=filter.map(|filter|self.cube_view(filter)).transpose()?;
        let format=if let Pixels::Surface(surface,_)=&pixels {
            let mut desc=D3D11_TEXTURE2D_DESC::default();
            unsafe{surface.GetDesc(&mut desc)};
            if desc.Width<width||desc.Height<height||!matches!(desc.Format,DXGI_FORMAT_B8G8R8A8_UNORM|DXGI_FORMAT_B8G8R8X8_UNORM){
                return Err("RGB32 decoder returned an incompatible GPU texture".into());
            }
            desc.Format
        }else{DXGI_FORMAT_R8G8B8A8_UNORM};
        if self.inputs.get(id).is_none_or(|input|input.size!=(width,height)||input.format!=format){
            let source=texture(&self.device.device,width,height,format,D3D11_BIND_SHADER_RESOURCE)?;
            let mut view=None;
            unsafe{self.device.device.CreateShaderResourceView(&source,None,Some(&mut view))}.map_err(|error|error.to_string())?;
            self.inputs.insert(id.into(),Input{size:(width,height),format,texture:source,
                view:view.ok_or("Source texture view unavailable")?,last_pixels:None});
        }
        let input=self.inputs.get_mut(id).ok_or("Source texture missing")?;
        let ctx=&self.device.context;
        let mut params=[0f32;24];
        params[..20].copy_from_slice(&geometry);
        params[20]=filter.map_or(0.,|filter|filter.strength);
        params[21]=if matches!(pixels,Pixels::Surface(..)){1.}else{0.};
        unsafe {
            ctx.PSSetShaderResources(0,Some(&[None,None]));
            if let Pixels::Surface(surface,index)=pixels {
                let region=D3D11_BOX{right:width,bottom:height,back:1,..Default::default()};
                ctx.CopySubresourceRegion(&input.texture,0,0,0,0,&surface,index,Some(&region));
            }else if let Pixels::Rgba(rgba)=pixels {
                if rgba.len()!=width as usize*height as usize*4{return Err("Invalid GPU source pixels".into());}
                if input.last_pixels.as_ref().is_none_or(|last|!Arc::ptr_eq(last,rgba)){
                    ctx.UpdateSubresource(&input.texture,0,None,rgba.as_ptr().cast(),width*4,0);
                    input.last_pixels=Some(Arc::clone(rgba));
                }
            }
            ctx.UpdateSubresource(&self.constants,0,None,params.as_ptr().cast(),0,0);
            ctx.PSSetShaderResources(0,Some(&[Some(input.view.clone()),cube]));
            ctx.Draw(6,0);
        }
        Ok(())
    }

    pub fn convert(&self,sample:&IMFSample)->Result<(),String> {
        let (texture,slice)=sample_texture(sample)?;
        let mut output=None;
        let mut desc=D3D11_TEXTURE2D_DESC::default();
        unsafe {texture.GetDesc(&mut desc)};
        let view=if desc.ArraySize>1 {D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC {
            ViewDimension:D3D11_VPOV_DIMENSION_TEXTURE2DARRAY,
            Anonymous:D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC_0{Texture2DArray:D3D11_TEX2D_ARRAY_VPOV{
                MipSlice:0,FirstArraySlice:slice,ArraySize:1}},
        }}else{D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC {ViewDimension:D3D11_VPOV_DIMENSION_TEXTURE2D,..Default::default()}};
        unsafe {
            self.device.context.OMSetRenderTargets(None,None::<&ID3D11DepthStencilView>);
            self.video_device.CreateVideoProcessorOutputView(&texture,&self.processor_enum,&view,Some(&mut output))
                .map_err(|error|format!("Could not create NV12 surface view: {error}"))?;
            let output=output.as_ref().ok_or("NV12 surface view missing")?;
            let mut source=D3D11_VIDEO_PROCESSOR_STREAM {Enable:true.into(),
                pInputSurface:ManuallyDrop::new(Some(self.processor_input.clone())),..Default::default()};
            let result=self.video_context.VideoProcessorBlt(&self.processor,output,0,
                std::slice::from_ref(&source));
            ManuallyDrop::drop(&mut source.pInputSurface);
            result.map_err(|error|format!("RGB to NV12 on the GPU failed: {error}"))
        }
    }
}
