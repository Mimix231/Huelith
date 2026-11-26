import {useEffect,useRef,useState} from 'react';
import {createSurface} from '../editor/canvas-surface';
import {createLibraryVideoEffect,VIDEO_EFFECT_DESIGN_WIDTH,VIDEO_PREVIEW_ALPHA_KINDS,VIDEO_PREVIEW_BRIGHT_KINDS} from '../editor/video/effect-previews';
import {VIDEO_LIBRARY_ROOT} from '../editor/video/library';
import {ProcessedLayerCache} from '../editor/video/export-static-scene';
import type {VideoEffect} from '../editor/video/effects/types';

type Props={kind:VideoEffect['kind'];variation:string;schedule:VariantPreviewQueue};

/** One small demo render at a time; the family owns its worker and cached source image. */
export class VariantPreviewQueue {
  private tail=Promise.resolve();
  private worker=new ProcessedLayerCache();
  private image?:Promise<HTMLImageElement>;
  request(kind:VideoEffect['kind'],variation:string,signal:AbortSignal){
    const render=async()=>{
      signal.throwIfAborted();
      this.image??=new Promise<HTMLImageElement>((resolve,reject)=>{
        const image=new Image();
        image.onload=()=>resolve(image);image.onerror=()=>reject(Error('Could not load the effect demo image.'));
        image.src=VIDEO_LIBRARY_ROOT+'previews/'+(VIDEO_PREVIEW_ALPHA_KINDS.has(kind)||kind==='atelier_1_3'?'night-run-cutout.png':'night-run.png');
      });
      const image=await this.image;
      signal.throwIfAborted();
      const effect=createLibraryVideoEffect(kind,variation);
      const sample=(at:number)=>{
        const frame=createSurface();frame.width=192;frame.height=108;
        const ctx=frame.getContext('2d')!;
        const brightness=kind==='video-deflicker'&&at>=.649?1.5:VIDEO_PREVIEW_BRIGHT_KINDS.has(kind)?1.9:1;
        if(brightness!==1)ctx.filter=`brightness(${brightness})`;
        const x=Math.sin(at*8)*14;
        ctx.drawImage(image,x-Math.abs(x),0,frame.width+Math.abs(x)*2,frame.height);
        return frame;
      };
      const source=sample(.65);
      const context={timestamp:.65,sourceTime:.65,frameIndex:20,fps:30,referenceWidth:VIDEO_EFFECT_DESIGN_WIDTH,
        signal,previousFrame:async(age:number)=>sample(Math.max(0,.65-age))};
      const processed=await this.worker.process(source,[effect],context,undefined,'variant-preview');
      const frame=processed??await (await import('../editor/video/process-effects')).processVideoEffects(source,[effect],context);
      signal.throwIfAborted();
      return frame.toDataURL('image/webp',.8);
    };
    const result=this.tail.then(render);
    this.tail=result.then(()=>{},()=>{});
    return result;
  }
  close(){this.worker.clear();}
}

export default function VideoEffectVariantThumbnail({kind,variation,schedule}:Props){
  const element=useRef<HTMLSpanElement>(null);
  const [image,setImage]=useState<string>(),[error,setError]=useState(false);
  useEffect(()=>{
    const target=element.current;
    if(!target)return;
    const controller=new AbortController();
    const start=()=>{
      void schedule.request(kind,variation,controller.signal).then(result=>{
        if(!controller.signal.aborted)setImage(result);
      },()=>{
        if(!controller.signal.aborted)setError(true);
      });
    };
    if(typeof IntersectionObserver==='undefined'){start();return()=>controller.abort();}
    const watch=new IntersectionObserver(entries=>{
      if(entries.some(entry=>entry.isIntersecting)){watch.disconnect();start();}
    },{rootMargin:'64px'});
    watch.observe(target);
    return()=>{watch.disconnect();controller.abort();};
  },[kind,variation,schedule]);
  return <span ref={element} className="hv-effect-variant-sample">
    {image?<img alt="" src={image} draggable={false}/>:error?'Demo unavailable':'Rendering demo…'}
  </span>;
}
