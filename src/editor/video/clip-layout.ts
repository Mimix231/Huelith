import type { VideoAsset, VideoClip, VideoTimeline } from './timeline';
import {MASK_PARAMETERS,type ClipMask,type CropRegion,type MaskParameter} from './studio-types';
import {keysFromOffset,mapParameterKeys,parameterAt} from './parameter-keys';
import {motionAt,type MotionSample,type SmartFootage} from './smart-footage';
import {createSurface} from '../canvas-surface';

const whole: CropRegion = { x: 0, y: 0, width: 1, height: 1 };

export function clipCrop(asset: VideoAsset | undefined, clip: VideoClip): CropRegion {
  const base = asset?.crop ?? whole, crop = clip.crop ?? whole;
  return {
    x: base.x + crop.x * base.width, y: base.y + crop.y * base.height,
    width: base.width * crop.width, height: base.height * crop.height,
  };
}

export function fittedSize(sourceWidth: number, sourceHeight: number, width: number, height: number, fit: VideoClip['fit']) {
  if (fit === 'stretch') return { width, height };
  const scale = fit === 'fill' ? Math.max(width / sourceWidth, height / sourceHeight)
    : Math.min(width / sourceWidth, height / sourceHeight);
  return { width: sourceWidth * scale, height: sourceHeight * scale };
}

export function frameFootageForCanvas(timeline:VideoTimeline,mode:'fill'|'restore'):VideoTimeline{
  const tracks=new Map(timeline.tracks.map(track=>[track.id,track]));
  const assets=new Map(timeline.assets.map(asset=>[asset.id,asset]));
  let changed=false;
  const clips=timeline.clips.map(clip=>{
    const track=tracks.get(clip.trackId);
    if(track?.kind!=='video'||track.locked)return clip;
    if(mode==='restore'){
      if(!clip.autoAspectFill)return clip;
      const {fit,autoAspectFill,...original}=clip;
      changed=true;
      return original;
    }
    const asset=clip.assetId?assets.get(clip.assetId):undefined;
    // Fit mode and transform belong to the editor once explicitly set.
    if(!asset||asset.kind==='audio'||asset.sticker||track.purpose==='stickers'||clip.fit!==undefined||
      clip.adjustment||clip.compound||clip.mask||clip.chromaKey||clip.smart?.matte||
      clip.x!==0||clip.y!==0||clip.rotation!==0||clip.scale<1||(clip.scaleY??clip.scale)<1||
      clip.animation||clip.keyframes?.some(key=>key.parameter!=='opacity')||
      clip.blendMode&&clip.blendMode!=='source-over')return clip;
    changed=true;
    return {...clip,fit:'fill' as const,autoAspectFill:true as const};
  });
  return changed?{...timeline,clips}:timeline;
}

export function maskPath(ctx: CanvasRenderingContext2D, mask: NonNullable<VideoClip['mask']>, width: number, height: number) {
  const box = mask.region;
  const x=-box.width*width/2,y=-box.height*height/2;
  ctx.save();
  ctx.translate((box.x+box.width/2-.5)*width,(box.y+box.height/2-.5)*height);
  ctx.rotate((mask.rotation??0)*Math.PI/180);
  ctx.beginPath();
  if (mask.shape === 'ellipse') ctx.ellipse(0,0,-x,-y,0,0,2*Math.PI);
  else if(mask.shape==='polygon'&&mask.vertices?.length){
    mask.vertices.forEach(([u,v],index)=>{
      const xx=x+u*box.width*width,yy=y+v*box.height*height;
      if(index)ctx.lineTo(xx,yy);else ctx.moveTo(xx,yy);
    });
    ctx.closePath();
  }
  else ctx.rect(x, y, box.width * width, box.height * height);
  ctx.restore();
}

const constrain=(n:number,limit:number)=>Math.max(-limit,Math.min(limit,n));
export function motionCovers(points:readonly {time:number}[],time:number) {
  return points.length>0&&time>=points[0].time-.12&&time<=points.at(-1)!.time+.12;
}

export function footagePlacement(smart:SmartFootage|undefined,time:number,outputWidth:number,outputHeight:number,width:number,height:number,
  crop:CropRegion,flipX:boolean,flipY:boolean) {
  const stabilized=smart?.stabilization&&motionCovers(smart.stabilization.points,time)?smart.stabilization:undefined;
  const scale=stabilized?.zoom??1;
  const shift=stabilized?motionAt(stabilized.points,time):undefined;
  const tracked:MotionSample|undefined=smart?.track&&motionCovers(smart.track.points,time)?motionAt(smart.track.points,time):undefined;
  let x=(shift?.x??0)*width*scale*(flipX?-1:1),y=(shift?.y??0)*height*scale*(flipY?-1:1);
  if(smart?.reframe&&tracked){
    const centerX=((tracked.x-crop.x)/crop.width-.5)*(flipX?-1:1),centerY=((tracked.y-crop.y)/crop.height-.5)*(flipY?-1:1);
    x=constrain(x-centerX*width*scale,Math.max(0,(width*scale-outputWidth)/2));
    y=constrain(y-centerY*height*scale,Math.max(0,(height*scale-outputHeight)/2));
  }
  return {x,y,scale,tracked};
}

export function footageCanvasLayout(clip:VideoClip,asset:VideoAsset|undefined,time:number,width:number,height:number,
  mediaWidth=asset?.width??width,mediaHeight=asset?.height??height){
  const crop=clipCrop(asset,clip);
  const smart=asset&&clip.smart?.revision===(asset.revision??0)?clip.smart:undefined;
  const reframe=smart?.reframe&&smart.track&&motionCovers(smart.track.points,time);
  const fit=fittedSize(mediaWidth*crop.width,mediaHeight*crop.height,width,height,reframe?'fill':clip.fit);
  const place=footagePlacement(smart,time,width,height,fit.width,fit.height,crop,false,false);
  const w=fit.width*place.scale,h=fit.height*place.scale;
  return {crop,smart,tracked:place.tracked,x:(width-w)/2+place.x,y:(height-h)/2+place.y,width:w,height:h};
}

export function footageCanvasPoint(layout:ReturnType<typeof footageCanvasLayout>,point:{x:number;y:number}){
  return {x:layout.x+(point.x-layout.crop.x)*layout.width/layout.crop.width,
    y:layout.y+(point.y-layout.crop.y)*layout.height/layout.crop.height};
}
export function maskFeatherAt(mask:ClipMask,time:number):number{
  return parameterAt(mask.keys?.feather??mask.featherKeys,time,mask.feather);
}

export function maskValue(mask:ClipMask,name:MaskParameter):number{
  if(name==='feather')return mask.feather;
  if(name==='rotation')return mask.rotation??0;
  return mask.region[name];
}

export function maskAt(mask:ClipMask,time:number):ClipMask{
  if(!mask.keys&&!mask.featherKeys?.length)return mask;
  const values=Object.fromEntries(MASK_PARAMETERS.map(name=>[name,name==='feather'?maskFeatherAt(mask,time):
    parameterAt(mask.keys?.[name],time,maskValue(mask,name))])) as Record<MaskParameter,number>;
  const clamp=(value:number,min:number,max:number)=>Math.min(max,Math.max(min,value));
  const x=clamp(values.x,0,.999),y=clamp(values.y,0,.999);
  return {...mask,region:{x,y,width:clamp(values.width,.001,1-x),height:clamp(values.height,.001,1-y)},
    rotation:values.rotation,feather:clamp(values.feather,0,.25)};
}

/** Existing Follow subject projects keep their authored offset. New tracking
 * can bake the path to regular x/y lanes for frame-by-frame corrections. */
export function maskOnFootage(mask:ClipMask,clip:VideoClip,asset:VideoAsset|undefined,localTime:number,sourceTime:number,width:number,height:number){
  if(!mask.followTrack)return mask;
  const layout=footageCanvasLayout(clip,asset,sourceTime,width,height),first=layout.smart?.track?.points[0];
  if(!first||!layout.tracked)return mask;
  const evaluated=maskAt(mask,localTime),{region}=evaluated;
  const current=footageCanvasPoint(layout,layout.tracked);
  const initial=footageCanvasPoint(footageCanvasLayout(clip,asset,first.time,width,height),first);
  return {...evaluated,keys:undefined,featherKeys:undefined,region:{...region,
    x:Math.min(1-region.width,Math.max(0,region.x+(current.x-initial.x)/width)),
    y:Math.min(1-region.height,Math.max(0,region.y+(current.y-initial.y)/height))}};
}

export function rebaseMask(mask:ClipMask|undefined,offset:number,stretch=1):ClipMask|undefined{
  if(!mask)return undefined;
  const edit=(keys:ClipMask['featherKeys'])=>keysFromOffset(keys,offset)?.map(key=>({...key,time:key.time*stretch}));
  return {...mask,featherKeys:edit(mask.featherKeys),keys:mapParameterKeys(mask.keys,edit)};
}

export function maskCoverage(authored:ClipMask,time:number,width:number,height:number){
  const mask=maskAt(authored,time),surface=createSurface();surface.width=width;surface.height=height;
  const ctx=surface.getContext('2d')!;
  ctx.translate(width/2,height/2);maskPath(ctx,mask,width,height);
  if(mask.feather)ctx.filter=`blur(${Math.min(width,height)*mask.feather}px)`;
  ctx.fill();
  return surface;
}

export function compositeThroughMask(before:HTMLCanvasElement,after:HTMLCanvasElement,mask:ClipMask,time:number){
  const width=before.width,height=before.height,coverage=maskCoverage(mask,time,width,height);
  const output=createSurface(),selection=createSurface();
  output.width=selection.width=width;output.height=selection.height=height;
  const ctx=output.getContext('2d')!,selected=selection.getContext('2d')!;
  selected.drawImage(after,0,0);selected.globalCompositeOperation=mask.invert?'destination-out':'destination-in';selected.drawImage(coverage,0,0);
  ctx.drawImage(before,0,0);ctx.globalCompositeOperation=mask.invert?'destination-in':'destination-out';ctx.drawImage(coverage,0,0);
  ctx.globalCompositeOperation='lighter';ctx.drawImage(selection,0,0);return output;
}

