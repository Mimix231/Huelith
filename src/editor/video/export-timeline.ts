/** Hybrid Video Editor output: preferred native timeline graph, or an explicitly
 * capability-checked WebView frame stream into the same Rust MP4 encoder.
 * Unsupported operations never get silently removed. */
import type {VideoTimeline} from './timeline';
import {durationOf} from './timeline';
import type {Mp4VideoCodec,Mp4EncoderInput} from './encoding-options';
import type {ExportFrameTelemetry} from './export-progress';
import {exportNativeWav,type Mp4Published,type NativeExportReport} from './native-media';
import {prepareNativeTimelinePlan,exportNativeTimeline} from './native-timeline-export';
import {selectVideoExportBackend,exportCompatibleVideoFrames} from './hybrid-timeline-export';
import {resolvedAssetPath} from './library';
import {timelineAudioSources} from './audio-plan';
import {countExportFrames} from './export-ranges';
export {timelineAudioSources} from './audio-plan';
export type VideoDeliveryFormat='mp4'|'webm'|'wav'|'png';

export async function exportEditedVideo(args:{timeline:VideoTimeline;width:number;height:number;fps:number;
  outputPath:string;bitrate?:number;codec?:Mp4VideoCodec;encoderInput?:Mp4EncoderInput;referenceWidth?:number;range?:{start:number;end:number};signal?:AbortSignal;
  format?:VideoDeliveryFormat;transparent?:boolean;prefix?:string;audioTrackId?:string;audioTrackIds?:string[];includeAudio?:boolean;resumePng?:boolean;
  onPublished?:Mp4Published;onProgress:(completed:number,total:number,details?:ExportFrameTelemetry)=>void}):Promise<NativeExportReport>{
  const {timeline,width,height,fps,outputPath,onProgress,signal,bitrate}=args;
  if(args.codec!==undefined&&args.codec!=='h264'&&args.codec!=='hevc')throw Error('Unknown MP4 video codec.');
  if(args.encoderInput!==undefined&&!['auto','compatible','nv12'].includes(args.encoderInput))throw Error('Unknown encoder input option.');
  if(bitrate!==undefined&&(!Number.isInteger(bitrate)||bitrate<500_000||bitrate>100_000_000))throw Error('Choose 0.5–100 Mb/s video bitrate.');
  if(!Number.isInteger(width)||!Number.isInteger(height)||width%2||height%2||width<16||height<16||width>3840||height>2160)
    throw Error('Choose even dimensions from 16×16 up to 3840×2160.');
  if(!Number.isInteger(fps)||fps<1||fps>120)throw Error('Choose a frame rate from 1 to 120.');
  const total=durationOf(timeline),start=args.range?.start??0,end=args.range?.end??total,duration=end-start;
  if(!Number.isFinite(duration)||duration<=0||duration>6*3600||start<0||end>total+1e-7)throw Error('Choose a range inside the timeline.');
  const frameCount=countExportFrames(start,end,fps);
  const resolved={...timeline,assets:await Promise.all(timeline.assets.map(async a=>({...a,path:await resolvedAssetPath(a)})))};
  // timelineAudioSources(range) already rebases its start to the output range.
  // Subtracting the range start again shifts music/dialogue too far left.
  const audio=(args.includeAudio===false?[]:timelineAudioSources(resolved,args.range))
    .filter(source=>(args.audioTrackId===undefined||source.trackId===args.audioTrackId)&&
      (!args.audioTrackIds||!!source.trackId&&args.audioTrackIds.includes(source.trackId)));
  if(args.format==='wav'){
    if(!audio.length)throw Error('Add an audible clip before exporting a WAV.');
    onProgress(0,1,{phase:'initializing'});
    const report=await exportNativeWav({outputPath,width,height,fps,frameCount,audio},signal);
    onProgress(1,1,{phase:'verified'});return report;
  }
  if(args.format==='png'){
    // Use the authoring compositor for complete operation/alpha fidelity.
    selectVideoExportBackend(resolved,{start,end},fps);
    const {exportPngSequence}=await import('./png-sequence-export');
    return exportPngSequence({timeline:resolved,range:{start,end},width,height,fps,frameCount,outputPath,
      designWidth:args.referenceWidth??width,transparent:args.transparent??false,resume:args.resumePng,signal,onProgress});
  }
  if(args.format==='webm')throw Error('WebM delivery is unavailable in this release. Choose MP4, WAV or a lossless PNG sequence.');
  if(args.transparent)throw Error('The native MP4 exporter does not support alpha transparency.');
  const route=selectVideoExportBackend(resolved,{start,end},fps,{width,height});
  if(route.backend==='browser-frames')return exportCompatibleVideoFrames({timeline:resolved,range:{start,end},
    settings:{outputPath,width,height,fps,frameCount,bitrate,codec:args.codec??'h264',encoderInput:args.encoderInput??'compatible',audio},designWidth:args.referenceWidth??width,signal,onProgress,onPublished:args.onPublished});
  const plan=await prepareNativeTimelinePlan({timeline:resolved,range:{start,end},width,height,fps,
    frameCount,outputPath,bitrate,codec:args.codec??'h264',encoderInput:args.encoderInput??'compatible',audioTrackId:args.audioTrackId,includeAudio:args.includeAudio});
  return exportNativeTimeline(plan,signal,onProgress,args.onPublished);
}
