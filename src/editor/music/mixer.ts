/** Huelith's shared Web Audio mixer for realtime SoundFont playback and offline WAV.
 * All audible controls feed the SAME graph; master/aux settings persist with the
 * project. Parameter edits update AudioParams without interrupting active voices.
 */
import type { MusicAutomationPoint, MusicAuxSettings, MusicEffectParameters,
  MusicMasterSettings, MusicProject, MusicTrack, MusicTrackEffect } from './project';

export const clampMix = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));
export const dbToGain = (db: number) => Math.pow(10, db / 20);
const automationCache = new WeakMap<readonly MusicAutomationPoint[],readonly MusicAutomationPoint[]>();
function orderedPoints(points: readonly MusicAutomationPoint[]): readonly MusicAutomationPoint[] {
  const cached = automationCache.get(points); if (cached) return cached;
  const sorted = points.every((point,i)=>i===0 || point.beat>=points[i-1].beat) ? points : [...points].sort((a,b)=>a.beat-b.beat);
  automationCache.set(points,sorted);return sorted;
}
export function automationValue(points: readonly MusicAutomationPoint[] | undefined, beat: number, initial: number): number {
  if (!points?.length) return initial;
  const sorted = orderedPoints(points);
  if (beat <= sorted[0].beat) return sorted[0].value;
  for (let i = 1; i < sorted.length; i++) {
    if (beat <= sorted[i].beat) {
      const before = sorted[i - 1], after = sorted[i];
      const progress = (beat - before.beat) / Math.max(1e-9, after.beat - before.beat);
      return before.value + (after.value - before.value) * progress;
    }
  }
  return sorted[sorted.length - 1].value;
}
export function channelValues(track: MusicTrack, beat: number) {
  return {
    volume: clampMix(automationValue(track.automation?.volume, beat, track.volume), 0, 2),
    pan: clampMix(automationValue(track.automation?.pan, beat, track.pan), -1, 1),
    sendA: clampMix(automationValue(track.automation?.sendA, beat, track.sendA), -36, 6),
    sendB: clampMix(automationValue(track.automation?.sendB, beat, track.sendB), -36, 6),
  };
}
function sendGain(db: number) { return db <= -36 ? 0 : clampMix(dbToGain(db), 0, 2); }
function effectSignature(track: MusicTrack) {
  // Do NOT include params: changing EQ frequency must not disconnect SF2 voices.
  return JSON.stringify({ effects: track.effects.map(effect=>[effect.id,effect.type,effect.enabled]), output: track.output });
}
function paramSmooth(param: AudioParam, value: number, at: number) {
  // Offline contexts begin at t=0 and should not spend their first notes
  // cross-fading from default AudioNode values to the saved mix settings.
  if (at <= 0) param.setValueAtTime(value,0);
  else param.setTargetAtTime(value,at,0.014);
}
function effectNumber(effect: MusicTrackEffect, key: keyof MusicEffectParameters, defaultValue: number): number {
  const value = effect.params?.[key];return typeof value==='number' && Number.isFinite(value) ? value : defaultValue;
}
const IR_CACHE = new WeakMap<BaseAudioContext,Map<number,AudioBuffer>>();
function createReverbImpulse(context: BaseAudioContext, seconds: number): AudioBuffer {
  // Snap IR lengths to quarters of a second to bound audio allocations on drags.
  const decay = Math.max(0.25, Math.min(4,Math.round(seconds*4)/4));
  let map = IR_CACHE.get(context);if(!map){map=new Map();IR_CACHE.set(context,map);}
  const existing=map.get(decay);if(existing)return existing;
  const length=Math.max(1,Math.floor(context.sampleRate*decay));
  const impulse=context.createBuffer(2,length,context.sampleRate);
  for(let ch=0;ch<2;ch++){
    const data=impulse.getChannelData(ch);
    let seed=ch===0?0x14585:0x22a71;
    for(let i=0;i<length;i++){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      data[i]=(seed/2147483648-1)*Math.pow(1-i/length,2.7)*0.36;
    }
  }
  map.set(decay,impulse);return impulse;
}
interface InsertNodes { entry: AudioNode; exit: AudioNode; nodes: AudioNode[]; apply(effect:MusicTrackEffect,at:number):void; cleanup():void }
function createInsert(ctx:BaseAudioContext,effect:MusicTrackEffect):InsertNodes {
  const nodes:AudioNode[]=[];let stopped=false;
  const add=<T extends AudioNode>(node:T):T=>{nodes.push(node);return node;};
  const input=add(ctx.createGain()),output=add(ctx.createGain());
  let apply:(effect:MusicTrackEffect,at:number)=>void=()=>{};
  let stop:()=>void=()=>{};
  switch(effect.type){
    case 'eq': {
      const low=add(ctx.createBiquadFilter()),mid=add(ctx.createBiquadFilter()),high=add(ctx.createBiquadFilter());
      low.type='lowshelf';low.frequency.value=180;
      mid.type='peaking';high.type='highshelf';high.frequency.value=6200;
      input.connect(low);low.connect(mid);mid.connect(high);high.connect(output);
      apply=(fx,at)=>{
        paramSmooth(low.gain,effectNumber(fx,'lowDb',0),at);
        paramSmooth(mid.gain,effectNumber(fx,'midDb',2),at);
        paramSmooth(high.gain,effectNumber(fx,'highDb',0),at);
        paramSmooth(mid.frequency,effectNumber(fx,'midHz',1600),at);
        paramSmooth(mid.Q,effectNumber(fx,'midQ',0.7),at);
      };break;
    }
    case 'compressor':case 'limiter': {
      const compressor=add(ctx.createDynamicsCompressor());
      compressor.knee.value=effect.type==='limiter'?0:12;
      compressor.ratio.value=effect.type==='limiter'?20:3;
      compressor.attack.value=effect.type==='limiter'?.003:.01;
      compressor.release.value=effect.type==='limiter'?.09:.22;
      input.connect(compressor);compressor.connect(output);
      apply=(fx,at)=>{
        const limiter=fx.type==='limiter';
        paramSmooth(compressor.threshold,effectNumber(fx,'thresholdDb',limiter?-3:-20),at);
        if(!limiter){
          paramSmooth(compressor.ratio,effectNumber(fx,'ratio',3),at);
          paramSmooth(compressor.attack,effectNumber(fx,'attackMs',10)/1000,at);
        }
        paramSmooth(compressor.release,effectNumber(fx,'releaseMs',limiter?90:220)/1000,at);
      };break;
    }
    case 'reverb': {
      const dry=add(ctx.createGain()),wet=add(ctx.createGain()),verb=add(ctx.createConvolver());
      verb.normalize=false;
      input.connect(dry);dry.connect(output);input.connect(verb);verb.connect(wet);wet.connect(output);
      let currentDecay=0;
      apply=(fx,at)=>{
        const mix=effectNumber(fx,'mix',.18),decay=effectNumber(fx,'decaySec',.9);
        paramSmooth(dry.gain,1-mix,at);paramSmooth(wet.gain,mix,at);
        const snapped=Math.round(decay*4)/4;
        if(snapped!==currentDecay){verb.buffer=createReverbImpulse(ctx,decay);currentDecay=snapped;}
      };break;
    }
    case 'delay': {
      const dry=add(ctx.createGain()),wet=add(ctx.createGain());
      const delay=add(ctx.createDelay(2)),feedback=add(ctx.createGain());
      input.connect(dry);dry.connect(output);input.connect(delay);
      delay.connect(feedback);feedback.connect(delay);delay.connect(wet);wet.connect(output);
      apply=(fx,at)=>{
        const mix=effectNumber(fx,'mix',.24);
        paramSmooth(dry.gain,1-mix,at);paramSmooth(wet.gain,mix,at);
        paramSmooth(delay.delayTime,effectNumber(fx,'timeMs',290)/1000,at);
        paramSmooth(feedback.gain,effectNumber(fx,'feedback',.21),at);
      };break;
    }
    case 'chorus': {
      const dry=add(ctx.createGain()),wet=add(ctx.createGain());
      const delay=add(ctx.createDelay(.1)),lfo=add(ctx.createOscillator()),depth=add(ctx.createGain());
      lfo.frequency.value=.72;depth.gain.value=.005;delay.delayTime.value=.023;
      lfo.connect(depth);depth.connect(delay.delayTime);lfo.start(0);
      input.connect(dry);dry.connect(output);input.connect(delay);delay.connect(wet);wet.connect(output);
      stop=()=>{if(stopped)return;stopped=true;try{lfo.stop();}catch{/*already stopped*/}};
      apply=(fx,at)=>{
        const mix=effectNumber(fx,'mix',.25);
        paramSmooth(dry.gain,1-mix,at);paramSmooth(wet.gain,mix,at);
        paramSmooth(lfo.frequency,effectNumber(fx,'rateHz',.72),at);
        paramSmooth(depth.gain,effectNumber(fx,'depthMs',5)/1000,at);
      };break;
    }
  }
  let last='';
  const instance:InsertNodes={entry:input,exit:output,nodes,apply(fx,at){
    const current=JSON.stringify(fx.params??{});if(last===current)return;
    last=current;apply(fx,at);
  },cleanup(){stop();for(const node of nodes)try{node.disconnect();}catch{/*disposed*/}}};
  instance.apply(effect,ctx.currentTime);
  return instance;
}
interface Channel {input:GainNode;level:GainNode;pan:StereoPannerNode;sendA:GainNode;sendB:GainNode;
  meter:AnalyserNode;signature:string;nodes:AudioNode[];inserts:Map<string,InsertNodes>;
  lastValues?:[number,number,number,number]}
export type MeterReading={rms:number;peak:number;rmsDb:number;peakDb:number};
function normalizedDb(value:number){return value>0?20*Math.log10(value):-96;}
export class MusicMixer {
  private readonly channels=new Map<string,Channel>();
  private readonly busMeters=new Map<string,AnalyserNode>();
  private readonly meterBuffer=new WeakMap<AnalyserNode,Uint8Array<ArrayBuffer>>();
  private readonly auxNodes:AudioNode[]=[];
  private readonly masterNodes:AudioNode[]=[];
  private readonly masterInput:GainNode;
  private readonly auxA:GainNode;
  private readonly auxB:GainNode;
  private readonly masterInputGain:GainNode;
  private readonly masterLimiter:DynamicsCompressorNode;
  private readonly limiterWet:GainNode;
  private readonly limiterBypass:GainNode;
  private readonly masterOutput:GainNode;
  private readonly reverb:ConvolverNode;
  private readonly reverbWet:GainNode;
  private readonly auxDelay:DelayNode;
  private readonly auxFeedback:GainNode;
  private readonly auxDelayWet:GainNode;
  private masterValues='';
  private auxValues='';
  private reverbSize=0;
  private project:MusicProject;
  readonly context:BaseAudioContext;
  constructor(context:BaseAudioContext,project:MusicProject){
    this.context=context;this.project=project;
    const addMaster=<T extends AudioNode>(node:T)=>{this.masterNodes.push(node);return node;};
    this.masterInput=addMaster(context.createGain());
    this.masterInputGain=addMaster(context.createGain());
    this.masterLimiter=addMaster(context.createDynamicsCompressor());
    this.masterLimiter.knee.value=0;this.masterLimiter.ratio.value=20;this.masterLimiter.attack.value=.002;this.masterLimiter.release.value=.1;
    this.limiterWet=addMaster(context.createGain());this.limiterBypass=addMaster(context.createGain());
    this.masterOutput=addMaster(context.createGain());
    this.masterInput.connect(this.masterInputGain);
    this.masterInputGain.connect(this.masterLimiter);this.masterLimiter.connect(this.limiterWet);this.limiterWet.connect(this.masterOutput);
    this.masterInputGain.connect(this.limiterBypass);this.limiterBypass.connect(this.masterOutput);
    const meter=addMaster(context.createAnalyser());meter.fftSize=512;
    this.busMeters.set('master',meter);this.masterOutput.connect(meter);meter.connect(context.destination);
    this.auxA=context.createGain();this.auxB=context.createGain();this.auxNodes.push(this.auxA,this.auxB);
    this.reverb=context.createConvolver();this.reverb.normalize=false;this.reverbWet=context.createGain();
    const auxAMeter=context.createAnalyser();auxAMeter.fftSize=512;
    this.busMeters.set('aux-a',auxAMeter);
    this.auxA.connect(this.reverb);this.reverb.connect(this.reverbWet);
    this.reverbWet.connect(auxAMeter);auxAMeter.connect(this.masterInput);
    this.auxDelay=context.createDelay(2);this.auxFeedback=context.createGain();this.auxDelayWet=context.createGain();
    const auxBMeter=context.createAnalyser();auxBMeter.fftSize=512;
    this.busMeters.set('aux-b',auxBMeter);
    this.auxB.connect(this.auxDelay);this.auxDelay.connect(this.auxFeedback);this.auxFeedback.connect(this.auxDelay);
    this.auxDelay.connect(this.auxDelayWet);this.auxDelayWet.connect(auxBMeter);auxBMeter.connect(this.masterInput);
    this.auxNodes.push(this.reverb,this.reverbWet,auxAMeter,this.auxDelay,this.auxFeedback,this.auxDelayWet,auxBMeter);
    this.sync(project,0);
  }
  inputForTrack(id:string):AudioNode|null{return this.channels.get(id)?.input??null;}
  private buildChannel(track:MusicTrack,retainedInput?:GainNode):Channel{
    const ctx=this.context;
    const input=retainedInput??ctx.createGain(),level=ctx.createGain(),pan=ctx.createStereoPanner();
    const sendA=ctx.createGain(),sendB=ctx.createGain(),meter=ctx.createAnalyser();meter.fftSize=512;
    const nodes:AudioNode[]=[input,level,pan,sendA,sendB,meter];const inserts=new Map<string,InsertNodes>();
    let head:AudioNode=input;
    for(const effect of track.effects){
      if(!effect.enabled)continue;
      const chain=createInsert(ctx,effect);head.connect(chain.entry);head=chain.exit;inserts.set(effect.id,chain);
    }
    head.connect(level);level.connect(pan);pan.connect(meter);
    meter.connect(track.output==='bus-a'?this.auxA:track.output==='bus-b'?this.auxB:this.masterInput);
    meter.connect(sendA);meter.connect(sendB);
    if(track.output!=='bus-a')sendA.connect(this.auxA);
    if(track.output!=='bus-b')sendB.connect(this.auxB);
    return {input,level,pan,sendA,sendB,meter,nodes,inserts,signature:effectSignature(track)};
  }
  private clearChannel(channel:Channel,retainInput=false){
    for(const insert of channel.inserts.values())insert.cleanup();
    for(const node of channel.nodes){if(retainInput&&node===channel.input)continue;try{node.disconnect();}catch{/*closed*/}}
    if(retainInput)channel.input.disconnect();
  }
  sync(project:MusicProject,beat:number,at=this.context.currentTime){
    this.project=project;
    const solo=project.tracks.some(track=>track.solo);
    const valid=new Set(project.tracks.map(track=>track.id));
    for(const [id,channel] of this.channels){if(valid.has(id))continue;this.clearChannel(channel);this.channels.delete(id);}
    for(const track of project.tracks){
      let channel=this.channels.get(track.id);
      const signature=effectSignature(track);
      if(channel&&channel.signature!==signature){
        const retained=channel.input;this.clearChannel(channel,true);
        channel=this.buildChannel(track,retained);this.channels.set(track.id,channel);
      }
      if(!channel){channel=this.buildChannel(track);this.channels.set(track.id,channel);}
      for(const effect of track.effects)channel.inserts.get(effect.id)?.apply(effect,at);
      const values=channelValues(track,beat);
      const targets:[number,number,number,number]=[
        track.mute||(solo&&!track.solo)?0:values.volume,
        values.pan,track.output==='bus-a'?0:sendGain(values.sendA),track.output==='bus-b'?0:sendGain(values.sendB),
      ];
      const params=[channel.level.gain,channel.pan.pan,channel.sendA.gain,channel.sendB.gain];
      targets.forEach((value,i)=>{
        if(!channel!.lastValues||Math.abs(channel!.lastValues[i]-value)>.0005)paramSmooth(params[i],value,at);
      });channel.lastValues=targets;
    }
    this.syncMasterAndAux(project,at);
  }
  private syncMasterAndAux(project:MusicProject,at:number){
    const m:MusicMasterSettings=project.mastering??{inputDb:0,outputDb:-1.3,thresholdDb:-1.5,limiterEnabled:true,normalizeWav:false,targetPeakDb:-1};
    const aux:MusicAuxSettings=project.aux??{reverbWet:.32,reverbSeconds:1.25,delayMs:280,delayFeedback:.28,delayWet:.34};
    const masterSignature=JSON.stringify([m.inputDb,m.outputDb,m.thresholdDb,m.limiterEnabled]);
    if(masterSignature!==this.masterValues){
      this.masterValues=masterSignature;
      paramSmooth(this.masterInputGain.gain,dbToGain(m.inputDb),at);
      paramSmooth(this.masterOutput.gain,dbToGain(m.outputDb),at);
      paramSmooth(this.masterLimiter.threshold,m.thresholdDb,at);
      paramSmooth(this.limiterWet.gain,m.limiterEnabled?1:0,at);
      paramSmooth(this.limiterBypass.gain,m.limiterEnabled?0:1,at);
    }
    const auxSignature=JSON.stringify(aux);
    if(auxSignature!==this.auxValues){
      this.auxValues=auxSignature;
      paramSmooth(this.reverbWet.gain,aux.reverbWet,at);
      paramSmooth(this.auxDelay.delayTime,aux.delayMs/1000,at);
      paramSmooth(this.auxFeedback.gain,aux.delayFeedback,at);
      paramSmooth(this.auxDelayWet.gain,aux.delayWet,at);
      const size=Math.round(aux.reverbSeconds*4)/4;
      if(size!==this.reverbSize){this.reverb.buffer=createReverbImpulse(this.context,aux.reverbSeconds);this.reverbSize=size;}
    }
  }
  /** Schedule sample-time linear automation directly, independently of React FPS. */
  scheduleOfflineAutomation(startTime=0){
    const solo=this.project.tracks.some(track=>track.solo);
    for(const track of this.project.tracks){
      const channel=this.channels.get(track.id);if(!channel)continue;
      const schedule=(param:AudioParam,points:MusicAutomationPoint[]|undefined,initial:number,multiplier=1,
        convert:(value:number)=>number=value=>value,dbCurve=false)=>{
        const sorted=points?.length?orderedPoints(points):[];
        // The live graph holds the earliest automation value before its beat.
        // The offline graph must begin at that same value, not the base fader.
        let previousValue=sorted[0]?.value??initial,previousBeat=0;
        param.cancelScheduledValues(startTime);
        param.setValueAtTime(convert(previousValue)*multiplier,startTime);
        for(const point of sorted){
          if(point.beat<=previousBeat){previousValue=point.value;continue;}
          // Decibel-linear send automation has an exponential gain curve. A
          // handful of sample-time ramps matches it without frame-rate jitter.
          const steps=dbCurve?Math.min(12,Math.max(1,Math.ceil((point.beat-previousBeat)*4))):1;
          for(let i=1;i<=steps;i++){
            const fraction=i/steps;
            const beat=previousBeat+(point.beat-previousBeat)*fraction;
            const value=previousValue+(point.value-previousValue)*fraction;
            param.linearRampToValueAtTime(convert(value)*multiplier,startTime+beat*60/this.project.bpm);
          }
          previousBeat=point.beat;previousValue=point.value;
        }
      };
      const audible=!track.mute&&(!solo||track.solo)?1:0;
      schedule(channel.level.gain,track.automation?.volume,track.volume,audible);
      schedule(channel.pan.pan,track.automation?.pan,track.pan);
      schedule(channel.sendA.gain,track.automation?.sendA,track.sendA,track.output==='bus-a'?0:1,sendGain,true);
      schedule(channel.sendB.gain,track.automation?.sendB,track.sendB,track.output==='bus-b'?0:1,sendGain,true);
    }
  }
  private analyserLevel(meter:AnalyserNode|undefined):MeterReading{
    if(!meter)return{rms:0,peak:0,rmsDb:-96,peakDb:-96};
    let bytes=this.meterBuffer.get(meter);
    if(!bytes||bytes.length!==meter.fftSize){bytes=new Uint8Array(meter.fftSize);this.meterBuffer.set(meter,bytes);}
    meter.getByteTimeDomainData(bytes);
    let sum=0,peak=0;
    for(const byte of bytes){const v=(byte-128)/128;sum+=v*v;peak=Math.max(peak,Math.abs(v));}
    const rms=clampMix(Math.sqrt(sum/bytes.length),0,1);peak=clampMix(peak,0,1);
    return {rms,peak,rmsDb:normalizedDb(rms),peakDb:normalizedDb(peak)};
  }
  meterReading(id:string):MeterReading{
    return this.analyserLevel(this.channels.get(id)?.meter??this.busMeters.get(id));
  }
  meterLevel(id:string):number{return this.meterReading(id).rms;}
  busLevel(id:'aux-a'|'aux-b'|'master'):number{return this.meterReading(id).rms;}
  dispose(){
    for(const channel of this.channels.values())this.clearChannel(channel);
    this.channels.clear();this.busMeters.clear();
    for(const node of [...this.auxNodes,...this.masterNodes])try{node.disconnect();}catch{/*closed*/}
  }
}
