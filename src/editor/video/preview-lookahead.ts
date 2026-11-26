import type {VideoClip} from './timeline';
import type {VideoRenderContract} from './preview-render-contract';
import {gpuColorFilter,gpuFrameGraph} from './gpu/render-graph';
import {VIDEO_TEMPORAL_KINDS} from './effects/catalog';

const sorted=new WeakMap<VideoClip[],VideoClip[]>();

/** Inspect only nearby effect/grade cuts. Warm work that the exact preview
 * will use, with no early frame presentation or second decoder. */
export function upcomingVideoWork(plan:VideoRenderContract,time:number,leadSeconds=3){
  let cuts=sorted.get(plan.timeline.clips);
  if(!cuts){
    cuts=plan.timeline.clips.filter(clip=>clip.grade||clip.effects?.some(effect=>effect.enabled)).sort((a,b)=>a.start-b.start);
    sorted.set(plan.timeline.clips,cuts);
  }
  let left=0,right=cuts.length;
  while(left<right){const middle=(left+right)>>>1;if(cuts[middle].start<=time)left=middle+1;else right=middle;}
  const tracks=new Map(plan.timeline.tracks.map(track=>[track.id,track]));
  const looks=new Set<string>();
  let spatial=false;
  for(let i=left;i<cuts.length&&cuts[i].start<=time+leadSeconds;i++){
    const clip=cuts[i],track=tracks.get(clip.trackId);
    if(!track||track.muted||track.kind==='audio')continue;
    const look=gpuColorFilter(clip)?.parameters?.lookId;
    const probe=Math.ceil((clip.start-1e-7)*plan.fps)/plan.fps+1/plan.fps;
    if(look&&looks.has(look))continue;
    if(look&&probe<clip.start+clip.duration&&gpuFrameGraph(plan,probe)?.layers.some(layer=>layer.clip===clip)){
      if(looks.size<2)looks.add(look);
    }else if(!clip.effects?.some(effect=>effect.enabled&&VIDEO_TEMPORAL_KINDS.has(effect.kind)))spatial=true;
    if(looks.size===2&&spatial)break;
  }
  return {looks:[...looks],spatial};
}
