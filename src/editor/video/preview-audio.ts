import {invoke} from '@tauri-apps/api/core';
import {audioGainAt,audioPanAt,audioPositionAt,audioVoiceMixAt} from './audio-plan';
import {isNativeMediaDesktop,type NativeAudioSource} from './native-media';
import {AUDIO_PREVIEW_RATE,AUDIO_PREVIEW_WINDOW} from './audio-segment-cursor';
import {TrackDynamics,type AudioBus} from './audio-dynamics';
import {PreviewGameplayAccents,PreviewTimeStretch} from './time-stretch';

export const AUDIO_RATE=AUDIO_PREVIEW_RATE;
export const AUDIO_WINDOW=AUDIO_PREVIEW_WINDOW;
export const AUDIO_METER_STEP=2400;
export type AudioWindow={samples:Int16Array;levels:Record<string,number>[];buffer?:AudioBuffer};
type VoiceWindowState={sample:number;low:[number,number];band:[number,number];envelope:[number,number]};
type BusState={processor:TrackDynamics;end:number;processed:number};
type BusRoute={bus:AudioBus;parent?:string;trackId?:string};

function readPacket(data:ArrayBuffer):AudioWindow {
  const header=new DataView(data),size=header.getUint32(0,true);
  const offset=(4+size+3)&~3;
  if(size>data.byteLength-4||data.byteLength-offset!==AUDIO_WINDOW*4)throw Error('Invalid preview audio packet.');
  const levels=JSON.parse(new TextDecoder().decode(new Uint8Array(data,4,size))) as AudioWindow['levels'];
  return {samples:new Int16Array(data,offset),levels};
}

export function audioBufferFor(context:AudioContext,window:AudioWindow):AudioBuffer {
  if(window.buffer)return window.buffer;
  const buffer=context.createBuffer(2,window.samples.length/2,AUDIO_RATE);
  const left=buffer.getChannelData(0),right=buffer.getChannelData(1);
  for(let frame=0;frame<left.length;frame++){
    left[frame]=window.samples[frame*2]/32768;
    right[frame]=window.samples[frame*2+1]/32768;
  }
  window.buffer=buffer;
  return buffer;
}

/** Only a few seconds of the timeline are retained. Native readers stay open
 * across sequential windows, and a new seek repositions to that source time. */
export class PreviewAudioWindows {
  private readonly native:boolean;
  private readonly windows=new Map<number,Promise<AudioWindow>>();
  private readonly decoded=new Map<string,Promise<AudioBuffer>>();
  private session?:Promise<number>;
  private queue:Promise<unknown>=Promise.resolve();
  private closed=false;
  private readonly voiceStates=new Map<string,VoiceWindowState>();
  private readonly stretchers=new Map<string,PreviewTimeStretch|PreviewGameplayAccents>();
  private readonly buses=new Map<string,BusRoute>();
  private readonly busStates=new Map<string,BusState>();
  private nextSample?:number;

  constructor(private readonly plan:readonly NativeAudioSource[],private readonly urls:Record<string,string>){
    this.native=isNativeMediaDesktop()&&plan.every(source=>!source.path.startsWith('browser:'));
    if(!this.native)for(const source of plan){
      const route=source.buses??[];
      for(let i=route.length-1;i>=0;i--){
        const bus=route[i];
        if(!this.buses.has(bus.id))this.buses.set(bus.id,{bus,parent:route[i+1]?.id,trackId:source.trackId});
      }
    }
  }

  get(first:number):Promise<AudioWindow>{
    if(this.closed)return Promise.reject(new DOMException('Audio preview closed','AbortError'));
    const cached=this.windows.get(first);
    if(cached){this.windows.delete(first);this.windows.set(first,cached);return cached;}
    const pending=this.queue.catch(()=>{}).then(()=>{
      if(this.closed)throw new DOMException('Audio preview closed','AbortError');
      return this.native?this.readNative(first):this.readWeb(first);
    });
    this.queue=pending;
    this.windows.set(first,pending);
    void pending.catch(()=>{if(this.windows.get(first)===pending)this.windows.delete(first);});
    while(this.windows.size>7)this.windows.delete(this.windows.keys().next().value!);
    return pending;
  }

  close(){
    this.closed=true;
    this.windows.clear();
    this.decoded.clear();
    this.voiceStates.clear();
    this.stretchers.clear();
    this.busStates.clear();
    void this.session?.then(id=>invoke('media_close_preview_audio',{id})).catch(()=>{});
  }

  private async readNative(first:number){
    this.session??=invoke<number>('media_open_preview_audio',{audio:this.plan}).catch(error=>{
      this.session=undefined;
      throw error;
    });
    const id=await this.session;
    if(this.closed)throw new DOMException('Audio preview closed','AbortError');
    return readPacket(await invoke<ArrayBuffer>('media_read_preview_audio',{id,first,count:AUDIO_WINDOW}));
  }

  private decode(url:string):Promise<AudioBuffer>{
    const existing=this.decoded.get(url);
    if(existing)return existing;
    const buffer=fetch(url).then(response=>{
      if(!response.ok)throw Error('Audio source is unavailable.');
      return response.arrayBuffer();
    }).then(bytes=>new OfflineAudioContext(1,1,AUDIO_RATE).decodeAudioData(bytes));
    this.decoded.set(url,buffer);
    void buffer.catch(()=>this.decoded.delete(url));
    while(this.decoded.size>4)this.decoded.delete(this.decoded.keys().next().value!);
    return buffer;
  }

  private async readWeb(first:number):Promise<AudioWindow>{
    if(this.nextSample!==first){this.busStates.clear();this.stretchers.clear();}
    const mixed=new Float32Array(AUDIO_WINDOW*2);
    const levels=Array.from({length:AUDIO_WINDOW/AUDIO_METER_STEP},()=>Object.create(null) as Record<string,number>);
    const trackSamples=new Map<string,Float32Array>();
    const busSamples=new Map<string,Float32Array>();
    function samplesFor(map:Map<string,Float32Array>,id:string){
      let buffer=map.get(id);
      if(!buffer){buffer=new Float32Array(AUDIO_WINDOW*2);map.set(id,buffer);}
      return buffer;
    }
    for(const [id,state] of this.busStates)if(first<state.end+AUDIO_RATE/4)samplesFor(busSamples,id);
    const start=first/AUDIO_RATE,end=(first+AUDIO_WINDOW)/AUDIO_RATE;
    const audible=this.plan.filter(source=>source.start<end&&source.start+source.duration>start);
    const active=new Set(audible.map(source=>source.id??`${source.assetId}:${source.start}`));
    for(const id of this.stretchers.keys())if(!active.has(id))this.stretchers.delete(id);
    for(const source of audible){
      const url=this.urls[source.assetId??''];
      if(!url){
        if(source.required)throw Error(`Required audio asset ${source.assetId??source.id??'(unknown)'} is unavailable.`);
        continue;
      }
      let buffer:AudioBuffer;
      try{buffer=await this.decode(url);}catch(error){if(source.required)throw error;else continue;}
      const begin=Math.max(0,Math.ceil(source.start*AUDIO_RATE)-first);
      const limit=Math.min(AUDIO_WINDOW,Math.ceil((source.start+source.duration)*AUDIO_RATE)-first);
      const busId=source.buses?.[0]?.id;
      const destination=busId?samplesFor(busSamples,busId):mixed;
      const meter=source.trackId&&!busId?samplesFor(trackSamples,source.trackId):undefined;
      for(const bus of source.buses??[]){
        const state=this.busStates.get(bus.id)??{processor:new TrackDynamics(bus.dynamics,AUDIO_RATE),end:0,processed:first};
        state.end=Math.max(state.end,first+limit);this.busStates.set(bus.id,state);
      }
      const channel=[buffer.getChannelData(0),buffer.getChannelData(Math.min(1,buffer.numberOfChannels-1))];
      const stateKey=source.id??`${source.assetId}:${source.start}`;
      let stretch=this.stretchers.get(stateKey);
      if(source.maintainPitch&&!stretch){
        stretch=source.gameplayAccents?new PreviewGameplayAccents():new PreviewTimeStretch();
        this.stretchers.set(stateKey,stretch);
      }
      const zero=Math.ceil(source.start*AUDIO_RATE);
      const sourceFirst=Math.ceil(source.sourceIn*AUDIO_RATE);
      const sourceLast=Math.ceil(audioPositionAt(source,source.start+source.duration).sourceTime*AUDIO_RATE);
      const position=(frame:number)=>audioPositionAt(source,(zero+frame)/AUDIO_RATE).sourceTime*AUDIO_RATE;
      const previous=this.voiceStates.get(stateKey);
      const state:VoiceWindowState=previous?.sample===first+begin?previous:
        {sample:first+begin,low:[0,0],band:[0,0],envelope:[0,0]};
      const {low,band,envelope}=state;
      for(let i=begin;i<limit;i++){
        // Decode/mix on the WebView without monopolizing the animation frame.
        // The same sample-accurate timeline and voice-filter state is preserved.
        if(i>begin&&(i-begin)%12000===0){
          await new Promise<void>(resolve=>setTimeout(()=>resolve(),0));
          if(this.closed)throw new DOMException('Audio preview closed','AbortError');
        }
        const time=(first+i)/AUDIO_RATE;
        const cursor=stretch?0:audioPositionAt(source,time).sourceTime*buffer.sampleRate,index=Math.floor(cursor),blend=cursor-index;
        const frame=stretch?stretch.sample(first+i-zero,sourceFirst,sourceLast,position,channel)
          :channel.map(data=>(data[index]??0)*(1-blend)+(data[index+1]??0)*blend);
        if(source.channelMode==='left')frame[1]=frame[0];
        if(source.channelMode==='right')frame[0]=frame[1];
        if(source.channelMode==='mono')frame[0]=frame[1]=(frame[0]+frame[1])*.5;
        if(source.voice){
          const mix=audioVoiceMixAt(source,time);
          for(let ch=0;ch<2;ch++){
            const dry=frame[ch];
            let wet=dry;
            switch(source.voice.mode){
              case 'radio':
                low[ch]+=(dry-low[ch])*.0435315;
                band[ch]+=(dry-low[ch]-band[ch])*.329148;
                wet=Math.tanh(band[ch]*2.5)*.82;break;
              case 'warm':
                low[ch]+=(dry-low[ch])*.209919;
                wet=Math.tanh((dry*.56+low[ch]*.74)*1.32)*.9;break;
              case 'robot':wet=dry*(.17+.83*Math.sin((time-source.start)*Math.PI*84));break;
              case 'cleanup':
                envelope[ch]=Math.max(Math.abs(dry),envelope[ch]*.99953714);
                wet=dry*Math.min(1,envelope[ch]/.037)**2;break;
            }
            frame[ch]=dry+(wet-dry)*mix;
          }
        }
        const pan=audioPanAt(source,time),gain=audioGainAt(source,time);
        if(pan<0){const angle=(pan+1)*Math.PI/2;frame[0]+=frame[1]*Math.cos(angle);frame[1]*=Math.sin(angle);}
        if(pan>0){const angle=pan*Math.PI/2;frame[1]+=frame[0]*Math.sin(angle);frame[0]*=Math.cos(angle);}
        destination[i*2]+=frame[0]*gain;destination[i*2+1]+=frame[1]*gain;
        if(meter){meter[i*2]+=frame[0]*gain;meter[i*2+1]+=frame[1]*gain;}
      }
      state.sample=first+limit;
      this.voiceStates.set(stateKey,state);
    }
    // Parents were registered before children. A child is summed into its
    // parent before the parent compressor looks at the combined signal.
    for(const [id,route] of [...this.buses].reverse()){
      const buffer=busSamples.get(id),state=this.busStates.get(id);
      if(!buffer||!state)continue;
      if(first>state.processed)state.processor.advanceSilence(first-state.processed);
      state.processor.process(buffer);state.processed=first+AUDIO_WINDOW;
      const destination=route.parent?samplesFor(busSamples,route.parent):mixed;
      const meter=route.trackId&&!route.parent?samplesFor(trackSamples,route.trackId):undefined;
      for(let i=0;i<buffer.length;i++){
        destination[i]+=buffer[i];if(meter)meter[i]+=buffer[i];
      }
    }
    for(const [id,buffer] of trackSamples)for(let i=0;i<buffer.length;i++){
      const meter=levels[Math.floor(i/(AUDIO_METER_STEP*2))];
      meter[id]=Math.max(meter[id]??0,Math.abs(buffer[i]));
    }
    this.nextSample=first+AUDIO_WINDOW;
    return {samples:Int16Array.from(mixed,value=>Math.round(Math.max(-1,Math.min(1,value))*32767)),levels};
  }
}
