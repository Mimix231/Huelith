use super::{active_at,color_effects,dxgi_compositor::{Compositor,Pixels,sample_texture},
    gpu_clip_supported,gpu_filter,gpu_geometry,render_synthetic,source_time,ExportReport,NativeTimelinePlan,
    NativeTimelineProgress,NativeVisualClip,NativeRecipe,PixelSource};
use crate::media::{gpu_decode::D3dDecodeDevice,stream::NativeFrameStages,
    windows_mf::{self,MfRuntime,NativeFrameReader}};
use std::{collections::HashMap,path::Path,sync::{Arc,atomic::AtomicBool},time::{Duration,Instant}};

const BACKEND:&str="D3D11 surface export + Media Foundation";

pub(super) fn supports(plan:&NativeTimelinePlan)->bool {
    let can_draw_transition=|kind:&str,recipe:Option<&NativeRecipe>|{
        matches!(kind,"cross-dissolve"|"effect")&&recipe.is_none_or(|recipe|{
            recipe.legacy_effects.is_empty()&&std::iter::once(&recipe.reveal).chain(recipe.leave.iter()).all(|reveal|{
                reveal.mask.is_none()&&reveal.tint.is_none()&&reveal.fx.is_none()&&
                    reveal.motion.as_ref().is_none_or(|motion|motion.blur.unwrap_or(0.)<=0.)
            })
        })
    };
    let mut edges=Vec::with_capacity(plan.clips.len()*2);
    for clip in &plan.clips {
        let start=clip.cut_in.as_ref().map_or(clip.start,|cut|clip.start.min(cut.start));
        let stop=clip.cut_out.as_ref().map_or(clip.start+clip.duration,|cut|(clip.start+clip.duration).max(cut.end));
        let end=plan.range_start+plan.stream.frame_count as f64/plan.stream.fps as f64;
        if start>=end||stop<=plan.range_start{continue;}
        if clip.mask.is_some()||!matches!(clip.blend_mode.as_str(),""|"source-over")||
            [&clip.transition_in,&clip.transition_out].into_iter().flatten().any(|t|!can_draw_transition(&t.kind,t.native_recipe.as_ref()))||
            [&clip.cut_in,&clip.cut_out].into_iter().flatten().any(|t|!can_draw_transition(&t.kind,t.native_recipe.as_ref())){
            return false;
        }
        let video=i32::from(clip.kind=="video");
        edges.push((start,1,video));
        edges.push((stop,-1,-video));
    }
    edges.sort_by(|a,b|a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
    let (mut layers,mut videos)=(0,0);
    for (_,layer_delta,video_delta) in edges {
        layers+=layer_delta;
        videos+=video_delta;
        if layers>24||videos>4{return false;}
    }
    true
}

fn requires_raster(clip:&NativeVisualClip)->bool {
    !clip.effects.is_empty()||clip.grade.is_some()||clip.chroma_key.is_some()
}

pub(super) fn render(plan:&NativeTimelinePlan,destination:&Path,cancelled:Arc<AtomicBool>,job_id:&str,
    progress:&impl Fn(NativeTimelineProgress),started:Instant)->Result<ExportReport,String>{
    let config=&plan.stream;
    let (width,height)=(config.width,config.height);
    let _runtime=MfRuntime::new()?;
    let device=D3dDecodeDevice::create()?;
    let mut compositor=Compositor::new(device.clone(),width,height,config.fps)?;
    let mut video:HashMap<&str,NativeFrameReader>=HashMap::new();
    let mut stills:HashMap<&str,PixelSource>=HashMap::new();
    let mut graphics:HashMap<&str,Arc<Vec<u8>>>=HashMap::new();
    let mut last_progress=Instant::now()-Duration::from_secs(1);
    progress(NativeTimelineProgress{job_id:job_id.into(),completed:0,total:config.frame_count,
        source_ms:0.,composite_ms:0.,encode_ms:0.,backend:"Preparing D3D11 surface export",native:NativeFrameStages::default()});
    let mut report=windows_mf::surface_export(destination,config,&device,cancelled,|index,sample|{
        let time=plan.range_start+index as f64/config.fps as f64;
        let active:Vec<_>=plan.clips.iter().filter(|clip|active_at(clip,time)).collect();
        if active.len()>24||active.iter().any(|clip|!gpu_clip_supported(clip,time)){
            return Err("This composition needs the retained native renderer".into());
        }
        let ids:Vec<_>=active.iter().map(|clip|clip.id.as_str()).collect();
        video.retain(|id,_|ids.contains(id));
        stills.retain(|id,_|ids.contains(id));
        graphics.retain(|id,_|ids.contains(id));
        compositor.begin(plan.background,&ids);
        let mut source_ms=0.;
        let compose_started=Instant::now();
        for clip in active {
            let id=clip.id.as_str();
            let local=time-clip.start;
            let begin=Instant::now();
            if clip.kind=="video" {
                let reader=match video.entry(id) {
                    std::collections::hash_map::Entry::Occupied(reader)=>reader.into_mut(),
                    std::collections::hash_map::Entry::Vacant(place)=>{
                        let path=Path::new(&clip.path);
                        let reader=NativeFrameReader::on_device(path,&device).or_else(|_|NativeFrameReader::software(path))?;
                        place.insert(reader)
                    },
                };
                let clock=source_time(clip,local.clamp(0.,(clip.duration-0.00001).max(0.)));
                let (frame,sw,sh)=reader.sample_at(clock)?;
                source_ms+=begin.elapsed().as_secs_f64()*1000.;
                let geometry=gpu_geometry(clip,time,width,height,sw,sh);
                let filter=gpu_filter(clip,time,(sw,sh),(width,height))?;
                let use_raster=requires_raster(clip)&&filter.is_none();
                let surface=if use_raster{None}else{sample_texture(frame).ok()};
                if let Some((surface,index))=surface {
                    compositor.layer(id,sw,sh,geometry,Pixels::Surface(surface,index),filter.as_ref())?;
                } else {
                    let (mut pixels,_,_)=reader.frame_at(clock)?;
                    if use_raster{color_effects(Arc::make_mut(&mut pixels).as_mut_slice(),sw,sh,clip,local)?;}
                    compositor.layer(id,sw,sh,geometry,Pixels::Rgba(&pixels),filter.as_ref())?;
                }
            }else if matches!(clip.kind.as_str(),"title"|"shape"){
                let dynamic=clip.text_style.as_ref().and_then(|style|style.reveal).is_some()
                    ||clip.effects.iter().any(|effect|!effect.keyframes.is_empty());
                if dynamic||!graphics.contains_key(id){
                    let mut pixels=render_synthetic(clip,width,height,time)?;
                    color_effects(&mut pixels,width,height,clip,local)?;
                    graphics.insert(id,Arc::new(pixels));
                }
                let geometry=gpu_geometry(clip,time,width,height,width,height);
                compositor.layer(id,width,height,geometry,Pixels::Rgba(&graphics[id]),None)?;
            }else{
                let reader=match stills.entry(id) {
                    std::collections::hash_map::Entry::Occupied(reader)=>reader.into_mut(),
                    std::collections::hash_map::Entry::Vacant(place)=>place.insert(PixelSource::open(clip)?),
                };
                let (mut pixels,sw,sh)=reader.shared_frame(0.)?;
                if requires_raster(clip){color_effects(Arc::make_mut(&mut pixels).as_mut_slice(),sw,sh,clip,local)?;}
                let geometry=gpu_geometry(clip,time,width,height,sw,sh);
                compositor.layer(id,sw,sh,geometry,Pixels::Rgba(&pixels),None)?;
            }
        }
        compositor.convert(sample)?;
        Ok((source_ms,(compose_started.elapsed().as_secs_f64()*1000.-source_ms).max(0.)))
    },|index,(source_ms,composite_ms),native|{
        if last_progress.elapsed()>=Duration::from_millis(100)||index+1==config.frame_count{
            progress(NativeTimelineProgress{job_id:job_id.into(),completed:index+1,total:config.frame_count,
                source_ms,composite_ms,encode_ms:native.submit_ms,backend:BACKEND,native});
            last_progress=Instant::now();
        }
    })?;
    report.elapsed_ms=started.elapsed().as_millis();
    Ok(report)
}
