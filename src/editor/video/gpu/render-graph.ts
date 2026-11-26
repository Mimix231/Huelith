/** Round 8: common, deterministic scene description for WebGPU and native wgpu.
 * React owns authoring. Neither renderer invents its own layer order/timing.
 * This first GPU milestone handles ordinary images/video and animated affine
 * transforms. Other authored operations are deliberately not misrepresented
 * as GPU supported; migration happens as individual WGSL passes are completed.
 */
import {opacityAt,type VideoAsset,type VideoClip} from '../timeline';
import {transformAt} from '../motion';
import {sourceTimeAt,playbackRateAt} from '../clip-timing';
import {visibleVideoOperations,type VideoRenderContract} from '../preview-render-contract';
import {authoredTransitions} from '../transition-placement';
import {clipCrop,maskAt} from '../clip-layout';
import {VIDEO_TEMPORAL_KINDS,VIDEO_TIME_VARYING_KINDS} from '../effects/catalog';

export function gpuColorFilter(clip:VideoClip){
  const effects=clip.effects?.filter(e=>e.enabled)??[];
  return effects.length===1&&effects[0].kind==='video-filter'&&!effects[0].mask&&!clip.grade&&
    !effects[0].keyframes?.some(key=>key.parameter!=='amount')?effects[0]:undefined;
}
function staticOverlayTreatment(clip:VideoClip){
  return !clip.effects?.some(e=>e.enabled&&(e.keyframes?.length||e.mask?.keys||
      VIDEO_TIME_VARYING_KINDS.has(e.kind)||VIDEO_TEMPORAL_KINDS.has(e.kind)))&&
    !clip.grade?.keys&&!clip.grade?.mask?.keys&&!clip.grade?.basic?.grain;
}

export const GPU_RENDER_GRAPH_VERSION=1 as const;
export type GpuLayerGeometry={
  /** Output-centre translation in fractions of the scene dimensions. */
  positionScale:[number,number,number,number];
  /** Cosine, sine, opacity, output aspect ratio for pixel-correct rotation. */
  rotationOpacity:[number,number,number,number];
  /** UV region into the original source (crop is applied before fitting). */
  sourceRect:[number,number,number,number];
  /** Mask coordinates measured in the untransformed project canvas. */
  maskRect:[number,number,number,number];
  /** 0 = no mask; 1 = rectangle; 2 = ellipse; second component = invert. */
  maskFlags:[number,number,number,number];
};
export type GpuSourceLayer={
  id:string;asset:VideoAsset|null;clip:VideoClip;identity:string;
  kind:'media'|'text'|'shape';
  sourceTime:number;playbackRate:number;
  opacity:number;localTime:number;
};
export type GpuFrameGraph={
  version:typeof GPU_RENDER_GRAPH_VERSION;width:number;height:number;fps:number;
  background:[number,number,number,number];transparent:boolean;
  layers:GpuSourceLayer[];
};
export type GpuPreparedLayer=GpuSourceLayer&{geometry:GpuLayerGeometry;
  image:HTMLCanvasElement|HTMLVideoElement|HTMLImageElement;stableTexture:boolean};
export type GpuPreparedScene={graph:GpuFrameGraph;layers:GpuPreparedLayer[]};

const finite=(value:number)=>Number.isFinite(value);
export function hexBackground(hex:string|undefined,transparent:boolean):[number,number,number,number]{
  if(transparent)return [0,0,0,0];
  if(!hex||!/^#[\da-f]{6}$/i.test(hex))return [0,0,0,1];
  return [parseInt(hex.slice(1,3),16)/255,parseInt(hex.slice(3,5),16)/255,
    parseInt(hex.slice(5,7),16)/255,1];
}

/** A GPU operation is eligible only if its authored semantics can be reproduced.
 * Unsupported spatial effects and temporal transitions keep the reference compositor. */
function gpuHardMask(clip:VideoClip):boolean{
  const mask=clip.mask;
  if(!mask)return true;
  if(mask.shape!=='rectangle'&&mask.shape!=='ellipse')return false;
  // Animated mask keys are fine: we evaluate them at the current frame.
  return mask.feather===0&&!mask.featherKeys?.length&&!mask.keys?.feather?.length&&
    (mask.rotation??0)===0&&!mask.keys?.rotation?.length;
}
export function gpuSimpleClip(clip:VideoClip,asset:VideoAsset|undefined,time?:number):asset is VideoAsset{
  return !!asset&&!asset.missing&&(asset.kind==='video'||asset.kind==='image')&&
    (!clip.blendMode||clip.blendMode==='source-over')&&
    gpuHardMask(clip)&&!clip.chromaKey&&!clip.smart&&!clip.adjustment&&
    !clip.compound&&!clip.shape&&!clip.caption&&!clip.grade&&
    (!clip.effects?.some(effect=>effect.enabled)||!!gpuColorFilter(clip))&&idleGpuTransitions(clip,time);
}
function idleGpuTransitions(clip:VideoClip,time:number|undefined):boolean {
  return (!clip.transitionIn||time!==undefined&&time>=clip.start+clip.transitionIn.duration)&&
    (!clip.transitionOut||time!==undefined&&time<clip.start+clip.duration-clip.transitionOut.duration);
}
function gpuOverlayClip(clip:VideoClip,time:number):boolean{
  return (!clip.blendMode||clip.blendMode==='source-over')&&gpuHardMask(clip)&&
    !clip.chromaKey&&!clip.smart&&!clip.adjustment&&!clip.compound&&staticOverlayTreatment(clip)&&
    idleGpuTransitions(clip,time)&&!clip.textStyle?.reveal;
}

// Asset and track identity are immutable during playback. Reusing these maps
// avoids rebuilding them 60 times/second on large cut-heavy gameplay timelines.
const gpuAssetIndexes=new WeakMap<VideoRenderContract['timeline']['assets'],Map<string,VideoAsset>>();
const gpuTrackIndexes=new WeakMap<VideoRenderContract['timeline']['tracks'],Map<string,VideoRenderContract['timeline']['tracks'][number]>>();
function gpuAssets(assets:VideoRenderContract['timeline']['assets']){
  let lookup=gpuAssetIndexes.get(assets);
  if(!lookup){lookup=new Map(assets.map(asset=>[asset.id,asset]));gpuAssetIndexes.set(assets,lookup);}
  return lookup;
}
function gpuTracks(tracks:VideoRenderContract['timeline']['tracks']){
  let lookup=gpuTrackIndexes.get(tracks);
  if(!lookup){lookup=new Map(tracks.map(track=>[track.id,track]));gpuTrackIndexes.set(tracks,lookup);}
  return lookup;
}

export function gpuFrameGraph(contract:VideoRenderContract,time:number):GpuFrameGraph|null{
  if(contract.version!==1||!finite(time)||time<0)return null;
  if(authoredTransitions(contract.timeline,contract.fps).some(span=>time>=span.start&&time<span.end))return null;
  const visible=visibleVideoOperations(contract,time);
  const assets=gpuAssets(contract.timeline.assets);
  const tracks=gpuTracks(contract.timeline.tracks);
  const layers:GpuSourceLayer[]=[];
  for(const {clip} of visible){
    const opacity=opacityAt(clip,time);
    if(!finite(opacity))return null;
    const asset=assets.get(clip.assetId??'');
    // A fade can be completely black on its first frame. Retain the eligible
    // video operation there so a contiguous decoder can hand off on the cut.
    if(opacity<=0&&!(clip.fadeIn>0&&time-clip.start<1/contract.fps&&asset?.kind==='video'&&gpuSimpleClip(clip,asset,time)))continue;
    const title=tracks.get(clip.trackId)?.kind==='title'||!asset;
    const kind:GpuSourceLayer['kind']=clip.shape?'shape':title?'text':'media';
    if(kind==='media'?!gpuSimpleClip(clip,asset,time):!gpuOverlayClip(clip,time))return null;
    if(kind==='text'&&!clip.title)return null;
    if(kind==='media'&&title)return null;
    const localTime=time-clip.start;
    layers.push({id:clip.id,clip,asset:kind==='media'?asset??null:null,kind,
      identity:clip.id,localTime,opacity,
      sourceTime:Math.max(0,sourceTimeAt(clip,localTime)),
      playbackRate:playbackRateAt(clip,localTime)});
  }
  return {version:GPU_RENDER_GRAPH_VERSION,width:contract.width,height:contract.height,fps:contract.fps,
    background:hexBackground(contract.timeline.background,contract.transparent),
    transparent:contract.transparent,layers};
}

/** Uses the original canvas transform semantics including non-square footage,
 * centre-fitting, negative flip axes and keyframed rotation. */
export function gpuLayerGeometry(layer:GpuSourceLayer,width:number,height:number,
  sourceWidth:number,sourceHeight:number):GpuLayerGeometry{
  if(![width,height,sourceWidth,sourceHeight].every(value=>finite(value)&&value>0))
    throw Error('GPU layer requires nonempty source and output dimensions.');
  const crop=layer.kind==='media'?clipCrop(layer.asset??undefined,layer.clip):{x:0,y:0,width:1,height:1};
  const contentWidth=sourceWidth*crop.width,contentHeight=sourceHeight*crop.height;
  const fit=layer.kind==='media'?layer.clip.fit??'fit':'stretch';
  const ratio=fit==='fill'?Math.max(width/contentWidth,height/contentHeight):
    Math.min(width/contentWidth,height/contentHeight);
  const fittedX=fit==='stretch'?1:ratio*contentWidth/width;
  const fittedY=fit==='stretch'?1:ratio*contentHeight/height;
  const transform=transformAt(layer.clip,layer.localTime,width/height);
  const theta=transform.rotation*Math.PI/180;
  const positionScale:[number,number,number,number]=[
    transform.x,transform.y,
    fittedX*transform.scale*(layer.clip.flipX?-1:1),
    fittedY*transform.scaleY*(layer.clip.flipY?-1:1),
  ];
  const rotationOpacity:[number,number,number,number]=[
    Math.cos(theta),-Math.sin(theta),Math.max(0,Math.min(1,layer.opacity)),width/height,
  ];
  const sourceRect:[number,number,number,number]=[crop.x,crop.y,crop.width,crop.height];
  const mask=layer.clip.mask?maskAt(layer.clip.mask,layer.localTime):undefined;
  const maskRect:[number,number,number,number]=mask?
    [mask.region.x,mask.region.y,mask.region.width,mask.region.height]:[0,0,1,1];
  const maskFlags:[number,number,number,number]=mask?
    [mask.shape==='ellipse'?2:1,mask.invert?1:0,fittedX,fittedY]:[0,0,fittedX,fittedY];
  if(![...positionScale,...rotationOpacity,...sourceRect,...maskRect,...maskFlags].every(finite))throw Error('Invalid GPU scene transform.');
  return {positionScale,rotationOpacity,sourceRect,maskRect,maskFlags};
}

export function gpuUniformBytes(geometry:GpuLayerGeometry):Float32Array{
  return new Float32Array([...geometry.positionScale,...geometry.rotationOpacity,
    ...geometry.sourceRect,...geometry.maskRect,...geometry.maskFlags]);
}

/** The reference raster applies the LUT to fitted pixels before resampling
 * them again for the clip's transform. A nonlinear LUT cannot be moved past
 * that second sampling step. Prepare a separate project-sized GPU pass. */
export function gpuFilterPass(layer:GpuSourceLayer,geometry:GpuLayerGeometry,width:number,height:number):
    {source:GpuLayerGeometry;output:GpuLayerGeometry}|undefined {
  const [x,y,scaleX,scaleY]=geometry.positionScale;
  const [, ,fittedX,fittedY]=geometry.maskFlags;
  if(Math.abs(scaleX)===fittedX&&Math.abs(scaleY)===fittedY&&geometry.rotationOpacity[1]===0&&
    Math.abs(x*width-Math.round(x*width))<1e-6&&Math.abs(y*height-Math.round(y*height))<1e-6)return;
  return {
    source:{...geometry,positionScale:[0,0,fittedX,fittedY],rotationOpacity:[1,0,1,width/height],
      maskFlags:[0,0,fittedX,fittedY]},
    output:gpuLayerGeometry({...layer,kind:'shape'},width,height,width,height),
  };
}

