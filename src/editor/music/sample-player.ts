/** Sample-accurate AudioBufferSource playback on the same mixer inputs as MIDI.
 * A split clip creates TWO editable references to ONE decoded source buffer.
 * No waveform or audio file decoding runs on every play/seek.
 */
import { audioClipLengthBeats, type MusicAudioClip, type MusicProject, type MusicTrack } from './project';
import { getMusicAudioBuffer } from './audio-assets';

export function clipAtBeat(clip:MusicAudioClip,bpm:number,beat:number):number{
  return clip.sourceInSec + (beat-clip.startBeat)*60/bpm;
}
export function audioClipEnvelope(clip:MusicAudioClip,elapsedSec:number):number{
  const duration=clip.sourceOutSec-clip.sourceInSec;
  if(elapsedSec<0 || elapsedSec>=duration)return 0;
  const sourceTime=clip.sourceInSec+elapsedSec;
  const fadeInOrigin=clip.fadeInOriginSec??clip.sourceInSec;
  const fadeOutOrigin=clip.fadeOutOriginSec??clip.sourceOutSec;
  const inGain=clip.fadeInSec>0?Math.max(0,Math.min(1,(sourceTime-fadeInOrigin)/clip.fadeInSec)):1;
  const outGain=clip.fadeOutSec>0?Math.max(0,Math.min(1,(fadeOutOrigin-sourceTime)/clip.fadeOutSec)):1;
  return clip.gain*Math.min(inGain,outGain);
}
export interface ScheduledSample { trackId:string;clipId:string;source:AudioBufferSourceNode;gain:GainNode; }
export class MusicSamplePlayer {
  private playing=new Set<ScheduledSample>();
  readonly context:BaseAudioContext;
  constructor(context:BaseAudioContext,private readonly inputForTrack:(trackId:string)=>AudioNode|null){this.context=context;}
  private playClip(track:MusicTrack,clip:MusicAudioClip,project:MusicProject,startBeat:number,endBeat:number,when:number):boolean{
    const buffer=getMusicAudioBuffer(clip.assetId);if(!buffer)return false;
    const from=Math.max(0,Math.max(clip.sourceInSec,clipAtBeat(clip,project.bpm,startBeat)));
    const end=Math.min(clip.sourceOutSec,clipAtBeat(clip,project.bpm,endBeat),buffer.duration);
    if(end-from<=.00001)return false;
    const destination=this.inputForTrack(track.id);if(!destination)return false;
    const source=this.context.createBufferSource();source.buffer=buffer;
    const gain=this.context.createGain();source.connect(gain);gain.connect(destination);
    const elapsed=from-clip.sourceInSec;
    const whenStart=Math.max(this.context.currentTime,when);
    const g=gain.gain;g.setValueAtTime(audioClipEnvelope(clip,elapsed),whenStart);
    const fadeInEnd=(clip.fadeInOriginSec??clip.sourceInSec)+clip.fadeInSec;
    if(clip.fadeInSec>0 && fadeInEnd>from && fadeInEnd<end){
      g.linearRampToValueAtTime(audioClipEnvelope(clip,fadeInEnd-clip.sourceInSec),whenStart+fadeInEnd-from);
    }
    const fadeOutStart=(clip.fadeOutOriginSec??clip.sourceOutSec)-clip.fadeOutSec;
    if(clip.fadeOutSec>0 && fadeOutStart>from && fadeOutStart<end){
      g.setValueAtTime(audioClipEnvelope(clip,fadeOutStart-clip.sourceInSec),whenStart+fadeOutStart-from);
    }
    if(clip.fadeOutSec>0 && end>fadeOutStart){
      g.linearRampToValueAtTime(audioClipEnvelope(clip,end-clip.sourceInSec-.000001),whenStart+end-from);
    }
    const entry:ScheduledSample={trackId:track.id,clipId:clip.id,source,gain};
    source.onended=()=>{this.playing.delete(entry);try{source.disconnect();gain.disconnect();}catch{/*disposed*/}};
    this.playing.add(entry);
    source.start(whenStart,from,end-from);source.stop(whenStart+end-from);
    return true;
  }
  /** Called by MusicTransport for each scheduling lookahead window, including
   * seek/loop restarts. Only clips beginning in this window (or sustained clips
   * resumed at a restart) are scheduled. */
  scheduleRange(project:MusicProject,fromBeat:number,toBeat:number,when:number,restart:boolean):number{
    if(toBeat<=fromBeat)return 0;
    const anySolo=project.tracks.some(track=>track.solo);
    let count=0;
    for(const track of project.tracks){
      if(track.mute || (anySolo&&!track.solo))continue;
      for(const clip of track.audioClips??[]){
        const clipEnd=clip.startBeat+audioClipLengthBeats(clip,project.bpm);
        if(clip.startBeat>=toBeat-.000001||clipEnd<=fromBeat)continue;
        const continued=restart&&clip.startBeat<fromBeat;
        if(!continued&&clip.startBeat<fromBeat-.000001)continue;
        const targetBeat=continued?fromBeat:Math.max(clip.startBeat,fromBeat);
        const untilBeat=project.loop.enabled?Math.min(clipEnd,project.loop.end):clipEnd;
        if(targetBeat>=untilBeat)continue;
        const at=when+(targetBeat-fromBeat)*60/project.bpm;
        if(this.playClip(track,clip,project,targetBeat,untilBeat,at))count++;
      }
    }
    return count;
  }
  scheduleOffline(project:MusicProject):number {
    let count=0;
    const solo=project.tracks.some(track=>track.solo);
    for(const track of project.tracks){
      if(track.mute || (solo&&!track.solo))continue;
      for(const clip of track.audioClips??[]){
        const start=clip.startBeat;
        if(this.playClip(track,clip,project,start,start+audioClipLengthBeats(clip,project.bpm),start*60/project.bpm+.005))count++;
      }
    }
    return count;
  }
  stopAll():void{
    for(const entry of this.playing){try{entry.source.onended=null;entry.source.stop();entry.source.disconnect();entry.gain.disconnect();}catch{/*finished*/}}
    this.playing.clear();
  }
  dispose():void{this.stopAll();}
}
