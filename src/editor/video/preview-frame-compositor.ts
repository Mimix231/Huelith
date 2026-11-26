/** Huelith's authoring compositor. Browser frames are the reference for
 * interactive preview and compatibility MP4 export; Rust encodes the result.
 * The same function evaluates effects, transitions and nested timelines.
 */
import {createSurface} from '../canvas-surface';
import type {VideoAsset,VideoClip,VideoTimeline,TrackKind} from './timeline';
import {opacityAt} from './timeline';
import {createVideoRenderContract,visibleVideoOperations,type VideoRenderContract} from './preview-render-contract';
import {fittedSize,footageCanvasLayout,maskCoverage,maskOnFootage} from './clip-layout';
import {sourceTimeAt,playbackRateAt} from './clip-timing';
import {transformAt} from './motion';
import {processVideoEffects} from './process-effects';
import {drawVideoShape} from './graphics';
import {drawVideoText} from './text-renderer';
import {keyRgba} from './chroma-key';
import {authoredTransitions,type TransitionSpan} from './transition-placement';
import {renderVideoTransition} from './render-transition';
import {matteAt} from './smart-footage';
import {canReuseStaticProcessedClip,staticProcessedClipKey,type ProcessedLayerCache} from './export-static-scene';
import type {PreviewMediaSources} from './preview-media-sources';

export type PreviewSourceReader=Pick<PreviewMediaSources,'frame'|'pauseUnused'> &
  Partial<Pick<PreviewMediaSources,'prepareUpcoming'|'frameDirect'>>;
const MAX_SCENE_DEPTH=6;
const empty=(width:number,height:number)=>{const canvas=createSurface();canvas.width=width;canvas.height=height;return canvas;};
const clamp=(value:number,lo:number,hi:number)=>Math.max(lo,Math.min(hi,value));
type RenderState={contract:VideoRenderContract;sources:PreviewSourceReader;playing:boolean;signal?:AbortSignal;
  activeSources:Set<string>;assets:Map<string,VideoAsset>;processed?:ProcessedLayerCache;
  /** Optional retained root-only drawing buffer. Never reused for clip layers. */
  target?:HTMLCanvasElement};

/** Source raster only: temporal effects request this history, before any
 * spatial effect is applied. Every sample is rendered into its own canvas so
 * future seeks of a reused video decoder cannot alter prior samples. */
async function sourceLayer(clip:VideoClip,asset:VideoAsset|undefined,localTime:number,
  state:RenderState,trackKind:TrackKind,identity:string):Promise<HTMLCanvasElement>{
  const {width,height,designWidth}=state.contract;
  const canvas=empty(width,height),ctx=canvas.getContext('2d')!;
  if(clip.adjustment)return canvas;
  if(clip.compound){
    const nested:VideoTimeline={...clip.compound,assets:[...state.assets.values()]};
    const scene=await renderScene({...state.contract,timeline:nested,transparent:true},
      Math.max(0,sourceTimeAt(clip,localTime)),state,`${identity}/`,identity.split('/').length);
    ctx.drawImage(scene,0,0,width,height);
  }else if(clip.shape){
    ctx.save();ctx.translate(width/2,height/2);
    drawVideoShape(ctx,clip.shape,width,height,1);ctx.restore();
  }else if(trackKind==='title'||!asset){
    ctx.save();ctx.translate(width/2,height/2);
    // Text geometry always uses the original project width, never the current
    // playback-quality buffer size (Round 3 text/template sizing regression).
    drawVideoText(ctx,{...clip,scale:1},width,height,designWidth??width,localTime);
    ctx.restore();
  }else if(asset.kind!=='audio'){
    const t=Math.max(0,sourceTimeAt(clip,localTime));
    const rate=playbackRateAt(clip,localTime);
    state.activeSources.add(identity);
    const image=await state.sources.frame(asset,t,state.playing&&rate>0,state.signal,rate,identity);
    state.signal?.throwIfAborted();
    const layout=footageCanvasLayout(clip,asset,t,width,height,image.width,image.height);
    const {crop}=layout,sx=crop.x*image.width,sy=crop.y*image.height;
    const sw=Math.max(1,crop.width*image.width),sh=Math.max(1,crop.height*image.height);
    ctx.drawImage(image,sx,sy,sw,sh,layout.x,layout.y,layout.width,layout.height);
    if(layout.smart?.matte){
      const mask=matteAt(layout.smart.matte,t);
      ctx.globalCompositeOperation='destination-in';
      ctx.drawImage(mask,crop.x*mask.width,crop.y*mask.height,crop.width*mask.width,crop.height*mask.height,
        layout.x,layout.y,layout.width,layout.height);
      ctx.globalCompositeOperation='source-over';
    }
  }
  if(clip.chromaKey){
    const pixels=ctx.getImageData(0,0,width,height);keyRgba(pixels.data,clip.chromaKey);ctx.putImageData(pixels,0,0);
  }
  return canvas;
}

async function processedClip(clip:VideoClip,asset:VideoAsset|undefined,localTime:number,
  state:RenderState,trackKind:TrackKind,identity:string):Promise<HTMLCanvasElement>{
  const {width,height,fps,designWidth}=state.contract;
  const staticLayer=state.processed&&canReuseStaticProcessedClip(state.contract.timeline,clip);
  const cacheKey=staticLayer?staticProcessedClipKey(clip,asset,width,height,designWidth??width,trackKind):'';
  if(staticLayer){const reused=state.processed!.get(cacheKey);if(reused)return reused;}
  const source=await sourceLayer(clip,asset,localTime,state,trackKind,identity);
  state.signal?.throwIfAborted();
  const sourceTime=sourceTimeAt(clip,localTime);
  // The historical callback samples at the clip-local clock. Source mapping,
  // crop, stabilization and alpha extraction stay identical to the current
  // frame; processVideoEffects handles its preceding spatial effects itself.
  const history=async(secondsAgo:number):Promise<HTMLCanvasElement|null>=>{
    const previous=localTime-secondsAgo;
    if(previous<0||state.signal?.aborted)return null;
    // Historical seeks use a separate decoder identity: they must never
    // disrupt the current playing clip's decoder or the audio clock.
    const frame=await sourceLayer(clip,asset,previous,{...state,playing:false},trackKind,`${identity}:history`);
    state.signal?.throwIfAborted();return frame;
  };
  const context={timestamp:localTime,sourceTime,frameIndex:Math.floor(sourceTime*fps),fps,referenceWidth:designWidth??width,
    signal:state.signal,grade:clip.grade,timing:clip,historyKey:identity,previousFrame:history};
  let output=source;
  if(clip.effects?.some(effect=>effect.enabled)||clip.grade){
    const workerFrame=await state.processed?.process(source,clip.effects,context,clip.grade,identity);
    output=workerFrame??await processVideoEffects(source,clip.effects??[],context);
  }
  state.signal?.throwIfAborted();
  if(clip.mask){
    const matte=maskCoverage(maskOnFootage(clip.mask,clip,asset,localTime,sourceTime,width,height),localTime,width,height);
    const masked=empty(width,height),ctx=masked.getContext('2d')!;
    ctx.drawImage(output,0,0);
    ctx.globalCompositeOperation=clip.mask.invert?'destination-out':'destination-in';
    ctx.drawImage(matte,0,0);output=masked;
  }
  if(staticLayer)state.processed!.remember(cacheKey,output);
  return output;
}

function paintClip(ctx:CanvasRenderingContext2D,clip:VideoClip,layer:HTMLCanvasElement,
  localTime:number,contract:VideoRenderContract,alpha:number){
  const {width,height}=contract,transform=transformAt(clip,localTime,width/height);
  ctx.save();ctx.globalAlpha=alpha;ctx.globalCompositeOperation=clip.blendMode??'source-over';
  ctx.translate(width*(.5+transform.x),height*(.5+transform.y));
  ctx.rotate(transform.rotation*Math.PI/180);
  ctx.scale(transform.scale*(clip.flipX?-1:1),transform.scaleY*(clip.flipY?-1:1));
  ctx.drawImage(layer,-width/2,-height/2);ctx.restore();
}

/** Canvas2D direct decoded-source fast path for ordinary opaque footage.
 * A scaled video has already paid for decoding. Drawing it into a full-size
 * intermediate source canvas AND a clip canvas does not add information.
 * Crops, smart reframing, masks, transitions, grade, effects and transforms
 * still go through the original reference compositor. */
export function canDirectCompositeClip(clip:VideoClip,asset:VideoAsset|undefined,kind:TrackKind,
  width:number,height:number,alpha:number):boolean{
  return (asset?.kind==='video'||asset?.kind==='image')&&width>0&&height>0&&
    kind!=='title'&&alpha===1&&clip.opacity===1&&clip.fadeIn===0&&clip.fadeOut===0&&
    clip.x===0&&clip.y===0&&clip.scale===1&&(clip.scaleY??1)===1&&clip.rotation===0&&
    (clip.anchorX===undefined||clip.anchorX===.5)&&(clip.anchorY===undefined||clip.anchorY===.5)&&
    !clip.flipX&&!clip.flipY&&(!clip.blendMode||clip.blendMode==='source-over')&&
    !clip.crop&&!asset.crop&&!clip.adjustment&&!clip.compound&&!clip.shape&&!clip.smart&&
    !clip.chromaKey&&!clip.mask&&!clip.grade&&!clip.effects?.some(effect=>effect.enabled)&&!clip.keyframes?.length&&
    !clip.animation&&!clip.caption;
}

/** Plain footage doesn't need a WebGPU adapter or shader compilation in
 * the background. Keep the first continuous single-source run on Canvas2D;
 * complex scenes remain eligible for the existing GPU compositor. */
export function canvas2dDirectScene(contract:VideoRenderContract,time:number):boolean{
  const clips=visibleVideoOperations(contract,time);
  if(clips.length!==1)return false;
  // Even an otherwise plain clip may have an authored transition which is
  // spatially dependent on its neighbors beyond the visible time range.
  if(transitionEntries(contract.timeline,time,contract.fps).spans.length)return false;
  const {clip}=clips[0];
  const asset=contract.timeline.assets.find(item=>item.id===clip.assetId);
  const kind=contract.timeline.tracks.find(item=>item.id===clip.trackId)?.kind??'video';
  return !!asset&&!asset.missing&&canDirectCompositeClip(clip,asset,kind,
    contract.width,contract.height,opacityAt(clip,time));
}

async function paintDirectSource(ctx:CanvasRenderingContext2D,clip:VideoClip,asset:VideoAsset,
  localTime:number,state:RenderState,identity:string):Promise<boolean>{
  const {width,height}=state.contract;
  const sourceTime=Math.max(0,sourceTimeAt(clip,localTime));
  const rate=playbackRateAt(clip,localTime);
  state.activeSources.add(identity);
  // frameDirect hands Canvas2D the decoded HTMLVideoElement instead of an
  // intermediate source-sized canvas. Old test/source readers can still use
  // the standard frame() method without changing their contract.
  const image=await (state.sources.frameDirect?.(asset,sourceTime,state.playing&&rate>0,
    state.signal,rate,identity)??state.sources.frame(asset,sourceTime,state.playing&&rate>0,state.signal,rate,identity));
  state.signal?.throwIfAborted();
  const iw='videoWidth' in image?image.videoWidth:image.width;
  const ih='videoHeight' in image?image.videoHeight:image.height;
  if(!iw||!ih)return false;
  const size=fittedSize(iw,ih,width,height,clip.fit);
  // The original sourceLayer draws exactly the same fitted rectangle into
  // an otherwise transparent full-frame layer. paintClip with an identity
  // transform copies that layer at 1:1, so this is the same single resample.
  ctx.drawImage(image,0,0,iw,ih,(width-size.width)/2,(height-size.height)/2,size.width,size.height);
  return true;
}

async function isolatedClip(clip:VideoClip,time:number,state:RenderState,identity:string):Promise<HTMLCanvasElement>{
  const asset=state.assets.get(clip.assetId??'');
  if(asset?.missing)throw Error(`Missing source media: ${asset.name}`);
  const track=state.contract.timeline.tracks.find(t=>t.id===clip.trackId);
  if(!asset&&!clip.compound&&!clip.shape&&!clip.title&&track?.kind!=='title')
    throw Error(`Missing visual source for clip ${clip.id}`);
  const local=clamp(time-clip.start,0,Math.max(0,clip.duration-1e-7));
  const layer=await processedClip(clip,asset,local,state,track?.kind??'video',identity);
  const result=empty(state.contract.width,state.contract.height);
  // For cut extensions, sample the held boundary frame and use its authoring
  // opacity rather than opacityAt(), which is zero outside the clip span.
  const alpha=opacityAt(clip,clip.start+local);
  paintClip(result.getContext('2d')!,clip,layer,local,state.contract,alpha);
  return result;
}

function transitionEntries(scene:VideoTimeline,time:number,fps:number){
  const hidden=new Set(scene.tracks.filter(t=>t.muted||t.kind==='audio').map(t=>t.id));
  const spans=authoredTransitions(scene,fps).filter(span=>time>=span.start&&time<span.end
    &&!hidden.has((span.to??span.from)!.trackId));
  const occupied=new Set<string>();
  for(const span of spans){
    // Distinct independently authored overlapping transition windows require
    // an explicit conflict, not a silently reordered/dropped transition.
    for(const clip of [span.from,span.to])if(clip){
      if(occupied.has(clip.id))throw Error(`Overlapping authored transitions on clip ${clip.id}.`);
      occupied.add(clip.id);
    }
  }
  return {spans,occupied};
}

async function transitionLayer(span:TransitionSpan,time:number,state:RenderState,scope:string):Promise<HTMLCanvasElement>{
  const {width,height,fps,designWidth}=state.contract;
  const from=span.from?await isolatedClip(span.from,time,state,`${scope}${span.from.id}`):empty(width,height);
  const to=span.to?await isolatedClip(span.to,time,state,`${scope}${span.to.id}`):empty(width,height);
  state.signal?.throwIfAborted();
  const progress=clamp((time-span.start)/(span.end-span.start),0,1);
  return await renderVideoTransition(from,to,progress,span.transition,{
    timestamp:time,sourceTime:time,frameIndex:Math.floor(time*fps),fps,
    referenceWidth:designWidth??width,signal:state.signal,historyKey:`${scope}:transition`,
  });
}

/** Declare active decoder identities before rendering. Otherwise a frame with
 * >12 video overlays can evict the first decoders while later ones load. */
function expectedSourceIds(contract:VideoRenderContract,time:number,scope='',depth=0,
  identities=new Set<string>()):Set<string>{
  if(depth>MAX_SCENE_DEPTH)throw Error('Compound video scene nesting exceeds the supported depth.');
  const {spans}=transitionEntries(contract.timeline,time,contract.fps);
  const active=visibleVideoOperations(contract,time).map(item=>item.clip);
  const all=new Map(active.map(clip=>[clip.id,clip]));
  for(const span of spans)for(const clip of [span.from,span.to])if(clip)all.set(clip.id,clip);
  for(const clip of all.values()){
    const identity=`${scope}${clip.id}`;
    if(clip.compound){
      const childTime=Math.max(0,sourceTimeAt(clip,clamp(time-clip.start,0,Math.max(0,clip.duration-1e-7))));
      expectedSourceIds({...contract,timeline:{...clip.compound,assets:contract.timeline.assets},transparent:true},
        childTime,`${identity}/`,depth+1,identities);
    }else if(clip.assetId){
      identities.add(identity);
      if(clip.effects?.some(effect=>effect.enabled&&['video-temporal-echo','video-motion-trail','video-deflicker'].includes(effect.kind)))
        identities.add(`${identity}:history`);
    }
  }
  return identities;
}

async function renderScene(contract:VideoRenderContract,time:number,state:RenderState,scope='',depth=0):Promise<HTMLCanvasElement>{
  if(depth>MAX_SCENE_DEPTH)throw Error('Compound video scene nesting exceeds the supported depth.');
  const {width,height,timeline}=contract;
  // Reuse the preview's hidden root buffer when offered. The queue presents
  // it synchronously before scheduling the next frame; nested compounds and
  // clip/effect layers always allocate their own independent surfaces.
  const target=!scope&&depth===0&&state.target?state.target:empty(width,height);
  if(target.width!==width)target.width=width;
  if(target.height!==height)target.height=height;
  const ctx=target.getContext('2d')!;
  if(!scope&&depth===0&&state.target){
    // Clear even for transparent projects; an aborted previous render may
    // have left incomplete pixels in this otherwise reusable scratch buffer.
    ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over';
    ctx.setTransform(1,0,0,1,0,0);ctx.clearRect(0,0,width,height);
  }
  // Compounds may author their own opaque background. A transparent root
  // export does not inherit the project's optional background color.
  if(!contract.transparent||(scope&&timeline.background)){
    ctx.fillStyle=timeline.background??'#000000';ctx.fillRect(0,0,width,height);
  }
  const working={...state,contract};
  const {spans,occupied}=transitionEntries(timeline,time,contract.fps);
  const regular=visibleVideoOperations(contract,time).filter(item=>!occupied.has(item.clip.id));
  const trackIndex=new Map(timeline.tracks.map((track,i)=>[track.id,i]));
  const entries:[number,number,VideoClip|TransitionSpan,boolean][]=[
    ...regular.map(item=>[item.trackIndex,item.clip.start,item.clip,false] as [number,number,VideoClip,false]),
    ...spans.map(span=>[trackIndex.get((span.to??span.from)!.trackId)??0,span.start,span,true] as [number,number,TransitionSpan,true]),
  ];
  // Bottom track first, top track last. Transition from/to are composited as
  // one operation in their shared track, retaining unrelated overlay layers.
  entries.sort((a,b)=>b[0]-a[0]||a[1]-b[1]);
  for(const [, ,value,isTransition] of entries){
    state.signal?.throwIfAborted();
    if(isTransition){
      const span=value as TransitionSpan;
      const transition=await transitionLayer(span,time,working,scope);
      ctx.drawImage(transition,0,0);continue;
    }
    const clip=value as VideoClip;
    const local=time-clip.start,asset=state.assets.get(clip.assetId??'');
    if(clip.adjustment){
      const original=empty(width,height);original.getContext('2d')!.drawImage(target,0,0);
      const context={timestamp:local,sourceTime:local,
        frameIndex:Math.floor(time*contract.fps),fps:contract.fps,referenceWidth:contract.designWidth??width,
        signal:state.signal,grade:clip.grade,historyKey:`${scope}${clip.id}:adjustment`};
      const workerFrame=await state.processed?.process(original,clip.effects,context,clip.grade,context.historyKey);
      const effects=workerFrame??await processVideoEffects(original,clip.effects??[],context);
      state.signal?.throwIfAborted();
      const alpha=opacityAt(clip,time);
      // Adjustments do not create pixels over transparent areas: they modify
      // the lower stack. A 50%-opacity adjustment blends with that original.
      const composed=empty(width,height),c=composed.getContext('2d')!;
      c.drawImage(target,0,0);c.globalAlpha=alpha;c.drawImage(effects,0,0);
      if(clip.mask){
        const matte=maskCoverage(clip.mask,local,width,height);
        // Blend original outside the mask and the adjusted scene inside it.
        // Drawing a masked adjusted scene over an unmasked base would be wrong
        // for darkening/transparent adjustments and would double alpha.
        const outside=empty(width,height),outer=outside.getContext('2d')!;
        outer.drawImage(target,0,0);
        outer.globalCompositeOperation=clip.mask.invert?'destination-in':'destination-out';
        outer.drawImage(matte,0,0);
        const inside=empty(width,height),inner=inside.getContext('2d')!;
        inner.drawImage(composed,0,0);
        inner.globalCompositeOperation=clip.mask.invert?'destination-out':'destination-in';
        inner.drawImage(matte,0,0);
        ctx.clearRect(0,0,width,height);ctx.drawImage(outside,0,0);ctx.drawImage(inside,0,0);
      }else{ctx.clearRect(0,0,width,height);ctx.drawImage(composed,0,0);}
      continue;
    }
    if(asset?.missing)throw Error(`Missing source media: ${asset.name}`);
    if(!asset&&!clip.compound&&!clip.shape&&!clip.title&&timeline.tracks.find(t=>t.id===clip.trackId)?.kind!=='title')
      throw Error(`Missing visual source for clip ${clip.id}`);
    if(asset?.kind==='audio')continue;
    const alpha=opacityAt(clip,time);if(alpha<=0)continue;
    const kind=timeline.tracks.find(t=>t.id===clip.trackId)?.kind??'video';
    // Scaled one-pass composition is a live-playback optimization. Standalone
    // compatibility exports keep their historical two-stage resampling unless
    // source and output sizes already match exactly.
    if((state.playing||(asset?.width===width&&asset?.height===height))&&
      canDirectCompositeClip(clip,asset,kind,width,height,alpha)){
      if(await paintDirectSource(ctx,clip,asset!,local,working,`${scope}${clip.id}`))continue;
    }
    const layer=await processedClip(clip,asset,local,working,kind,`${scope}${clip.id}`);
    state.signal?.throwIfAborted();paintClip(ctx,clip,layer,local,contract,alpha);
  }
  return target;
}

/** Time is the project clock; editing frames and compatible encoded frames
 * invoke the same compositor with the same scene and effect parameters. */
export async function renderBrowserPreviewFrame(contract:VideoRenderContract,time:number,
  sources:PreviewSourceReader,playing=false,signal?:AbortSignal,processed?:ProcessedLayerCache,
  target?:HTMLCanvasElement,prewarm=true):Promise<HTMLCanvasElement>{
  if(contract.version!==1)throw Error('Unsupported preview render contract.');
  const state:RenderState={contract,sources,playing,signal,activeSources:new Set(),
    assets:new Map(contract.timeline.assets.map(asset=>[asset.id,asset])),processed,target};
  signal?.throwIfAborted();
  // Reserve all visible and transition/history sources before decoder loads.
  sources.pauseUnused(expectedSourceIds(contract,time));
  // The live VideoPreviewCanvas owns a bounded first-frame-aware prewarm
  // policy. Do not warm again inside the compositor for the same frame.
  if(playing&&prewarm)sources.prepareUpcoming?.(contract.timeline,time);
  try{return await renderScene(contract,time,state);}
  finally{sources.pauseUnused(state.activeSources);}
}

export {createVideoRenderContract};
