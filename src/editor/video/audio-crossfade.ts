import {playbackRateAt,sourceExtension,sourcePosition} from './clip-timing';
import type {VideoAsset,VideoClip,VideoScene,VideoTimeline} from './timeline';

export type AudioCut={from:VideoClip;to:VideoClip;before:number;after:number;linear:boolean};
export type AudioCrossfade={cut:AudioCut;start:number;end:number;duration:number};
export type AudioBlend={start:number;end:number;enter:boolean;linear?:boolean};
export const MAX_AUDIO_CROSSFADE=12;

export function audioCuts(scene:VideoScene,assets:ReadonlyMap<string,VideoAsset>):AudioCut[]{
  const byTrack=new Map<string,VideoClip[]>();
  const lanes=new Set(scene.tracks.filter(track=>track.kind!=='title'&&!track.muted).map(track=>track.id));
  for(const clip of scene.clips){
    const asset=assets.get(clip.assetId??'');
    if(!lanes.has(clip.trackId)||!asset||asset.kind==='image'||asset.hasAudio===false||clip.audioMuted||playbackRateAt(clip,0)<=0
      ||clip.volume<=0&&!clip.volumeKeys?.some(key=>key.value>0))continue;
    const clips=byTrack.get(clip.trackId)??[];clips.push(clip);byTrack.set(clip.trackId,clips);
  }
  const cuts:AudioCut[]=[];
  for(const clips of byTrack.values()){
    clips.sort((a,b)=>a.start-b.start);
    for(let index=1;index<clips.length;index++){
      const from=clips[index-1],to=clips[index];
      if(Math.abs(from.start+from.duration-to.start)>.001)continue;
      const before=Math.max(0,Math.min(from.duration/2,sourceExtension(to,assets.get(to.assetId!), 'left')));
      const after=Math.max(0,Math.min(to.duration/2,sourceExtension(from,assets.get(from.assetId!), 'right')));
      const linear=from.assetId===to.assetId&&Math.abs(sourcePosition(from,from.duration)-to.sourceIn)<.001;
      cuts.push({from,to,before,after,linear});
    }
  }
  return cuts;
}

export function audioCrossfade(cut:AudioCut,duration:number):AudioCrossfade|undefined{
  const length=Math.min(MAX_AUDIO_CROSSFADE,duration,cut.before+cut.after);
  if(length<.001)return;
  const before=Math.min(cut.before,Math.max(length/2,length-cut.after));
  return {cut,start:cut.to.start-before,end:cut.to.start+length-before,duration:length};
}

export function editAudioCrossfade(timeline:VideoTimeline,incoming:string,duration:number):VideoTimeline{
  const to=timeline.clips.find(clip=>clip.id===incoming);
  if(!to||timeline.tracks.find(track=>track.id===to.trackId)?.locked)return timeline;
  let audioCrossfadeIn:VideoClip['audioCrossfadeIn'];
  if(duration>0){
    const cut=audioCuts(timeline,new Map(timeline.assets.map(asset=>[asset.id,asset]))).find(item=>item.to.id===incoming);
    const blend=cut&&audioCrossfade(cut,duration);
    if(!blend)throw Error('Leave a little unused source audio near this cut to crossfade it.');
    audioCrossfadeIn={previous:blend.cut.from.id,duration:blend.duration};
  }
  if(to.audioCrossfadeIn?.previous===audioCrossfadeIn?.previous&&to.audioCrossfadeIn?.duration===audioCrossfadeIn?.duration)return timeline;
  return {...timeline,clips:timeline.clips.map(clip=>clip===to?{...clip,audioCrossfadeIn}:clip)};
}
