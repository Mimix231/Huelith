/** Round 18 MP4 encoding choices shared by both export dialogs and the native backend.
 * Media Foundation accepts bits per second, NOT bytes per second.
 * The user-facing label Mb/s intentionally uses a lowercase b. */
export type Mp4VideoCodec = 'h264' | 'hevc';
/** Native Media Foundation frame-input negotiation preference. Not a guarantee
 * that the Windows encoder selected a hardware MFT. */
export type Mp4EncoderInput = 'auto' | 'compatible' | 'nv12';
export const MP4_ENCODER_INPUT_OPTIONS:ReadonlyArray<{id:Mp4EncoderInput;label:string;description:string}>=[
  {id:'auto',label:'Automatic',description:'Try hardware-friendly NV12, retain the compatible H.264 fallback'},
  {id:'compatible',label:'Compatible RGB32',description:'Prior H.264 input path; HEVC still requires NV12'},
  {id:'nv12',label:'Prefer NV12 only',description:'Do not fall back if native YUV input cannot be negotiated'},
];
export function isMp4EncoderInput(value:unknown):value is Mp4EncoderInput {
  return value==='auto'||value==='compatible'||value==='nv12';
}

export const MP4_VIDEO_CODECS: ReadonlyArray<{id:Mp4VideoCodec;label:string;description:string}> = [
  {id:'h264',label:'H.264 / AVC',description:'Best playback compatibility'},
  {id:'hevc',label:'H.265 / HEVC',description:'Often smaller at comparable quality; device support varies'},
];
export const MP4_BITRATE_PRESETS_MBPS = [2,3,4,5,6,8,10,12,14,15,16,18,20,22,24,28,30,34,35,40,45,50,60,70,75,80,90,100] as const;
export const MIN_VIDEO_BITRATE_MBPS = .5;
export const MAX_VIDEO_BITRATE_MBPS = 100;
export const MP4_DEFAULT_BITRATES_MBPS: Record<Mp4VideoCodec,number> = {h264:12,hevc:8};
export type Mp4QualityGoal='small'|'balanced'|'high';
/** Suggested target bitrates for gameplay; not a substitute for visual review.
 * We scale sublinearly for larger frames because pixel bitrate is not linear
 * in perceived quality. The encoder retains its full native resolution/FPS.
 */
export function recommendGameplayBitrateMbps(codec:Mp4VideoCodec,width:number,height:number,fps:number,
    goal:Mp4QualityGoal='balanced'):number {
  if(!isMp4VideoCodec(codec)||![width,height,fps].every(Number.isFinite)||
    width<16||height<16||fps<1||fps>120)return MP4_DEFAULT_BITRATES_MBPS[codec]??12;
  const reference=codec==='hevc'?{small:5,balanced:8,high:14}:{small:7,balanced:12,high:20};
  const resolution=Math.sqrt(Math.max(.06,width*height/(1920*1080)));
  const motion=.65+.35*Math.min(2,fps/60);
  return Math.max(.5,Math.min(100,Math.round(reference[goal]*resolution*motion*2)/2));
}
export function isMp4VideoCodec(value:unknown):value is Mp4VideoCodec{
  return value==='h264'||value==='hevc';
}
export function validateMp4BitrateMbps(value:number):boolean{
  return Number.isFinite(value)&&value>=MIN_VIDEO_BITRATE_MBPS&&value<=MAX_VIDEO_BITRATE_MBPS;
}
export function toEncoderBitsPerSecond(mbps:number):number{
  if(!validateMp4BitrateMbps(mbps))throw Error('Choose a video bitrate between 0.5 and 100 Mb/s.');
  return Math.round(mbps*1_000_000);
}
/** A bitrate budget, not a prediction of content-aware encoder behavior. */
export function estimateMp4Megabytes(durationSeconds:number,videoBitrateMbps:number,includeAudio:boolean):number{
  if(!Number.isFinite(durationSeconds)||durationSeconds<0||!validateMp4BitrateMbps(videoBitrateMbps))return 0;
  return durationSeconds*(videoBitrateMbps+(includeAudio?.192:0))/8;
}
export function formatEstimatedMp4Size(megabytes:number):string{
  if(!Number.isFinite(megabytes)||megabytes<0)return '—';
  return megabytes>=1000?`≈ ${(megabytes/1000).toFixed(2)} GB`:`≈ ${Math.round(megabytes)} MB`;
}
