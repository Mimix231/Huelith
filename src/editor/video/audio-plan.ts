import type { NativeAudioSource, NativeGainLayer } from './native-media';
import { offsetSourceMap, playbackRateAt, sourceTimeAt } from './clip-timing';
import type { VideoAsset, VideoClip, VideoScene, VideoTimeline, VideoTrack, TrackDucking } from './timeline';
import {parameterAt} from './parameter-keys';
import {AUTHORED_TRANSITION_LOOKUP} from './transition-recipes';
import {activeDynamics,type AudioBus} from './audio-dynamics';
import {audioCuts,audioCrossfade,type AudioBlend} from './audio-crossfade';

function envelope(t:number,duration:number,fadeIn:number,fadeOut:number) {
  return Math.max(0,Math.min(1,fadeIn>0?t/fadeIn:1,fadeOut>0?(duration-t)/fadeOut:1));
}

export function audioGainAt(source: NativeAudioSource, time: number): number {
  const local = time - source.start;
  if (local < 0 || local >= source.duration) return 0;
  let gain = source.volume * envelope(local, source.duration, source.fadeIn, source.fadeOut);
  for (const layer of source.gainLayers ?? []) {
    const t = local + layer.offset;
    let reduction = 0;
    const ranges=layer.duck;
    let first=0,last=ranges?.length??0;
    if(ranges&&layer.duckIndexed&&last>2){
      let left=0,right=last;
      while(left<right){
        const middle=(left+right)>>>1;
        if(ranges[middle].start<=t)left=middle+1;
        else right=middle;
      }
      first=Math.max(0,left-1);
      last=Math.min(last,left+1);
    }
    for (let index=first;ranges&&index<last;index++) {
      const range=ranges[index];
      if (t < range.start - range.attack || t > range.end + range.release) continue;
      const ramp = t < range.start ? (t - range.start + range.attack) / range.attack
        : t > range.end ? (range.end + range.release - t) / range.release : 1;
      reduction = Math.max(reduction, ramp * range.amount);
    }
    gain *= (layer.busGain??1)*parameterAt(layer.keys, t, layer.volume) * envelope(t, layer.duration, layer.fadeIn, layer.fadeOut) * (1 - reduction);
    for(const blend of layer.crossfades??[]){
      const p=Math.max(0,Math.min(1,(t-blend.start)/(blend.end-blend.start)));
      const level=blend.enter?p:1-p;
      gain*=blend.linear?level:Math.sin(level*Math.PI/2);
    }
  }
  return gain;
}

export function audioPanAt(source:NativeAudioSource,time:number):number{
  const local=time-source.start;
  let pan=source.pan??0;
  for(const layer of source.gainLayers??[])pan+=parameterAt(layer.panKeys,local+layer.offset,layer.pan??0);
  return Math.min(1,Math.max(-1,pan));
}

export function audioVoiceMixAt(source:NativeAudioSource,time:number):number{
  return source.voice?parameterAt(source.voice.keys,time-source.start+(source.voiceOffset??0),source.voice.mix):0;
}

export function audioPositionAt(source: NativeAudioSource, time: number) {
  const local = Math.max(0, time - source.start);
  const keys = source.sourceMap;
  if (!keys) return { sourceTime: source.sourceIn + local, rate: 1 };
  let a = 0, b = keys.length - 1;
  while (b - a > 1) {
    const mid = (a + b) >>> 1;
    if (keys[mid].time <= local) a = mid;
    else b = mid;
  }
  const rate = (keys[b].source - keys[a].source) / (keys[b].time - keys[a].time);
  return { sourceTime: keys[a].source + (local - keys[a].time) * rate, rate };
}

type Window = { start: number; end: number };
type Parent = { start: number; layer: Omit<NativeGainLayer, 'offset'> };

/** Derive an envelope from measured source peaks. The peak cache belongs to
 * the same source revision as the timeline media, so silence in a narration
 * clip does not duck the music. Re-time the bins through the authored source
 * mapping, then use the same attack/release lanes for preview and export. */
export function trackDuckingRanges(scene:VideoScene,assets:ReadonlyMap<string,VideoAsset>,settings:TrackDucking):NonNullable<NativeGainLayer['duck']> {
  const trigger=scene.tracks.find(track=>track.id===settings.triggerTrackId);
  if(!trigger||trigger.muted||scene.tracks.some(track=>track.audioSolo&&!track.muted)&&!trigger.audioSolo)return [];
  const amount=Math.min(settings.amount,1-settings.minimumGain);
  if(amount<=0)return [];
  const ranges:{start:number;end:number}[]=[];
  for(const clip of scene.clips){
    if(clip.trackId!==trigger.id||clip.audioMuted||clip.adjustment||playbackRateAt(clip,0)<=0)continue;
    const asset=assets.get(clip.assetId??''),peaks=asset?.waveform;
    if(!asset||!peaks?.length||asset.duration<=0)continue;
    const step=Math.max(.025,asset.duration/peaks.length,clip.duration/2048);
    let open:number|undefined;
    for(let local=0;local<clip.duration;local+=step){
      const time=clip.start+local;
      const sample=Math.min(local+step/2,clip.duration);
      const sourceTime=sourceTimeAt(clip,sample);
      const peak=peaks[Math.min(peaks.length-1,Math.floor(sourceTime/asset.duration*peaks.length))]??0;
      const gain=parameterAt(trigger.gainKeys,time,trigger.gain??1)*parameterAt(clip.volumeKeys,sample,clip.volume)
        *envelope(sample,clip.duration,clip.audioFadeIn??clip.fadeIn,clip.audioFadeOut??clip.fadeOut);
      const active=peak*gain>settings.sensitivity;
      if(active)open??=time;
      else if(open!==undefined){ranges.push({start:open,end:time});open=undefined;}
    }
    if(open!==undefined)ranges.push({start:open,end:clip.start+clip.duration});
  }
  const merged:{start:number;end:number}[]=[];
  for(const range of ranges.sort((a,b)=>a.start-b.start)){
    const previous=merged.at(-1);
    if(previous&&range.start<=previous.end+.025)previous.end=Math.max(previous.end,range.end);
    else merged.push(range);
  }
  const stride=Math.max(1,Math.ceil(merged.length/4096));
  return merged.flatMap((range,index)=>index%stride===0?[{...range,end:merged[Math.min(index+stride-1,merged.length-1)].end,
    amount,attack:settings.attack,release:settings.release}]:[]);
}

export function timelineAudioSources(timeline: VideoTimeline,range?:{start:number;end:number}): NativeAudioSource[] {
  const assets = new Map(timeline.assets.map(asset => [asset.id, asset]));
  const sources: NativeAudioSource[] = [];
  function visit(scene: VideoScene, origin: number, window: Window, parents: Parent[], prefix: string, parentPan=0,parentTrackId?:string,
    parentBuses:AudioBus[]=[]) {
    const tracks = new Map(scene.tracks.map(track => [track.id, track]));
    const solo=scene.tracks.some(track=>track.audioSolo&&!track.muted);
    const busLanes=new Map<string,Parent>();
    const busDuration=Math.max(0,...scene.clips.map(clip=>clip.start+clip.duration));
    const automation=(track:VideoTrack)=>{
      if(!track.gainKeys?.length&&!track.panKeys?.length&&!track.ducking)return undefined;
      const existing=busLanes.get(track.id);if(existing)return existing;
      const bus={start:origin,layer:{duration:busDuration,volume:track.gain??1,keys:track.gainKeys,pan:track.pan,
        panKeys:track.panKeys,fadeIn:0,fadeOut:0,duckIndexed:!!track.ducking,
        duck:track.ducking?trackDuckingRanges(scene,assets,track.ducking):undefined}};
      busLanes.set(track.id,bus);return bus;
    };
    const dialogue = scene.clips.filter(clip => {
      const track = tracks.get(clip.trackId);
      const asset = assets.get(clip.assetId ?? '');
      return track?.purpose === 'dialogue' && !track.muted && (!solo||track.audioSolo) && track.gain!==0 && !clip.audioMuted && clip.volume > 0
        && asset && asset.kind !== 'image' && asset.hasAudio !== false;
    });
    const following = new Map<string, VideoClip[]>();
    const crossIn=new Map<string,{start:number;end:number;linear:boolean}>();
    const crossOut=new Map<string,{start:number;end:number;linear:boolean}>();
    if(scene.clips.some(clip=>clip.audioCrossfadeIn))for(const cut of audioCuts(scene,assets)){
      if(cut.to.audioCrossfadeIn?.previous!==cut.from.id)continue;
      const span=audioCrossfade(cut,cut.to.audioCrossfadeIn.duration);
      if(span){const blend={start:span.start,end:span.end,linear:cut.linear};crossIn.set(cut.to.id,blend);crossOut.set(cut.from.id,blend);}
    }
    for (const clip of scene.clips) if (clip.transitionIn&&!clip.transitionIn.placement) {
      const list = following.get(clip.trackId) ?? [];
      list.push(clip);
      following.set(clip.trackId, list);
    }
    for (const clip of scene.clips) {
      const track = tracks.get(clip.trackId);
      if (!track || track.muted || solo&&!track.audioSolo || track.gain===0&&!track.gainKeys?.some(key=>key.value>0) || track.kind === 'title' || clip.audioMuted || clip.adjustment
        || clip.volume <= 0 && !clip.volumeKeys?.some(key => key.value > 0) || playbackRateAt(clip, 0) <= 0) continue;
      const incoming = following.get(clip.trackId)?.find(next => next.start > clip.start && next.start < clip.start + clip.duration);
      const baseDuration = incoming ? Math.min(clip.duration, incoming.start + incoming.transitionIn!.duration - clip.start) : clip.duration;
      const enter=crossIn.get(clip.id),exit=crossOut.get(clip.id);
      const before=enter?Math.max(0,clip.start-enter.start):0;
      const after=exit?Math.max(0,exit.end-(clip.start+baseDuration)):0;
      const duration=baseDuration+before+after;
      const start=origin+clip.start-before;
      const visible = { start: Math.max(start, window.start), end: Math.min(start + duration, window.end) };
      if (visible.end <= visible.start) continue;
      const fadeOut = Math.max(0, (clip.audioFadeOut??clip.fadeOut) - (clip.duration - baseDuration));
      const legacyIn=clip.transitionIn?.placement!=='cut'&&!AUTHORED_TRANSITION_LOOKUP.has(clip.transitionIn?.preset??'')?clip.transitionIn?.duration??0:0;
      const legacyOut=AUTHORED_TRANSITION_LOOKUP.has(clip.transitionOut?.preset??'')?0:clip.transitionOut?.duration??0;
      const bus=automation(track);
      const shifted=<T extends {time:number}>(keys:T[]|undefined)=>before?keys?.map(key=>({...key,time:key.time+before})):keys;
      const crossfades:AudioBlend[]=[];
      if(enter)crossfades.push({...enter,start:0,end:enter.end-enter.start,enter:true});
      if(exit)crossfades.push({...exit,start:Math.max(0,origin+exit.start-start),end:duration,enter:false});
      const layer: Omit<NativeGainLayer, 'offset'> = {
        duration, volume: clip.volume, keys: shifted(clip.volumeKeys),busGain:bus?undefined:track.gain,pan:clip.pan,panKeys:shifted(clip.panKeys),
        fadeIn: Math.min(duration, Math.max(clip.audioFadeIn??(enter?0:clip.fadeIn),enter?0:legacyIn)),
        fadeOut: Math.min(duration, Math.max(exit&&clip.audioFadeOut===undefined?0:fadeOut,incoming?.transitionIn?.duration??0,exit?0:legacyOut)),
        crossfades:crossfades.length?crossfades:undefined,
        duck: clip.ducking && track.purpose !== 'dialogue' ? dialogue.filter(item => item.start < clip.start + duration + clip.ducking!.attack
          && item.start + item.duration + clip.ducking!.release > clip.start).map(item => ({
          start: item.start - clip.start + before, end: item.start + item.duration - clip.start + before, ...clip.ducking!,
        })) : undefined,
      };
      const id = prefix + clip.id;
      const layers = bus?[...parents,bus,{start,layer}]:[...parents,{start,layer}];
      const buses=activeDynamics(track.dynamics)?[{id:JSON.stringify([prefix,track.id]),dynamics:track.dynamics},...parentBuses]:parentBuses;
      const pan=Math.max(-1,Math.min(1,parentPan+(bus?0:track.pan??0)));
      if (clip.compound) {
        visit(clip.compound, start - clip.sourceIn, visible, layers, id + '/',pan,parentTrackId??track.id,buses);
        continue;
      }
      const asset = assets.get(clip.assetId ?? '');
      if (!asset || asset.kind === 'image' || asset.hasAudio === false) continue;
      const offset = visible.start - start;
      sources.push({
        id, assetId: asset.id, trackId:parentTrackId??track.id,path: asset.path, start: visible.start,
        sourceIn: sourceTimeAt(clip, offset-before), sourceMap: offsetSourceMap(clip, offset-before),
        maintainPitch: clip.maintainPitch && clip.sourceMap?.some((key,index,keys)=>index>0&&
          Math.abs((key.source-keys[index-1].source)/(key.time-keys[index-1].time)-1)>1e-5),
        ...(clip.gameplayAccents&&clip.maintainPitch?{gameplayAccents:true}:{}),
        duration: visible.end - visible.start, required: asset.kind === 'audio' || track.kind === 'audio',
        volume:1,fadeIn:0,fadeOut:0,pan,channelMode:clip.channelMode,
        voice:before&&clip.voice?{...clip.voice,keys:shifted(clip.voice.keys)}:clip.voice,voiceOffset:clip.voice?offset:undefined,
        ...(buses.length?{buses}:{}),
        gainLayers: layers.map(parent => ({ ...parent.layer, offset: visible.start - parent.start })),
      });
    }
  }
  visit(timeline, 0, range??{ start: 0, end: Infinity }, [], '');
  return range?sources.map(source=>({...source,start:source.start-range.start})):sources;
}
