import {invoke} from '@tauri-apps/api/core';
import {listen} from '@tauri-apps/api/event';
import type {VideoTimeline} from './timeline';
import {durationOf} from './timeline';
import {timelineAudioSources} from './audio-plan';
import {resolvedAssetPath} from './library';
import type {CaptionCue} from './captions';
export type TranscriptionScope={range?:{start:number;end:number};clipId?:string;trackId?:string;dialogue?:boolean;preferGpu?:boolean};
export async function transcribeVideoTimeline(timeline:VideoTimeline,language:string,signal:AbortSignal,onProgress:(value:string)=>void,
  scope:TranscriptionScope={}):Promise<CaptionCue[]>{
  const jobId=crypto.randomUUID();
  const selected=scope.clipId?timeline.clips.find(clip=>clip.id===scope.clipId):undefined;
  if(scope.clipId&&!selected)throw Error('Select an existing clip to transcribe.');
  const range=scope.range??(selected?{start:selected.start,end:selected.start+selected.duration}:undefined);
  const audioTracks=new Set(timeline.tracks.filter(track=>scope.trackId?track.id===scope.trackId:!scope.dialogue||track.purpose==='dialogue').map(track=>track.id));
  const clips=timeline.clips.filter(clip=>audioTracks.has(clip.trackId)&&(!selected||clip.id===selected.id||selected.linkId&&clip.linkId===selected.linkId));
  const plan=timelineAudioSources({...timeline,clips},range);
  if(!plan.length)throw Error('This selection has no audible clips to transcribe.');
  // A single track may end long before the project. Avoid mixing trailing
  // silence into a scoped job and keep cues on their original timeline clock.
  const limited=!range&&(scope.trackId!==undefined||scope.dialogue);
  const first=limited?Math.min(...plan.map(source=>source.start)):0;
  const duration=range?range.end-range.start:limited
    ?Math.max(...plan.map(source=>source.start+source.duration))-first:durationOf(timeline);
  const used=new Set(plan.map(source=>source.assetId));
  const paths=new Map(await Promise.all(timeline.assets.filter(asset=>used.has(asset.id)).map(async asset=>[asset.id,await resolvedAssetPath(asset)] as const)));
  const audio=plan.map(source=>({...source,start:source.start-first,path:(source.assetId&&paths.get(source.assetId))||source.path}));
  signal.throwIfAborted();
  const unlisten=await listen<{jobId:string;stage:string}>('video-caption-progress',event=>{if(event.payload.jobId===jobId)onProgress(event.payload.stage);});
  const cancel=()=>{void invoke('video_cancel_transcription',{jobId}).catch(()=>{});};signal.addEventListener('abort',cancel,{once:true});
  try{
    signal.throwIfAborted();
    const cues=await invoke<CaptionCue[]>('video_transcribe',{jobId,audio,duration,language,preferGpu:scope.preferGpu});
    signal.throwIfAborted();
    const start=range?.start??first;
    return cues.map(cue=>({...cue,start:cue.start+start,end:cue.end+start}));
  }
  finally{signal.removeEventListener('abort',cancel);unlisten();}
}
