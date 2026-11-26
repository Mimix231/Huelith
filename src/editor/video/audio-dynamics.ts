export type AudioCompressor={thresholdDb:number;ratio:number;attackMs:number;releaseMs:number;makeupDb:number};
export type AudioDynamics={bypass?:boolean;highPassHz?:number;compressor?:AudioCompressor;limiterDb?:number};
export type AudioBus={id:string;dynamics:AudioDynamics};

export const AUDIO_DYNAMICS_LIMITS={highPassHz:[20,400],thresholdDb:[-48,0],ratio:[1,20],attackMs:[1,100],
  releaseMs:[20,1000],makeupDb:[0,18],limiterDb:[-24,0]} as const;
export const DEFAULT_COMPRESSOR:AudioCompressor={thresholdDb:-18,ratio:3,attackMs:12,releaseMs:140,makeupDb:0};

export function validAudioDynamics(value:unknown):value is AudioDynamics{
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  const settings=value as AudioDynamics;
  const inRange=(key:keyof typeof AUDIO_DYNAMICS_LIMITS,amount:unknown)=>{
    const [min,max]=AUDIO_DYNAMICS_LIMITS[key];
    return typeof amount==='number'&&Number.isFinite(amount)&&amount>=min&&amount<=max;
  };
  const compressor=settings.compressor;
  return (settings.bypass===undefined||typeof settings.bypass==='boolean')&&
    (settings.highPassHz===undefined||inRange('highPassHz',settings.highPassHz))&&
    (settings.limiterDb===undefined||inRange('limiterDb',settings.limiterDb))&&
    (compressor===undefined||!!compressor&&Object.keys(DEFAULT_COMPRESSOR).every(key=>{
      const field=key as keyof AudioCompressor;return inRange(field,compressor[field]);
    }));
}

export function activeDynamics(settings:AudioDynamics|undefined):settings is AudioDynamics{
  return !!settings&&!settings.bypass&&(settings.highPassHz!==undefined||settings.compressor!==undefined||settings.limiterDb!==undefined);
}

/** Stereo-linked processing of an already-summed track. Matches the native
 * 48 kHz mixer, including the instantaneous sample-peak ceiling. */
export class TrackDynamics {
  private readonly pole:number;
  private readonly compressor?:{threshold:number;power:number;attack:number;release:number;makeup:number};
  private readonly ceiling?:number;
  private readonly limiterRelease:number;
  private leftInput=0;
  private rightInput=0;
  private leftOutput=0;
  private rightOutput=0;
  private compressorGain=1;
  private limiterGain=1;

  constructor(settings:AudioDynamics,rate:number){
    const db=(value:number)=>10**(value/20);
    const coefficient=(milliseconds:number)=>Math.exp(-1000/(milliseconds*rate));
    this.pole=settings.highPassHz===undefined?0:Math.exp(-2*Math.PI*settings.highPassHz/rate);
    if(settings.compressor){
      const {thresholdDb,ratio,attackMs,releaseMs,makeupDb}=settings.compressor;
      this.compressor={threshold:db(thresholdDb),power:1-1/ratio,attack:coefficient(attackMs),release:coefficient(releaseMs),makeup:db(makeupDb)};
    }
    this.ceiling=settings.limiterDb===undefined?undefined:db(settings.limiterDb);
    this.limiterRelease=coefficient(70);
  }

  process(samples:Float32Array){
    const {pole,compressor,ceiling,limiterRelease}=this;
    for(let i=0;i<samples.length;i+=2){
      let left=samples[i],right=samples[i+1];
      if(pole){
        const filteredLeft=pole*(this.leftOutput+left-this.leftInput);
        const filteredRight=pole*(this.rightOutput+right-this.rightInput);
        this.leftInput=left;this.rightInput=right;
        this.leftOutput=left=filteredLeft;this.rightOutput=right=filteredRight;
      }
      if(compressor){
        const peak=Math.max(Math.abs(left),Math.abs(right));
        const target=peak>compressor.threshold?(compressor.threshold/peak)**compressor.power:1;
        const settle=target<this.compressorGain?compressor.attack:compressor.release;
        this.compressorGain=target+(this.compressorGain-target)*settle;
        left*=this.compressorGain*compressor.makeup;right*=this.compressorGain*compressor.makeup;
      }
      if(ceiling!==undefined){
        const peak=Math.max(Math.abs(left),Math.abs(right));
        this.limiterGain=Math.min(peak>ceiling?ceiling/peak:1,1+(this.limiterGain-1)*limiterRelease);
        left*=this.limiterGain;right*=this.limiterGain;
      }
      samples[i]=left;samples[i+1]=right;
    }
  }

  advanceSilence(samples:number){
    this.leftInput=this.rightInput=this.leftOutput=this.rightOutput=0;
    if(this.compressor)this.compressorGain=1+(this.compressorGain-1)*this.compressor.release**samples;
    this.limiterGain=1+(this.limiterGain-1)*this.limiterRelease**samples;
  }
}
