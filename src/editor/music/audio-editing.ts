/** Non-destructive Audio Studio clip edits, in seconds for source boundaries
 * and beats for timeline placement. The underlying decoded file is reused.
 */
import { audioClipLengthBeats, type MusicAudioAsset, type MusicAudioClip } from './project';
const MIN_CLIP_SECONDS=.01;
const clamp=(v:number,min:number,max:number)=>Math.min(max,Math.max(min,v));
export function newAudioClip(asset:MusicAudioAsset,startBeat=0):MusicAudioClip{
  if(!Number.isFinite(startBeat)||startBeat<0)throw Error('Invalid audio clip start.');
  return {id:crypto.randomUUID(),assetId:asset.id,startBeat,sourceInSec:0,
    sourceOutSec:asset.durationSeconds,gain:1,fadeInSec:0,fadeOutSec:0};
}
export function moveAudioClip(clip:MusicAudioClip,startBeat:number):MusicAudioClip{
  if(!Number.isFinite(startBeat))throw Error('Invalid audio clip position.');
  return {...clip,startBeat:Math.max(0,Math.round(startBeat*16)/16)};
}
export function trimAudioClip(clip:MusicAudioClip,asset:MusicAudioAsset,boundary:'in'|'out',seconds:number):MusicAudioClip {
  if(!Number.isFinite(seconds))throw Error('Invalid audio trim time.');
  const sourceInSec=boundary==='in'?clamp(seconds,0,clip.sourceOutSec-MIN_CLIP_SECONDS):clip.sourceInSec;
  const sourceOutSec=boundary==='out'?clamp(seconds,sourceInSec+MIN_CLIP_SECONDS,asset.durationSeconds):clip.sourceOutSec;
  const length=sourceOutSec-sourceInSec;
  const fadeInSec=clamp(clip.fadeInSec,0,length);
  const fadeOutSec=clamp(clip.fadeOutSec,0,length-fadeInSec);
  return {...clip,sourceInSec,sourceOutSec,fadeInSec,fadeOutSec,
    fadeInOriginSec:sourceInSec,fadeOutOriginSec:sourceOutSec};
}
export function fadeAudioClip(clip:MusicAudioClip,inSeconds:number,outSeconds:number):MusicAudioClip{
  if(!Number.isFinite(inSeconds)||!Number.isFinite(outSeconds))throw Error('Invalid fade duration.');
  const length=clip.sourceOutSec-clip.sourceInSec;
  const fadeInSec=clamp(inSeconds,0,length);
  return {...clip,fadeInSec,fadeOutSec:clamp(outSeconds,0,length-fadeInSec),
    fadeInOriginSec:clip.sourceInSec,fadeOutOriginSec:clip.sourceOutSec};
}
export function splitAudioClip(clip:MusicAudioClip,bpm:number,atBeat:number):[MusicAudioClip,MusicAudioClip]{
  const endBeat=clip.startBeat+audioClipLengthBeats(clip,bpm);
  const minBeat=.01*bpm/60;
  if(!Number.isFinite(atBeat)||atBeat<=clip.startBeat+minBeat||atBeat>=endBeat-minBeat)
    throw Error('Place the playhead inside the selected audio clip to split it.');
  const splitSec=clip.sourceInSec+(atBeat-clip.startBeat)*60/bpm;
  // Keep the source intact. A split inherits a fade only on the side to which
  // that fade belonged, preventing a new artificial fade at every cut.
  const fadeInOriginSec=clip.fadeInOriginSec??clip.sourceInSec;
  const fadeOutOriginSec=clip.fadeOutOriginSec??clip.sourceOutSec;
  const first={...clip,sourceOutSec:splitSec,fadeInOriginSec,fadeOutOriginSec};
  const second={...clip,id:crypto.randomUUID(),startBeat:atBeat,sourceInSec:splitSec,
    fadeInOriginSec,fadeOutOriginSec};
  return [first,second];
}
export function waveformPath(peaks:readonly number[],width=200,height=46):string{
  if(!peaks.length)return '';
  const baseline=height/2;
  return peaks.map((peak,index)=>{
    const x=(index+.5)*width/peaks.length;
    const extent=Math.max(1,Math.min(1,Math.max(0,peak))*baseline*.92);
    return `M${x.toFixed(1)} ${(baseline-extent).toFixed(1)}V${(baseline+extent).toFixed(1)}`;
  }).join(' ');
}

/** Display the portion of the source waveform selected by a non-destructive trim. */
export function clipWaveformPeaks(peaks:readonly number[],durationSeconds:number,clip:MusicAudioClip):number[]{
  if(!peaks.length||!Number.isFinite(durationSeconds)||durationSeconds<=0)return [];
  const begin=Math.max(0,Math.min(peaks.length-1,Math.floor(clip.sourceInSec/durationSeconds*peaks.length)));
  const end=Math.min(peaks.length,Math.max(begin+1,Math.ceil(clip.sourceOutSec/durationSeconds*peaks.length)));
  return peaks.slice(begin,end);
}
