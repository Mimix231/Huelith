import {invoke} from '@tauri-apps/api/core';
import type {VideoTimeline} from './timeline';
import type {NativeExportReport} from './native-media';
import type {ExportFrameTelemetry} from './export-progress';
import {PreviewMediaSources} from './preview-media-sources';
import {createVideoRenderContract} from './preview-render-contract';
import {renderBrowserPreviewFrame} from './preview-frame-compositor';
import {ProcessedLayerCache} from './export-static-scene';
import {preloadVideoFonts} from './text-fonts';
import {captureEncodedFramePreview} from './export-liveness';

export async function exportPngSequence(args:{timeline:VideoTimeline;range:{start:number;end:number};
  width:number;height:number;fps:number;frameCount:number;outputPath:string;designWidth:number;transparent:boolean;
  resume?:boolean;signal?:AbortSignal;onProgress:(n:number,total:number,details?:ExportFrameTelemetry)=>void}):Promise<NativeExportReport>{
  const {timeline,range,width,height,fps,frameCount,outputPath,designWidth,transparent,signal,onProgress}=args;
  signal?.throwIfAborted();await preloadVideoFonts(timeline);
  const nativePaths=timeline.assets.filter(a=>!a.path.startsWith('browser:')).map(a=>a.path);
  const revisions=await invoke<string[]>('video_source_revisions',{paths:nativePaths});
  const signature=new TextEncoder().encode(JSON.stringify([timeline,range,width,height,fps,designWidth,transparent,revisions]));
  const renderKey=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',signature)),b=>b.toString(16).padStart(2,'0')).join('');
  const {id,nextFrame}=await invoke<{id:number;nextFrame:number}>('video_begin_png_sequence',{
    settings:{directory:outputPath,renderKey,prefix:'frame',width,height,fps,frames:frameCount,transparent},resume:args.resume??false});
  const cancel=()=>{void invoke('video_cancel_png_sequence',{id}).catch(()=>{});};
  signal?.addEventListener('abort',cancel,{once:true});
  const sources=new PreviewMediaSources(),retained=new ProcessedLayerCache();
  const contract=createVideoRenderContract(timeline,width,height,fps,transparent,designWidth);
  try{
    onProgress(nextFrame,frameCount,{phase:'rendering',sourceBackend:'Lossless PNG sequence'});
    for(let index=nextFrame;index<frameCount;index++){
      signal?.throwIfAborted();const begun=performance.now();
      const frame=await renderBrowserPreviewFrame(contract,range.start+index/fps,sources,false,signal,retained);
      const png=await new Promise<Blob>((resolve,reject)=>frame.toBlob(blob=>blob?resolve(blob):reject(Error('PNG encoding failed.')),'image/png'));
      signal?.throwIfAborted();
      const bytes=new Uint8Array(16+png.size),header=new DataView(bytes.buffer);
      bytes.set([72,76,80,78]);header.setBigUint64(4,BigInt(id),true);header.setUint32(12,index,true);
      bytes.set(new Uint8Array(await png.arrayBuffer()),16);
      await invoke('video_push_png_frame',bytes);
      onProgress(index+1,frameCount,{phase:'rendering',renderMs:performance.now()-begun,
        sourceBackend:'Lossless PNG sequence',previewDataUrl:index===nextFrame||index%fps===0?captureEncodedFramePreview(frame):undefined});
    }
    signal?.throwIfAborted();
    const report=await invoke<NativeExportReport>('video_finish_png_sequence',{id});
    signal?.removeEventListener('abort',cancel);
    onProgress(frameCount,frameCount,{phase:'verified'});return report;
  }catch(error){cancel();throw error;}
  finally{signal?.removeEventListener('abort',cancel);sources.close();retained.clear();}
}
