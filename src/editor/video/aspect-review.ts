import type {VideoProject} from '../project-hub';
import {manualTransformAt} from './motion';
import {MAIN_SEQUENCE,type VideoSequence} from './sequences';
import type {VideoClip,VideoTimeline} from './timeline';

export type ReviewAspect='landscape'|'portrait';
export type ShotFraming={fit:NonNullable<VideoClip['fit']>;x:number;y:number;scale:number};

export function aspectPair(project:VideoProject):Partial<Record<ReviewAspect,VideoSequence>>{
  if(!project.timeline)return {};
  const current={...project.sequence??MAIN_SEQUENCE,scene:project.timeline,width:project.width,height:project.height,fps:project.fps};
  const links=project.linkedVariants,master=links?.[current.id]??current.id;
  const pair:Partial<Record<ReviewAspect,VideoSequence>>={};
  for(const sequence of [current,...project.sequences??[]]){
    if((links?.[sequence.id]??sequence.id)!==master||sequence.width===sequence.height)continue;
    const aspect=sequence.width>sequence.height?'landscape':'portrait';
    pair[aspect]??=sequence;
  }
  return pair;
}

export function shotFraming(clip:VideoClip,time:number):ShotFraming{
  const {x,y,scale}=manualTransformAt(clip,Math.max(0,Math.min(clip.duration,time-clip.start)));
  return {fit:clip.fit??'fit',x,y,scale};
}

export function applyShotFraming(timeline:VideoTimeline,id:string,reference:ShotFraming,framing:ShotFraming):VideoTimeline{
  const clip=timeline.clips.find(item=>item.id===id);
  if(!clip||timeline.tracks.find(track=>track.id===clip.trackId)?.locked)return timeline;
  const dx=framing.x-reference.x,dy=framing.y-reference.y,zoom=framing.scale/reference.scale;
  const bounded=(value:number)=>Math.max(-10000,Math.min(10000,value));
  const scale=(value:number)=>Math.max(.01,Math.min(8,value*zoom));
  // Apply the reframe as a shot offset, including on existing motion lanes.
  // A constant framing adjustment still leaves the user's animation editable.
  const move=(parameter:string,value:number)=>{
    if(parameter==='x')return bounded(value+dx);
    if(parameter==='y')return bounded(value+dy);
    if(parameter==='scale'||parameter==='scaleY')return scale(value);
    return value;
  };
  const updated={...clip,fit:framing.fit,autoAspectFill:clip.fit===framing.fit?clip.autoAspectFill:undefined,
    x:move('x',clip.x),y:move('y',clip.y),scale:Math.max(.05,scale(clip.scale)),
    scaleY:clip.scaleY===undefined?undefined:Math.max(.05,scale(clip.scaleY)),
    keyframes:clip.keyframes?.map(key=>({...key,value:move(key.parameter,key.value)}))};
  return {...timeline,clips:timeline.clips.map(item=>item===clip?updated:item)};
}
