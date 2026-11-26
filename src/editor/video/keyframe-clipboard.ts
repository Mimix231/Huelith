import {clipKeyLanes} from './clip-key-lanes';
import {keyFrame,type ParameterKey} from './parameter-keys';
import type {VideoClip} from './timeline';

export type KeySelection={lane:string;index:number};
type KeyClipboard={source:VideoClip;first:number;lanes:{id:string;keys:ParameterKey[]}[]};
let clipboard:KeyClipboard|undefined;
export const hasCopiedKeys=()=>!!clipboard?.lanes.length;
export function copySelectedKeys(clip:VideoClip,selection:readonly KeySelection[]):number{
  const lanes=clipKeyLanes(clip).map(lane=>({id:lane.id,keys:lane.keys.filter((_,index)=>selection.some(key=>key.lane===lane.id&&key.index===index))})).filter(lane=>lane.keys.length);
  if(!lanes.length)return 0;
  clipboard={source:structuredClone(clip),first:Math.min(...lanes.flatMap(lane=>lane.keys.map(key=>key.time))),lanes:structuredClone(lanes)};
  return lanes.reduce((count,lane)=>count+lane.keys.length,0);
}
export function pasteSelectedKeys(target:VideoClip,at:number,fps:number):Partial<VideoClip>{
  if(!clipboard)throw Error('Copy keyframes first.');
  const base=Math.max(0,keyFrame(at,fps)/fps),source=clipboard.source;
  const sourceLanes=clipKeyLanes(source);
  let current=target,patch:Partial<VideoClip>={};
  for(const copied of clipboard.lanes){
    const lane=sourceLanes.find(lane=>lane.id===copied.id)!;
    const keys=copied.keys.map(key=>({...key,time:keyFrame(base+key.time-clipboard!.first,fps)/fps}));
    if(keys.some(key=>key.time>target.duration+1e-7))throw Error('The copied animation extends beyond this clip. Move the playhead earlier.');
    if(copied.id.startsWith('mask.')&&!target.mask||copied.id.startsWith('gradeMask.')&&!target.grade?.mask||copied.id==='voice'&&!target.voice)
      throw Error(`Add the matching ${lane.label.toLowerCase()} before pasting these keys.`);
    const effect=source.effects?.find(effect=>copied.id.startsWith(`effect.${effect.id}.`)||copied.id.startsWith(`effectMask.${effect.id}.`));
    let destinationId:string|undefined;
    let virtual=current;
    if(effect){
      const ordinal=source.effects!.filter(e=>e.kind===effect.kind).findIndex(e=>e.id===effect.id);
      const destination=current.effects?.filter(e=>e.kind===effect.kind)[ordinal];
      if(!destination||copied.id.startsWith('effectMask.')&&!destination.mask)
        throw Error(`Add the matching ${lane.label} effect before pasting these keys.`);
      destinationId=destination.id;
      virtual={...current,effects:current.effects?.map(e=>e.id===destination.id?{...e,id:effect.id}:e)};
    }
    const existing=clipKeyLanes(virtual).find(item=>item.id===copied.id)?.keys??[];
    const frames=new Set(keys.map(key=>keyFrame(key.time,fps)));
    const merged=[...existing.filter(key=>!frames.has(keyFrame(key.time,fps))),...keys].sort((a,b)=>a.time-b.time);
    const written=lane.write(virtual,merged);
    if(effect)written.effects=written.effects?.map(e=>e.id===effect.id?{...e,id:destinationId!}:e);
    patch={...patch,...written};current={...current,...written};
  }
  return patch;
}
