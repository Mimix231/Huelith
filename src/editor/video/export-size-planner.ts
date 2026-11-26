/** Round 19: distinguish the requested average bitrate budget from measured
 * results. VBR encoding can spend substantially less (or more) on each edit.
 * Historical measurements are advisory, never a promise of an output size.
 */
import type {Mp4VideoCodec} from './encoding-options';

export type Mp4SizeObservation={
  requestedCodec?:Mp4VideoCodec;
  requestedBitrate?:number; // bits per second
  requestedWidth?:number;
  requestedHeight?:number;
  requestedFps?:number;
  plannedDurationSeconds?:number;
  outputBytes?:number;
  audioIncluded?:boolean;
};
export type Mp4SizeForecast={
  budgetBytes:number;
  calibratedBytes?:number;
  calibrationCount:number;
  note:string;
};

export function mp4BitrateBudgetBytes(durationSeconds:number,bitrateBitsPerSecond:number,includeAudio:boolean):number{
  if(!Number.isFinite(durationSeconds)||durationSeconds<=0||durationSeconds>21600||
    !Number.isFinite(bitrateBitsPerSecond)||bitrateBitsPerSecond<500_000||bitrateBitsPerSecond>100_000_000)return 0;
  // AAC output is ordinarily 192 kb/s; container overhead is not guaranteed.
  return Math.ceil(durationSeconds*(bitrateBitsPerSecond+(includeAudio?192_000:0))/8);
}

/** Calibrate to previous *actual* output bytes only if the encoder, codec,
 * dimensions, FPS, and requested bitrate match reasonably closely.
 * A different edit can have completely different compressibility.
 */
export function forecastMp4Size(durationSeconds:number,codec:Mp4VideoCodec,bitrateBitsPerSecond:number,
    width:number,height:number,fps:number,includeAudio:boolean,history:readonly Mp4SizeObservation[]):Mp4SizeForecast{
  const budgetBytes=mp4BitrateBudgetBytes(durationSeconds,bitrateBitsPerSecond,includeAudio);
  if(!budgetBytes)return {budgetBytes:0,calibrationCount:0,note:'Invalid size estimate inputs'};
  const matches=history.filter(item=>item.requestedCodec===codec &&
    item.requestedWidth===width&&item.requestedHeight===height&&item.requestedFps===fps&&
    item.audioIncluded===includeAudio&&
    typeof item.requestedBitrate==='number'&&item.requestedBitrate>0&&
    Math.abs(item.requestedBitrate-bitrateBitsPerSecond)/bitrateBitsPerSecond<=.15&&
    typeof item.plannedDurationSeconds==='number'&&item.plannedDurationSeconds>=3&&
    typeof item.outputBytes==='number'&&Number.isFinite(item.outputBytes)&&item.outputBytes>1024).slice(0,5);
  if(!matches.length)return {budgetBytes,calibrationCount:0,
    note:'Bitrate budget, not a guaranteed file size. Scene motion and encoder behavior change actual output.'};
  // Median limits outlier bias and doesn't imply the next edit will compress
  // identically to the last one. Compare actual and planned bitrates.
  const ratios=matches.map(item=>{
    const expected=mp4BitrateBudgetBytes(item.plannedDurationSeconds!,item.requestedBitrate!,includeAudio);
    return item.outputBytes!/Math.max(1,expected);
  }).sort((a,b)=>a-b);
  const middle=ratios.length>>1;
  const ratio=ratios.length%2?ratios[middle]:(ratios[middle-1]+ratios[middle])/2;
  return {budgetBytes,calibratedBytes:Math.round(budgetBytes*Math.max(.05,Math.min(4,ratio))),
    calibrationCount:matches.length,
    note:`Based on ${matches.length} earlier matching export${matches.length===1?'':'s'}; different scenes can vary substantially.`};
}

export function formattedVideoBytes(bytes:number):string {
  if(!Number.isFinite(bytes)||bytes<=0)return 'Size unavailable';
  if(bytes>=1_000_000_000)return `${(bytes/1_000_000_000).toFixed(2)} GB`;
  if(bytes>=1_000_000)return `${(bytes/1_000_000).toFixed(1)} MB`;
  return `${Math.round(bytes/1_000)} kB`;
}
export function observedAverageMbps(bytes:number,durationSeconds:number):number|undefined{
  if(!Number.isFinite(bytes)||bytes<=0||!Number.isFinite(durationSeconds)||durationSeconds<=0)return;
  return bytes*8/durationSeconds/1_000_000;
}

/** Reserve space for the AAC track and MP4 container before budgeting video. */
export function bitrateForMp4TargetSize(megabytes:number,durationSeconds:number,includeAudio:boolean):number|undefined {
  if(!Number.isFinite(megabytes)||megabytes<=0||!Number.isFinite(durationSeconds)||durationSeconds<=0)return;
  const videoMbps=megabytes*.98*8/durationSeconds-(includeAudio?.192:0);
  if(videoMbps<.5)return;
  return Math.min(100,Math.floor(videoMbps*100)/100);
}
