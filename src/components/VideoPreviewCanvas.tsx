import {useEffect,useRef} from 'react';
import {activeClips,type VideoTimeline} from '../editor/video/timeline';
import {evaluateVideoEffect} from '../editor/video/effects/types';
import {PreviewMediaSources} from '../editor/video/preview-media-sources';
import {createVideoRenderContract,previewFrameTime} from '../editor/video/preview-render-contract';
import {renderBrowserPreviewFrame,canvas2dDirectScene} from '../editor/video/preview-frame-compositor';
import {PreviewRenderQueue,type PreviewFrameRequest} from '../editor/video/preview-render-queue';
import {gpuFrameGraph,type GpuPreparedScene} from '../editor/video/gpu/render-graph';
import {prepareGpuScene,WebGpuVideoScene} from '../editor/video/gpu/webgpu-scene';
import {GpuOverlayRasterCache} from '../editor/video/gpu/overlay-raster';
import type {VideoPlaybackTransport} from '../editor/video/playback-transport';
import {ProcessedLayerCache} from '../editor/video/export-static-scene';
import {previewScale,reusableStartupFrame,type CompletedPreviewFrame} from '../editor/video/preview-presentation';
import {keepUnchangedPreviewFrames,PreviewFrameCache,type PreviewCacheStatus} from '../editor/video/preview-frame-cache';
import {durationOf} from '../editor/video/timeline';
import {upcomingVideoWork} from '../editor/video/preview-lookahead';

type Props={timeline:VideoTimeline;width:number;height:number;fps:number;time:number;
  playing:boolean;transport?:VideoPlaybackTransport;synchronizeStart?:boolean;interactive?:boolean;
  quality?:number;cacheRequest?:number;transparent?:boolean;warmPlayback?:boolean;onError:(message:string)=>void;
  onCacheStatus?:(status:PreviewCacheStatus)=>void;onPerformanceInfo?:(details:string)=>void};
type FrameInput={props:Props;width:number;height:number;scale:number;generation:number};

/** Round 2: latest-wins editing, playback frame coalescing, and source decoding
 * remain in the WebView. The Rust pipeline is exclusively an optional source
 * codec fallback or final-export backend, not a dependency of live editing.
 */
export default function VideoPreviewCanvas(props:Props){
  const canvas=useRef<HTMLCanvasElement>(null);
  const gpuCanvas=useRef<HTMLCanvasElement>(null);
  const gpuScene=useRef<WebGpuVideoScene|null>(null);
  const gpuDisabled=useRef(false);
  // A canvas retains its last complete frame while asynchronous CPU/GPU work
  // finishes. Do not expose an uninitialized surface during an edit or resize.
  const presentedSurface=useRef<'cpu'|'gpu'>('cpu');
  const gpuSwitchEpoch=useRef(0);
  const takeoverPending=useRef(false);
  const lastComplete=useRef<CompletedPreviewFrame|null>(null);
  // A submitted WebGPU frame is not necessarily visible yet. Do not release
  // the audio-first-frame barrier or reuse that frame until GPU takeover has
  // actually completed. Only keep the newest submitted frame's metadata.
  const gpuPendingFrame=useRef<{frame:CompletedPreviewFrame;generation:number}|null>(null);
  const overlayRasters=useRef(new GpuOverlayRasterCache());
  const processedLayers=useRef(new ProcessedLayerCache());
  // One retained, hidden Canvas2D composition surface: no per-frame full-size
  // allocation or GC churn for ordinary timeline playback. It never points
  // at the visible canvas, so interrupted edits cannot flash partial frames.
  const cpuBackbuffer=useRef<HTMLCanvasElement|null>(null);
  const frameCache=useRef(new PreviewFrameCache());
  const cacheBuild=useRef<AbortController|null>(null);
  const cacheScene=useRef<{timeline:VideoTimeline;resolution:string}|undefined>(undefined);
  const latest=useRef(props);latest.current=props;
  const sources=useRef<PreviewMediaSources|null>(null);
  const startGpuAfterFirstPaint=useRef<((upcoming?:boolean)=>void)|null>(null);
  const queue=useRef<PreviewRenderQueue<FrameInput,HTMLCanvasElement|GpuPreparedScene>|null>(null);
  const revision=useRef(0);
  const clock=useRef({time:props.time,at:performance.now()});
  const lastError=useRef('');
  // React runs all effects from one commit in order. Changing both the
  // timeline and paused playhead used to call refresh() twice in that same
  // commit, canceling the decoder frame requested by the first effect.
  const renderEpoch=useRef(0);renderEpoch.current++;
  const lastRefreshEpoch=useRef(-1);
  const recent=useRef<number[]>([]);
  const health=useRef({generation:-1,revision:-1,index:-1,skipped:0,samples:[] as number[],p95:0});
  const lastMetricAt=useRef(0);
  const lastScopeAt=useRef(0);
  // Auto uses a stable half-resolution preview. Switching dimensions on each
  // pointer drag or Play previously reset the canvas to black before the next
  // decoded frame was ready. Full resolution is still selectable explicitly.
  const scale=previewScale(props.quality);
  const pixelWidth=Math.max(1,Math.round(props.width*scale));
  const pixelHeight=Math.max(1,Math.round(props.height*scale));
  const dimensions=useRef({width:pixelWidth,height:pixelHeight,scale});
  dimensions.current={width:pixelWidth,height:pixelHeight,scale};
  // React writing a new width/height attribute clears a canvas immediately.
  // Update backing dimensions ONLY when its fully-rendered frame is committed.
  const initialCanvasSize=useRef({width:pixelWidth,height:pixelHeight});

  function enqueue(){
    const q=queue.current,request=latest.current;
    if(!q)return;
    const {width,height,scale}=dimensions.current;
    const seconds=request.playing
      ?request.transport?.time()??clock.current.time+(performance.now()-clock.current.at)/1000
      :request.time;
    const at=previewFrameTime(seconds,request.fps);
    const frameIndex=Math.floor((at+1e-7)*request.fps);
    const generation=request.transport?.generation??0;
    const key=`${revision.current}:${generation}:${frameIndex}`;
    q.request({key,revision:revision.current,generation,seconds:at,
      mode:request.playing?'playback':'editing',payload:{props:request,width,height,scale,generation}});
  }

  function refresh(){
    lastRefreshEpoch.current=renderEpoch.current;
    revision.current++;
    queue.current?.invalidate();
    enqueue();
  }

  function abandonGpu(){
    gpuDisabled.current=true;
    gpuSwitchEpoch.current++;
    takeoverPending.current=false;
    gpuPendingFrame.current=null;
    // Unconfigure/destroy can immediately clear the GPU swapchain. Reveal the
    // retained Canvas2D frame first, even if it is older than the latest GPU
    // frame; the next requested CPU frame will replace it when ready.
    if(presentedSurface.current==='gpu'){
      if(canvas.current)canvas.current.style.visibility='visible';
      if(gpuCanvas.current){gpuCanvas.current.style.visibility='hidden';gpuCanvas.current.dataset.active='false';}
      presentedSurface.current='cpu';
    }
    const retired=gpuScene.current;
    gpuScene.current=null;
    retired?.close();
  }

  useEffect(()=>{
    sources.current=new PreviewMediaSources();
    queue.current=new PreviewRenderQueue(
      async(request:PreviewFrameRequest<FrameInput>,signal)=>{
        const {props:scene,width,height}=request.payload;
        const plan=createVideoRenderContract(scene.timeline,width,height,scene.fps,!!scene.transparent,scene.width);
        const running=scene.playing&&scene.transport?.playbackDirection!==-1;
        const cached=await frameCache.current.get(Math.floor((request.seconds+1e-7)*scene.fps));
        signal.throwIfAborted();
        if(cached){
          const surface=document.createElement('canvas');surface.width=width;surface.height=height;
          surface.getContext('2d')!.drawImage(cached,0,0);
          if(running)sources.current!.prepareUpcoming(scene.timeline,request.seconds);
          else sources.current!.pauseUnused(new Set());
          return surface;
        }
        // Decoder and overlay lookahead can allocate several video elements
        // and large bitmaps. During startup, that work competes with the ONE
        // frame needed to begin playback. Only prewarm when a recent frame of
        // this revision has already been displayed.
        const last=lastComplete.current;
        if(running&&last&&last.revision===request.revision&&
          Math.abs(last.frameIndex-Math.floor((request.seconds+1e-7)*scene.fps))<=Math.max(2,Math.ceil(scene.fps*.2))){
          sources.current!.prepareUpcoming(scene.timeline,request.seconds);
          if(gpuScene.current&&!gpuDisabled.current)overlayRasters.current.prepareUpcoming(plan,request.seconds);
        }
        // Only verified graph operations use WebGPU. The CPU compositor still
        // owns complex effects until their GPU implementations are proven.
        const gpuActive=!gpuDisabled.current&&gpuScene.current&&(presentedSurface.current==='gpu'||
          !canvas2dDirectScene(plan,request.seconds));
        const graph=gpuActive?gpuFrameGraph(plan,request.seconds):null;
        if(graph)return prepareGpuScene(graph,sources.current!,running,signal,
          overlayRasters.current,plan.designWidth??plan.width);
        const buffer=cpuBackbuffer.current??=document.createElement('canvas');
        return renderBrowserPreviewFrame(plan,request.seconds,sources.current!,running,signal,
          processedLayers.current,buffer,false);
      },
      (frame,{request,elapsedMs})=>{
        const {props:scene,width,height,scale,generation}=request.payload;
        const display=canvas.current;
        if(!display)return;
        const presentingAt=performance.now();
        const isGpu='graph' in frame;
        let committedGpu=false;
        const renderer=gpuDisabled.current?null:gpuScene.current;
        // Keep a CPU-only scene on its fast Canvas2D path. Once a real GPU
        // scene has taken over, upload unsupported transition/effect frames to
        // that SAME GPU surface so backend changes cannot flash to black.
        if(renderer&&(isGpu||presentedSurface.current==='gpu'||takeoverPending.current)){
          try{
            if(isGpu)renderer.render(frame);
            else renderer.renderFallbackFrame(frame);
            committedGpu=true;
          }catch(error){
            // Failed device/copy: preserve the completed reference frame if
            // available instead of flashing an empty GPU presentation surface.
            abandonGpu();
            if(isGpu){refresh();throw error;}
            console.warn('Video preview GPU handoff failed; using Canvas2D.',error);
          }
        }
        if(!committedGpu){
          // Display the complete reference frame before changing visibility.
          if(isGpu){refresh();throw Error('GPU scene was unavailable for this preview frame.');}
          if(display.width!==frame.width)display.width=frame.width;
          if(display.height!==frame.height)display.height=frame.height;
          const context=display.getContext('2d');
          if(!context)throw Error('Video preview surface unavailable');
          context.clearRect(0,0,frame.width,frame.height);
          context.drawImage(frame,0,0);
          if(presentedSurface.current!=='cpu'){
            gpuSwitchEpoch.current++;
            display.style.visibility='visible';
            if(gpuCanvas.current)gpuCanvas.current.style.visibility='hidden';
            presentedSurface.current='cpu';
          }
        }else if(presentedSurface.current!=='gpu'&&!takeoverPending.current){
          // First GPU frame is prepared but not necessarily displayed yet.
          // Leave the *previous* CPU frame visible until submission completes.
          takeoverPending.current=true;
          const epoch=++gpuSwitchEpoch.current;
          void renderer!.firstSubmissionReady().then(()=>{
            if(epoch!==gpuSwitchEpoch.current||gpuDisabled.current||!gpuScene.current)return;
            if(!gpuCanvas.current||!canvas.current)return;
            gpuCanvas.current.style.visibility='visible';
            gpuCanvas.current.dataset.active='true';
            canvas.current.style.visibility='hidden';
            presentedSurface.current='gpu';
            takeoverPending.current=false;
            const ready=gpuPendingFrame.current;
            gpuPendingFrame.current=null;
            if(ready&&ready.frame.revision===revision.current){
              lastComplete.current=ready.frame;
              if(latest.current.playing&&latest.current.synchronizeStart&&
                latest.current.transport?.generation===ready.generation)
                latest.current.transport.firstFrameReady(ready.generation);
            }
          }).catch(()=>{if(epoch===gpuSwitchEpoch.current){abandonGpu();refresh();}});
        }
        if(!committedGpu){
          display.style.visibility='visible';
          if(gpuCanvas.current){gpuCanvas.current.style.visibility='hidden';gpuCanvas.current.dataset.active='false';}
        }
        const completed={revision:request.revision,frameIndex:Math.floor((request.seconds+1e-7)*scene.fps),
          width,height};
        if(committedGpu&&presentedSurface.current!=='gpu'){
          // The first GPU frame is queued but the CPU canvas is still visible.
          // Waiting here prevents audio starting ahead of an unpainted frame.
          gpuPendingFrame.current={frame:completed,generation};
        }else{
          lastComplete.current=completed;
          if(scene.playing&&scene.synchronizeStart)scene.transport?.firstFrameReady(generation);
        }
        lastError.current='';
        const now=performance.now(),timestamps=recent.current;
        const processingMs=elapsedMs+now-presentingAt;
        let playback=health.current;
        if(generation!==playback.generation||request.revision!==playback.revision||completed.frameIndex<playback.index){
          playback=health.current={generation,revision:request.revision,index:completed.frameIndex,skipped:0,samples:[],p95:0};
          timestamps.length=0;
        }
        if(scene.playing)playback.skipped+=Math.max(0,completed.frameIndex-playback.index-1);
        playback.index=completed.frameIndex;
        playback.samples.push(processingMs);
        if(playback.samples.length>96)playback.samples.shift();
        timestamps.push(now);
        while(timestamps.length>1&&timestamps[0]<now-1000)timestamps.shift();
        const displayedFps=timestamps.length>1?(timestamps.length-1)*1000/(timestamps.at(-1)!-timestamps[0]):0;
        if(now-lastMetricAt.current>=160){
          lastMetricAt.current=now;
          const pool=sources.current?.stats;
          const times=playback.samples.slice().sort((a,b)=>a-b);
          playback.p95=times[Math.ceil(times.length*.95)-1];
          const backend=committedGpu?(isGpu?'WebGPU':'WebGPU · reference effects'):'Canvas2D';
          const details=[`${processingMs.toFixed(0)} ms (p95 ${playback.p95.toFixed(0)})`,backend];
          if(scene.playing)details.unshift(`${displayedFps.toFixed(1)} / ${scene.fps} FPS`);
          if(scene.playing)details.push(`${playback.skipped} skipped`,`${scene.transport?.audioUnderruns??0} audio underruns`);
          if(scene.transport?.firstFrameStartupMs!==undefined)details.push(`first frame ${scene.transport.firstFrameStartupMs.toFixed(0)} ms`);
          if(scene.transport?.audioStartupMs!==undefined)details.push(`audio start ${scene.transport.audioStartupMs.toFixed(0)} ms`);
          if(scale<1)details.push(`${Math.round(scale*100)}%`);
          if(pool){
            details.push(`${pool.decoders} decoders`);
            if(pool.decoderHandoffs)details.push(`${pool.decoderHandoffs} cuts reused`);
            if(pool.lastDecoderOpenMs!==undefined)details.push(`open ${pool.lastDecoderOpenMs.toFixed(0)} ms`);
            if(pool.lastDecoderSeekMs!==undefined)details.push(`seek ${pool.lastDecoderSeekMs.toFixed(0)} ms`);
          }
          scene.onPerformanceInfo?.(details.join(' · '));
        }
        // Grade scopes read pixels and draw histogram/vectorscope canvases.
        // Publishing one heavy scope event for every 60fps video frame causes
        // additional CPU/GPU readback and effect evaluation during playback.
        // The scope is informational: sample it at 10fps, not video cadence.
        if(!scene.playing||now-lastScopeAt.current>=100){
          lastScopeAt.current=now;
          window.dispatchEvent(new CustomEvent('huelith-video-frame',{detail:{
            timestamp:request.seconds,processingMs,
            latencyMs:scene.playing&&scene.transport?Math.max(0,(scene.transport.time()-request.seconds)*1000):processingMs,pendingVersions:0,
            width,height,playing:scene.playing,presentationFps:displayedFps,
            processingP95Ms:playback.p95,skippedTimelineFrames:playback.skipped,audioUnderruns:scene.transport?.audioUnderruns??0,
            projectFps:scene.fps,previewScale:scale,
            effects:activeClips(scene.timeline,request.seconds).flatMap(clip=>(clip.effects??[]).map(effect=>({
              clip:clip.id,id:effect.id,kind:effect.kind,amount:evaluateVideoEffect(effect,Math.max(0,request.seconds-clip.start)).amount,
            }))),
          }}));
        }
        // GPU device/pipeline creation can compete with video decoder startup.
        // Paint the first reference frame before requesting a GPU adapter, so
        // the user's initial Play/seek isn't delayed by shader compilation.
        if(!committedGpu&&!gpuDisabled.current)startGpuAfterFirstPaint.current?.();
        if(scene.warmPlayback!==false&&!scene.interactive)queueLookahead(scene.timeline,request.seconds);
      },
      (error,request)=>{
        // A failed decoder or unsupported effect should not spam the same
        // message 60 times a second while the transport is advancing.
        const message=String(error);
        if(message!==lastError.current){lastError.current=message;latest.current.onError(message);}
        latest.current.onPerformanceInfo?.('Preview unavailable');
        if(request.payload.props.playing&&request.payload.props.synchronizeStart)
          request.payload.props.transport?.firstFrameReady(request.payload.generation);
      },
    );
    let cancelled=false;
    let warmId:number|undefined,warmTimeline:VideoTimeline|undefined,warmTime=-Infinity;
    let warmLooks:string[]=[];
    function queueLookahead(timeline:VideoTimeline,time:number){
      if(typeof window.requestIdleCallback!=='function'||warmId!==undefined||
        warmTimeline===timeline&&Math.abs(time-warmTime)<.4)return;
      warmId=window.requestIdleCallback(()=>{
        warmId=undefined;
        const scene=latest.current,{width,height}=dimensions.current;
        if(cancelled||scene.interactive||scene.timeline!==timeline)return;
        warmTimeline=timeline;warmTime=time;
        const plan=createVideoRenderContract(timeline,width,height,scene.fps,!!scene.transparent,scene.width);
        const work=upcomingVideoWork(plan,time);
        warmLooks=work.looks;
        if(work.spatial)processedLayers.current.prepare();
        if(!gpuDisabled.current){
          if(gpuScene.current)primeGpu(gpuScene.current);
          else if(warmLooks.length)startGpu(true);
        }
      },{timeout:250});
    }
    function primeGpu(renderer:WebGpuVideoScene){
      try{renderer.prepareLooks(warmLooks);}catch(error){console.warn('Could not prepare upcoming video filters.',error);}
    }
    // Defer GPU adapter and pipeline initialization until after the initial
    // Canvas2D frame is visible. GPU setup can trigger expensive shader work,
    // so doing it on mount used to compete with first video decode/playback.
    let gpuStarted=false;
    const startGpu=(upcoming=false)=>{
      if(cancelled||gpuStarted||!gpuCanvas.current)return;
      const scene=latest.current,{width,height}=dimensions.current;
      // A single unmodified gameplay source is much cheaper in the new
      // Canvas2D path. Do not compile GPU pipelines in the background while
      // it is trying to sustain 60fps; retry when a complex scene is shown.
      if(!upcoming&&canvas2dDirectScene(createVideoRenderContract(scene.timeline,width,height,
        scene.fps,!!scene.transparent,scene.width),scene.transport?.time()??scene.time))return;
      gpuStarted=true;
      void WebGpuVideoScene.create(gpuCanvas.current,()=>{
        if(cancelled)return;
        abandonGpu();
        refresh();
      }).then(renderer=>{
        if(cancelled){renderer?.close();return;}
        gpuScene.current=renderer;
        if(renderer){gpuDisabled.current=false;
          if(warmLooks.length)primeGpu(renderer);
          // First CPU frame has already been presented. Refresh only while
          // paused; during playback the next RAF naturally uses the GPU.
          if(lastComplete.current&&!latest.current.playing)refresh();
        }
      }).catch(error=>{
        if(cancelled)return;
        abandonGpu();
        console.warn('Huelith GPU preview unavailable; using the reference compositor.',error);
        refresh();
      });
    };
    startGpuAfterFirstPaint.current=startGpu;
    // The following timeline/size effect submits the initial request once.
    // Enqueuing here as well immediately aborts that first decoder frame.
    return()=>{cancelled=true;if(warmId!==undefined)window.cancelIdleCallback(warmId);
      startGpuAfterFirstPaint.current=null;gpuSwitchEpoch.current++;takeoverPending.current=false;gpuPendingFrame.current=null;queue.current?.close();queue.current=null;
      gpuScene.current?.close();gpuScene.current=null;
      sources.current?.close();sources.current=null;overlayRasters.current.clear();processedLayers.current.clear();
      cacheBuild.current?.abort();frameCache.current.clear();cpuBackbuffer.current=null;};
  },[]);

  useEffect(()=>{sources.current?.retainAssets(props.timeline.assets);},[props.timeline.assets]);
  useEffect(()=>{
    cacheBuild.current?.abort();cacheBuild.current=null;
    const resolution=JSON.stringify([pixelWidth,pixelHeight,props.width,props.fps,props.transparent]);
    const previous=cacheScene.current,cache=frameCache.current;
    if(previous?.resolution===resolution&&cache.size&&previous.timeline!==props.timeline){
      cache.retain(keepUnchangedPreviewFrames(previous.timeline,props.timeline,props.fps));
    }else if(previous?.resolution!==resolution)cache.clear();
    cacheScene.current={timeline:props.timeline,resolution};
    latest.current.onCacheStatus?.({active:false,completed:cache.size,total:cache.size,bytes:cache.bytes});refresh();
  },[props.timeline,pixelWidth,pixelHeight,props.width,props.fps,props.transparent]);
  useEffect(()=>{
    cacheBuild.current?.abort();
    if(!props.cacheRequest||props.cacheRequest<0)return;
    const controller=new AbortController();cacheBuild.current=controller;
    const scene=latest.current,{width,height}=dimensions.current;
    const first=Math.floor(scene.time*scene.fps),last=Math.min(Math.ceil(durationOf(scene.timeline)*scene.fps),first+Math.ceil(scene.fps*8));
    const total=Math.max(0,last-first),cache=frameCache.current;
    const readers=new PreviewMediaSources(),layers=new ProcessedLayerCache();
    const plan=createVideoRenderContract(scene.timeline,width,height,scene.fps,!!scene.transparent,scene.width);
    let completed=0,reported=0;
    const notify=(active:boolean)=>latest.current.onCacheStatus?.({active,completed,total,bytes:cache.bytes});
    notify(true);
    void (async()=>{
      for(let index=first;index<last;index++){
        controller.signal.throwIfAborted();
        if(!cache.has(index)){
          const frame=await renderBrowserPreviewFrame(plan,index/scene.fps,readers,false,controller.signal,layers);
          const png=await new Promise<Blob>((resolve,reject)=>frame.toBlob(blob=>blob?resolve(blob):reject(Error('Preview cache could not encode a frame.')),'image/png'));
          controller.signal.throwIfAborted();if(!cache.put(index,png))break;
        }
        completed++;
        if(performance.now()-reported>100){notify(true);reported=performance.now();}
        await new Promise<void>(resolve=>setTimeout(resolve,0));
      }
    })().catch(error=>{if(!controller.signal.aborted)latest.current.onError(String(error));})
      .finally(()=>{readers.close();layers.clear();if(cacheBuild.current===controller){cacheBuild.current=null;notify(false);}});
    return()=>controller.abort();
  },[props.cacheRequest]);
  useEffect(()=>{if(props.playing)cacheBuild.current?.abort();},[props.playing]);
  useEffect(()=>{
    const fontReady=()=>{cacheBuild.current?.abort();cacheBuild.current=null;frameCache.current.clear();
      latest.current.onCacheStatus?.({active:false,completed:0,total:0,bytes:0});
      overlayRasters.current.clear();processedLayers.current.clear();refresh();};
    window.addEventListener('huelith-fonts-updated',fontReady);
    return()=>window.removeEventListener('huelith-fonts-updated',fontReady);
  },[]);
  useEffect(()=>{
    // Detached monitors and source viewers have no shared transport object.
    // Anchor their local interpolation to each received timeline clock update,
    // including the first update arriving while playback is already running.
    if(!props.transport||!props.playing)clock.current={time:props.time,at:performance.now()};
    // Seeking while paused always invalidates previous decoder requests;
    // ordinary 30fps playhead publication must not cancel playback frames.
    // During playback the requestAnimationFrame loop owns frame scheduling.
    // Publishing a 30fps React playhead must not submit duplicate render work.
    // The timeline/quality effect may already have submitted this commit's
    // paused frame. Reusing it avoids one aborted decoder open on initial mount
    // and after cuts that also move the playhead.
    if(!props.playing&&lastRefreshEpoch.current!==renderEpoch.current)refresh();
  },[props.time,props.playing,props.interactive]);
  useEffect(()=>{
    if(!props.playing)return;
    // A frame already painted while paused remains valid at the exact start
    // position. Let preview audio start immediately rather than rebuilding an
    // identical first video frame just to release its transport barrier.
    if(props.synchronizeStart&&props.transport&&reusableStartupFrame(lastComplete.current,
      revision.current,props.transport.time(),props.fps,dimensions.current.width,dimensions.current.height)){
      props.transport.firstFrameReady(props.transport.generation);
    }
    let id=0;
    const tick=()=>{enqueue();id=requestAnimationFrame(tick);};
    id=requestAnimationFrame(tick);
    return()=>cancelAnimationFrame(id);
  },[props.playing]);

  return <><canvas ref={canvas} width={initialCanvasSize.current.width} height={initialCanvasSize.current.height} className="hv-preview-canvas" aria-label="Live composited video frame"/>
    <canvas ref={gpuCanvas} width={initialCanvasSize.current.width} height={initialCanvasSize.current.height} className="hv-preview-canvas hv-preview-gpu"
      data-active="false" style={{visibility:'hidden'}} aria-hidden="true"/>
  </>;
}
