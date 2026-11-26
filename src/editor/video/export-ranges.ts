import type {VideoRange,VideoTimeline} from './timeline';

/** Source bounds stay on the project frame grid. An export at another rate
 * samples the same half-open interval from its original timeline time. */
export function selectionExportRange(timeline:VideoTimeline,selected:readonly string[],fps:number):VideoRange|undefined {
  const ids=new Set(selected);
  const clips=timeline.clips.filter(clip=>ids.has(clip.id)).sort((a,b)=>a.start-b.start);
  if(!clips.length||!(fps>0))return;
  const startFrame=Math.round(clips[0].start*fps);
  let endFrame=startFrame;
  for(const clip of clips){
    if(Math.round(clip.start*fps)>endFrame)return;
    endFrame=Math.max(endFrame,Math.round((clip.start+clip.duration)*fps));
  }
  if(endFrame<=startFrame)return;
  const total=Math.max(0,...timeline.clips.map(clip=>clip.start+clip.duration));
  return {id:'current-selection',name:clips.length===1?'Selected clip':'Selected clips',
    start:startFrame/fps,end:Math.min(total,endFrame/fps)};
}

export function countExportFrames(start:number,end:number,fps:number):number {
  if(![start,end,fps].every(Number.isFinite)||end<=start||fps<=0)return 0;
  return Math.max(1,Math.ceil((end-start)*fps-1e-7));
}
