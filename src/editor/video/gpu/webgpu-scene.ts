/** Round 8 WebGPU compositor. Draws decoded textures directly to a WebGPU
 * presentation surface; no Canvas2D layer composition or CPU readback.
 * Browser hardware-decoded videos can be imported as GPUExternalTexture.
 * Native D3D11 source surfaces remain within Rust's GPU decode worker until
 * explicit D3D11/D3D12 synchronization is implemented for native exports.
 */
import shader from './composite.wgsl?raw';
import filterShader from './color-filter.wgsl?raw';
import {gpuLayerGeometry,gpuUniformBytes,gpuColorFilter,gpuFilterPass,type GpuFrameGraph,type GpuPreparedScene} from './render-graph';
import {filterLut} from '../filters/render';
import {evaluateVideoEffect} from '../effects/types';
import type {PreviewMediaSources} from '../preview-media-sources';
import {GpuOverlayRasterCache} from './overlay-raster';

// WebGPU TS definitions are not in all DOM libraries shipped with Tauri.
// Isolate this evolving browser API boundary rather than polluting app types.
type GpuApi=any; // eslint-disable-line @typescript-eslint/no-explicit-any
type FilterTarget={width:number;height:number;texture:GpuApi;view:GpuApi;uniform:GpuApi;bind:GpuApi};
type RetainedLayer={width:number;height:number;texture:GpuApi|null;uniform:GpuApi;bind:GpuApi|null;
  external:boolean;lastUsed:number;uploadedImage?:object;look:string;filtered?:FilterTarget};
const TEXTURE_BINDING=0x04,COPY_DST=0x02,RENDER_ATTACHMENT=0x10;
const BUFFER_UNIFORM=0x40,BUFFER_COPY_DST=0x08;

export async function prepareGpuScene(graph:GpuFrameGraph,sources:PreviewMediaSources,
  playing:boolean,signal?:AbortSignal,overlays?:GpuOverlayRasterCache,
  designWidth=graph.width):Promise<GpuPreparedScene>{
  const identities=new Set(graph.layers.filter(layer=>layer.kind==='media').map(layer=>layer.identity));
  sources.pauseUnused(identities);
  const layers=[];
  try{
    for(const layer of graph.layers){
      signal?.throwIfAborted();
      const image=layer.kind==='media'
        ?await sources.frameGpu(layer.asset!,layer.sourceTime,
          playing&&layer.playbackRate>0,signal,layer.playbackRate,layer.identity)
        :await (overlays??new GpuOverlayRasterCache()).getProcessed(layer,graph,designWidth,signal);
      signal?.throwIfAborted();
      const sourceWidth=image instanceof HTMLVideoElement?image.videoWidth:
        image instanceof HTMLImageElement?image.naturalWidth:image.width;
      const sourceHeight=image instanceof HTMLVideoElement?image.videoHeight:
        image instanceof HTMLImageElement?image.naturalHeight:image.height;
      layers.push({...layer,image,stableTexture:layer.kind!=='media'||image instanceof HTMLImageElement,
        geometry:gpuLayerGeometry(layer,graph.width,graph.height,sourceWidth,sourceHeight)});
    }
    return {graph,layers};
  }finally{sources.pauseUnused(identities);}
}

/** Separate canvas is intentional: switching to GPU must not invalidate the
 * existing 2D inspector/capture canvas or force WebGPU support on every PC. */
export class WebGpuVideoScene{
  private static owners=new WeakMap<HTMLCanvasElement,symbol>();
  private device:GpuApi;
  private context:GpuApi;
  private pipeline:GpuApi;
  private videoPipeline:GpuApi|null;
  private sampler:GpuApi;
  private disposed=false;
  private frameNumber=0;
  private cubes=new Map<string,GpuApi>();
  private upcomingLooks:string[]=[];
  private retained=new Map<string,RetainedLayer>();
  private constructor(private readonly canvas:HTMLCanvasElement,device:GpuApi,context:GpuApi,
    pipeline:GpuApi,videoPipeline:GpuApi|null,sampler:GpuApi,private readonly format:string,private readonly owner:symbol){
    this.device=device;this.context=context;this.pipeline=pipeline;
    this.videoPipeline=videoPipeline;this.sampler=sampler;
  }
  static async create(canvas:HTMLCanvasElement,onLost?:()=>void):Promise<WebGpuVideoScene|null>{
    const gpu=(navigator as Navigator&{gpu?:GpuApi}).gpu;
    if(!gpu)return null;
    const owner=Symbol('Huelith GPU surface');WebGpuVideoScene.owners.set(canvas,owner);
    const adapter=await gpu.requestAdapter({powerPreference:'high-performance'});
    if(!adapter)return null;
    const device=await adapter.requestDevice();
    if(WebGpuVideoScene.owners.get(canvas)!==owner){device.destroy();return null;}
    const context=canvas.getContext('webgpu') as GpuApi;
    if(!context){device.destroy();return null;}
    const format=gpu.getPreferredCanvasFormat();
    // COPY_DST allows the reference Canvas2D compositor to present onto the SAME
    // WebGPU surface when an effect/transition cannot use a GPU graph. Switching
    // two visible canvases per edit caused black-frame flashes in the monitor.
    context.configure({device,format,alphaMode:'premultiplied',usage:RENDER_ATTACHMENT|COPY_DST});
    device.pushErrorScope('validation');
    const materialShader=shader.replace('mask_flags: vec4<f32>,','mask_flags: vec4<f32>,\n    material: vec4<f32>,')
      .replace('let color = textureSample(layer_texture, layer_sampler, uv);',
        'let color = native_filter(textureSample(layer_texture, layer_sampler, uv));')
      .replace('return vec4<f32>(color.rgb * alpha, alpha);',
        'if (layer.material.y > 0.5) { return vec4<f32>(color.rgb, alpha); }\n    return vec4<f32>(color.rgb * alpha, alpha);')+'\n'+filterShader;
    const bindEntries=[
      {binding:0,visibility:2,texture:{sampleType:'float',viewDimension:'2d'}},
      {binding:1,visibility:2,sampler:{type:'filtering'}},
      {binding:2,visibility:3,buffer:{type:'uniform'}},
      {binding:3,visibility:2,texture:{sampleType:'unfilterable-float',viewDimension:'3d'}},
    ];
    const layout=device.createBindGroupLayout({entries:bindEntries});
    const module=device.createShaderModule({code:materialShader,label:'Huelith composition and float color LUT'});
    const createPipeline=(descriptor:GpuApi)=>device.createRenderPipelineAsync
      ?device.createRenderPipelineAsync(descriptor):Promise.resolve(device.createRenderPipeline(descriptor));
    const pipeline=await createPipeline({
      label:'Huelith GPU source-over compositor',layout:device.createPipelineLayout({bindGroupLayouts:[layout]}),
      vertex:{module,entryPoint:'vertex_main'},fragment:{module,entryPoint:'fragment_main',targets:[{
        format,blend:{color:{srcFactor:'one',dstFactor:'one-minus-src-alpha',operation:'add'},
          alpha:{srcFactor:'one',dstFactor:'one-minus-src-alpha',operation:'add'}},
      }]},primitive:{topology:'triangle-list'},
    });
    // WebGPU supports sampling decoded video as GPUExternalTexture. This
    // bypasses the extra GPU texture upload from copyExternalImageToTexture.
    // Keep the exact same shared shader geometry, color and blending math;
    // only the texture type and sampler builtin differ for video surfaces.
    const validation=await device.popErrorScope();
    if(validation){
      if(WebGpuVideoScene.owners.get(canvas)===owner)context.unconfigure();
      device.destroy();throw Error(`GPU composition unavailable: ${validation.message}`);
    }
    let videoPipeline:GpuApi|null=null;
    if(typeof device.importExternalTexture==='function'){
      // An optional external-texture driver failure must not disable the
      // ordinary GPU compositor. Its texture-copy path is still accelerated.
      device.pushErrorScope('validation');
      try{
        const externalShader=materialShader.replace('layer_texture: texture_2d<f32>',
          'layer_texture: texture_external').replace(
          'textureSample(layer_texture, layer_sampler, uv)',
          'textureSampleBaseClampToEdge(layer_texture, layer_sampler, uv)');
        const videoModule=device.createShaderModule({code:externalShader,label:'Huelith native video external texture shader'});
        videoPipeline=await createPipeline({
          label:'Huelith GPU decoded video compositor',layout:device.createPipelineLayout({bindGroupLayouts:[
            device.createBindGroupLayout({entries:[{binding:0,visibility:2,externalTexture:{}},...bindEntries.slice(1)]}),
          ]}),
          vertex:{module:videoModule,entryPoint:'vertex_main'},
          fragment:{module:videoModule,entryPoint:'fragment_main',targets:[{format,
            blend:{color:{srcFactor:'one',dstFactor:'one-minus-src-alpha',operation:'add'},
              alpha:{srcFactor:'one',dstFactor:'one-minus-src-alpha',operation:'add'}},
          }]},primitive:{topology:'triangle-list'},
        });
      }catch{videoPipeline=null;}
      if(await device.popErrorScope())videoPipeline=null;
    }
    const sampler=device.createSampler({minFilter:'linear',magFilter:'linear',addressModeU:'clamp-to-edge',addressModeV:'clamp-to-edge'});
    const renderer=new WebGpuVideoScene(canvas,device,context,pipeline,videoPipeline,sampler,format,owner);
    if(WebGpuVideoScene.owners.get(canvas)!==owner){renderer.close();return null;}
    // Device loss is asynchronous. A paused video must not stay black until
    // the next user interaction before the editor repaints it.
    void device.lost?.then(()=>{if(!renderer.disposed)onLost?.();});
    device.addEventListener?.('uncapturederror',()=>{if(!renderer.disposed)onLost?.();},{once:true});
    return renderer;
  }
  private cube(id:string){
    const old=this.cubes.get(id);if(old)return old;
    const lut=id?filterLut(id):null,size=lut?33:1;
    const data=new Float32Array(size**3*4);
    if(lut)for(let i=0;i<lut.length/3;i++){
      data[i*4]=lut[i*3]/255;data[i*4+1]=lut[i*3+1]/255;data[i*4+2]=lut[i*3+2]/255;data[i*4+3]=1;
    }
    const texture=this.device.createTexture({size:[size,size,size],dimension:'3d',format:'rgba32float',usage:TEXTURE_BINDING|COPY_DST});
    this.device.queue.writeTexture({texture},data,{bytesPerRow:size*16,rowsPerImage:size},[size,size,size]);
    this.cubes.set(id,texture);return texture;
  }
  prepareLooks(looks:readonly string[]){
    if(this.disposed)return;
    this.upcomingLooks=looks.slice(0,2);
    for(const look of this.upcomingLooks)this.cube(look);
  }
  /** Present a fully composited CPU reference frame on the existing WebGPU
   * swapchain. The monitor never has to switch HTML canvases when a text edit,
   * split or transition changes which compositor is eligible. */
  renderFallbackFrame(frame:HTMLCanvasElement):void{
    if(this.disposed)throw Error('GPU video compositor is closed.');
    if(frame.width<1||frame.height<1)throw Error('Cannot display an empty fallback frame.');
    if(this.canvas.width!==frame.width)this.canvas.width=frame.width;
    if(this.canvas.height!==frame.height)this.canvas.height=frame.height;
    this.device.queue.copyExternalImageToTexture({source:frame,flipY:false},
      {texture:this.context.getCurrentTexture(),premultipliedAlpha:true},
      [frame.width,frame.height]);
  }
  /** Only the first GPU takeover waits for the initial submitted frame. */
  firstSubmissionReady():Promise<void>{
    return this.device.queue.onSubmittedWorkDone?.()??Promise.resolve();
  }
  private releaseLayer(entry:RetainedLayer){
    entry.texture?.destroy();entry.uniform.destroy();
    entry.filtered?.texture.destroy();entry.filtered?.uniform.destroy();
  }
  private filterTarget(entry:RetainedLayer,width:number,height:number):FilterTarget{
    if(entry.filtered?.width===width&&entry.filtered.height===height)return entry.filtered;
    entry.filtered?.texture.destroy();entry.filtered?.uniform.destroy();
    const texture=this.device.createTexture({size:[width,height],format:this.format,
      usage:RENDER_ATTACHMENT|TEXTURE_BINDING,label:'Filter before clip transform'});
    const view=texture.createView();
    const uniform=this.device.createBuffer({size:96,usage:BUFFER_UNIFORM|BUFFER_COPY_DST});
    const bind=this.device.createBindGroup({layout:this.pipeline.getBindGroupLayout(0),entries:[
      {binding:0,resource:view},{binding:1,resource:this.sampler},{binding:2,resource:{buffer:uniform}},
      {binding:3,resource:this.cube('').createView({dimension:'3d'})},
    ]});
    return entry.filtered={width,height,texture,view,uniform,bind};
  }
  render(scene:GpuPreparedScene):void{
    if(this.disposed)throw Error('GPU video compositor is closed.');
    const {width,height,background}=scene.graph;
    if(this.canvas.width!==width)this.canvas.width=width;
    if(this.canvas.height!==height)this.canvas.height=height;
    const dev=this.device;
    const encoder=dev.createCommandEncoder({label:'Huelith GPU frame'});
    const frameNumber=++this.frameNumber;
    const draws:{pipeline:GpuApi;bind:GpuApi}[]=[];
    for(const layer of scene.layers){
      const img=layer.image;
      const w=img instanceof HTMLVideoElement?img.videoWidth:img instanceof HTMLImageElement?img.naturalWidth:img.width;
      const h=img instanceof HTMLVideoElement?img.videoHeight:img instanceof HTMLImageElement?img.naturalHeight:img.height;
      const external=this.videoPipeline!==null&&img instanceof HTMLVideoElement;
      const effect=layer.kind==='media'?gpuColorFilter(layer.clip):undefined;
      const look=effect?.parameters?.lookId??'';
      const cube=this.cube(look);
      const old=this.retained.get(layer.identity);
      if(old&&(old.width!==w||old.height!==h||old.external!==external||old.look!==look)){
        this.releaseLayer(old);this.retained.delete(layer.identity);
      }
      let entry=this.retained.get(layer.identity);
      if(!entry){
        const texture=external?null:dev.createTexture({size:[w,h,1],format:'rgba8unorm',
          usage:TEXTURE_BINDING|COPY_DST|RENDER_ATTACHMENT,label:`Huelith source ${layer.id}`});
        const uniform=dev.createBuffer({size:96,usage:BUFFER_UNIFORM|BUFFER_COPY_DST});
        const bind=texture?dev.createBindGroup({layout:this.pipeline.getBindGroupLayout(0),entries:[
          {binding:0,resource:texture.createView()},{binding:1,resource:this.sampler},
          {binding:2,resource:{buffer:uniform}},
          {binding:3,resource:cube.createView({dimension:'3d'})},
        ]}):null;
        entry={width:w,height:h,texture,uniform,bind,external,lastUsed:frameNumber,look};
        this.retained.set(layer.identity,entry);
      }
      entry.lastUsed=frameNumber;
      const strength=effect?Math.max(0,Math.min(1,evaluateVideoEffect(effect,layer.localTime).amount/100)):0;
      const filterPass=strength>0?gpuFilterPass(layer,layer.geometry,width,height):undefined;
      const parameters=new Float32Array(24);
      parameters.set(gpuUniformBytes(filterPass?.source??layer.geometry));
      parameters[20]=strength;parameters[21]=filterPass?1:0;
      dev.queue.writeBuffer(entry.uniform,0,parameters);
      let pipeline=this.pipeline,bind=entry.bind;
      if(external){
        // External video textures expire after use. Reimport each decoded
        // frame, but reuse its transform/material buffer and avoid RGBA copy.
        const videoTexture=dev.importExternalTexture({source:img,colorSpace:'srgb'});
        bind=dev.createBindGroup({layout:this.videoPipeline!.getBindGroupLayout(0),entries:[
          {binding:0,resource:videoTexture},{binding:1,resource:this.sampler},
          {binding:2,resource:{buffer:entry.uniform}},
          {binding:3,resource:cube.createView({dimension:'3d'})},
        ]});
        pipeline=this.videoPipeline;
      }else{
        // Static typography and still-image textures are retained across
        // frames; reupload only when a new raster replaces the old object.
        // Dynamic Canvas/GIF sources still upload every frame.
        if(!layer.stableTexture||entry.uploadedImage!==img){
          dev.queue.copyExternalImageToTexture({source:img,flipY:false},
            {texture:entry.texture!,premultipliedAlpha:false},[w,h]);
          entry.uploadedImage=layer.stableTexture?img:undefined;
        }
      }
      if(filterPass){
        const target=this.filterTarget(entry,width,height);
        const prepass=encoder.beginRenderPass({colorAttachments:[{view:target.view,
          clearValue:{r:0,g:0,b:0,a:0},loadOp:'clear',storeOp:'store'}]});
        prepass.setPipeline(pipeline);prepass.setBindGroup(0,bind);prepass.draw(6,1,0,0);prepass.end();
        const outputParameters=new Float32Array(24);
        outputParameters.set(gpuUniformBytes(filterPass.output));
        dev.queue.writeBuffer(target.uniform,0,outputParameters);
        pipeline=this.pipeline;bind=target.bind;
      }
      draws.push({pipeline,bind});
    }
    const pass=encoder.beginRenderPass({colorAttachments:[{
      view:this.context.getCurrentTexture().createView(),
      clearValue:{r:background[0],g:background[1],b:background[2],a:background[3]},loadOp:'clear',storeOp:'store',
    }]});
    for(const draw of draws){pass.setPipeline(draw.pipeline);pass.setBindGroup(0,draw.bind);pass.draw(6,1,0,0);}
    pass.end();
    dev.queue.submit([encoder.finish()]);
    // The submitted commands retain their resources until GPU completion.
    // Keep commonly used footage on the GPU without an unbounded texture pool.
    if(this.retained.size>24){
      const idle=[...this.retained].filter(([,entry])=>entry.lastUsed!==frameNumber);
      idle.sort((a,b)=>a[1].lastUsed-b[1].lastUsed);
      for(const [id,entry] of idle){
        if(this.retained.size<=24)break;
        this.releaseLayer(entry);this.retained.delete(id);
      }
    }
    if(this.cubes.size>9){
      const active=new Set(['',...this.upcomingLooks,...scene.layers.map(layer=>gpuColorFilter(layer.clip)?.parameters?.lookId??'')]);
      for(const [id,entry] of this.retained)if(!active.has(entry.look)){
        this.releaseLayer(entry);this.retained.delete(id);
      }
      for(const [id,cube] of this.cubes)if(!active.has(id)){cube.destroy();this.cubes.delete(id);}
    }
  }
  close(){
    if(this.disposed)return;this.disposed=true;
    for(const entry of this.retained.values())this.releaseLayer(entry);
    this.retained.clear();
    for(const cube of this.cubes.values())cube.destroy();this.cubes.clear();
    if(WebGpuVideoScene.owners.get(this.canvas)===this.owner){
      this.context.unconfigure();WebGpuVideoScene.owners.delete(this.canvas);
    }
    this.device.destroy();
  }
}
