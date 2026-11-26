import {sourceBeatToTimeline} from './audio-analysis';
import {footageCanvasLayout,footageCanvasPoint,maskAt} from './clip-layout';
import {manualTransformAt,transformAt} from './motion';
import {playbackRateAt,retimeClipCurve,sourceBounds,sourceTimeAt,type SpeedPoint} from './clip-timing';
import type {ClipMask,ClipTransformKey} from './studio-types';
import type {TimelineMarker,VideoAsset,VideoClip} from './timeline';

function trackingPoints(source:VideoClip,asset:VideoAsset){
  const smart=source.smart;
  if(!smart?.track||smart.revision!==(asset.revision??0)||!asset.width||!asset.height)
    throw Error('Track the subject on a source clip first.');
  const forward=playbackRateAt(source,0)>0,start=sourceTimeAt(source,0),end=sourceTimeAt(source,source.duration);
  return smart.track.points.flatMap(point=>{
    if(point.confidence<.25)return [];
    let time=sourceBeatToTimeline(source,point.time);
    if(!forward&&end<start&&point.time<=start&&point.time>end){
      let lo=0,hi=source.duration;
      for(let step=0;step<28;step++){
        const mid=(lo+hi)/2;
        if(sourceTimeAt(source,mid)>point.time)lo=mid;else hi=mid;
      }
      time=source.start+(lo+hi)/2;
    }
    return Number.isFinite(time)?[{point,time}]:[];
  }).sort((a,b)=>a.time-b.time);
}

export function pinOverlay(overlay:VideoClip,source:VideoClip,asset:VideoAsset,width:number,height:number):ClipTransformKey[]{
  const keys:ClipTransformKey[]=[];
  for(const {point,time} of trackingPoints(source,asset)){
    if(time<overlay.start||time>=overlay.start+overlay.duration)continue;
    const t=transformAt(source,time-source.start,width/height);
    const position=footageCanvasPoint(footageCanvasLayout(source,asset,point.time,width,height),point);
    const x=(position.x-width/2)*t.scale*(source.flipX?-1:1),y=(position.y-height/2)*t.scaleY*(source.flipY?-1:1);
    const angle=t.rotation*Math.PI/180;
    const local=time-overlay.start,target=transformAt(overlay,local,width/height),base=manualTransformAt(overlay,local);
    keys.push({parameter:'x',time:local,value:base.x-target.x+t.x+(x*Math.cos(angle)-y*Math.sin(angle))/width},
      {parameter:'y',time:local,value:base.y-target.y+t.y+(x*Math.sin(angle)+y*Math.cos(angle))/height});
  }
  if(keys.length<4)throw Error('Place the overlay over at least two confident tracking samples.');
  const retained=overlay.keyframes?.filter(key=>key.parameter!=='x'&&key.parameter!=='y')??[];
  if(retained.length+keys.length>4096)throw Error('The tracking path exceeds the clip key limit. Track a shorter section.');
  return [...retained,...keys];
}

export function bakeTrackedMask(clip:VideoClip,asset:VideoAsset,width:number,height:number):ClipMask{
  const points=trackingPoints(clip,asset);
  if(points.length<2)throw Error('Track at least two confident samples within the clip.');
  const mask:ClipMask=clip.mask??{shape:'ellipse',region:{x:.28,y:.18,width:.44,height:.64},feather:.035};
  const centers=points.map(({point,time})=>{
    const local=time-clip.start,evaluated=maskAt(mask,local);
    const pos=footageCanvasPoint(footageCanvasLayout(clip,asset,point.time,width,height),point);
    const left=pos.x/width-evaluated.region.width/2,top=pos.y/height-evaluated.region.height/2;
    return {time:local,x:Math.max(0,Math.min(1-evaluated.region.width,left)),y:Math.max(0,Math.min(1-evaluated.region.height,top))};
  });
  return {...mask,followTrack:undefined,keys:{...mask.keys,
    x:centers.map(({time,x})=>({time,value:x})),y:centers.map(({time,y})=>({time,value:y}))}};
}

/** Preserve both source endpoints and the existing edit length. The spaces
 * between the speed pulses compensate for the extra distance on each beat. */
export function retimeOnBeats(clip:VideoClip,markers:readonly TimelineMarker[],head:number,fps:number):Partial<VideoClip>{
  if(clip.holdFrame!==undefined||playbackRateAt(clip,0)<=0)throw Error('Choose a clip playing forward to add beat speed ramps.');
  const edge=Math.max(2/fps,.07),nearby=markers.filter(marker=>marker.kind==='beat'&&marker.time>clip.start+edge&&
    marker.time<clip.start+clip.duration-edge).sort((a,b)=>Math.abs(a.time-head)-Math.abs(b.time-head));
  const beats:number[]=[];
  for(const marker of nearby){
    if(beats.length===4)break;
    if(beats.every(time=>Math.abs(time-marker.time)>2*edge))beats.push(marker.time);
  }
  if(!beats.length)throw Error('Add beat markers within the part of the clip you want to retime.');
  const curve:SpeedPoint[]=[{at:0,rate:1},...beats.sort((a,b)=>a-b).flatMap(time=>[-edge,0,edge].map(delta=>({
    at:(time+delta-clip.start)/clip.duration,rate:delta===0?1.8:1,
  }))),{at:1,rate:1}];
  const area=curve.slice(1).reduce((sum,point,index)=>sum+(point.at-curve[index].at)*(point.rate+curve[index].rate)/2,0);
  const [lo,hi]=sourceBounds(clip),scale=(hi-lo)/(clip.duration*area);
  const patch=retimeClipCurve(clip,curve.map(point=>({...point,rate:point.rate*scale})));
  const stretch=clip.duration/patch.duration!;
  return {sourceIn:patch.sourceIn,maintainPitch:patch.maintainPitch,speedCurve:patch.speedCurve,
    sourceMap:patch.sourceMap?.map(key=>({...key,time:key.time*stretch}))};
}

export function beatPulsePoints(clip:VideoClip,markers:readonly TimelineMarker[],base:number,peak:number){
  const beats=[...new Set(markers.filter(marker=>marker.kind==='beat'&&marker.time>=clip.start&&marker.time<clip.start+clip.duration)
    .map(marker=>marker.time-clip.start))].sort((a,b)=>a-b).slice(0,1100);
  if(!beats.length)throw Error('Add or detect beats within this clip first.');
  const points=new Map<number,number>([[0,base],[clip.duration,base]]);
  beats.forEach((time,index)=>{
    const previous=beats[index-1]??0,next=beats[index+1]??clip.duration;
    points.set(Math.max(0,time-Math.min(.05,(time-previous)/2)),base);
    points.set(time,peak);
    points.set(Math.min(clip.duration,time+Math.min(.18,(next-time)/2)),base);
  });
  return [...points].sort((a,b)=>a[0]-b[0]).map(([time,value])=>({time,value}));
}
