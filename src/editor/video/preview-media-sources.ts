/** Browser decoder pool for interactive preview, separate from native export.
 * Video elements are muted: VideoAudioPreview alone owns the audible clock.
 * If the WebView cannot decode a local Windows source, a *source-frame-only*
 * native fallback is used. Rust never has to reproduce timeline effects here.
 */
import {createSurface} from '../canvas-surface';
import {mediaUrl} from './media-assets';
import {loadRasterMedia,GifSource} from './raster-media';
import {resolvedAssetPath} from './library';
import {isNativeMediaDesktop} from './native-media';
import {nativeSingleSourcePlan,openNativeTimelinePreview,readNativeTimelineFrame,closeNativeTimelinePreview} from './native-frame-renderer';
import type {VideoAsset,VideoClip,VideoTimeline,VideoTrack} from './timeline';
import {MAX_ELEMENT_PLAYBACK_RATE,synchronizedPlaybackRate,needsPlaybackSeek} from './playback-transport';

type Source={identity:string;kind:'video'|'image';width:number;height:number;
  image?:HTMLImageElement|HTMLCanvasElement|GifSource;video?:HTMLVideoElement;
  nativeId?:string;nativeSize?:{width:number;height:number};originClean?:boolean;
  surface?:HTMLCanvasElement;wasContinuous?:boolean;handedOff?:boolean;preparedAt?:number;};

const waitFor=(element:HTMLVideoElement,event:string,errorEvent='error',timeout=12000,signal?:AbortSignal):Promise<void>=>new Promise((resolve,reject)=>{
  let done=false;
  const cleanup=()=>{clearTimeout(timer);element.removeEventListener(event,success);element.removeEventListener(errorEvent,fail);signal?.removeEventListener('abort',cancel);};
  const finish=(error?:Error)=>{if(done)return;done=true;cleanup();if(error)reject(error);else resolve();};
  const success=()=>finish(),fail=()=>finish(Error(element.error?.message||'The video could not be decoded in the WebView.'));
  const cancel=()=>finish(new DOMException('Video frame superseded','AbortError'));
  const timer=setTimeout(()=>finish(Error(`Timed out waiting for video ${event}.`)),timeout);
  element.addEventListener(event,success,{once:true});element.addEventListener(errorEvent,fail,{once:true});
  signal?.addEventListener('abort',cancel,{once:true});if(signal?.aborted)cancel();
});
export class PreviewMediaSources{
  private sources=new Map<string,Promise<Source>>();
  // Preserve the complete scoped clip identifier. Splitting on the last ':'
  // loses :history and lets active temporal samples be evicted mid-render.
  private clipIds=new Map<string,string>();
  /** Decoders that have finished opening and can be reassigned at a hard cut.
   * Never take a decoder that's still visible on another compositing layer. */
  private ready=new Map<Promise<Source>,Source>();
  private videos=new Set<HTMLVideoElement>();
  private natives=new Set<string>();
  private closed=false;
  private readonly closing=new AbortController();
  private readonly maxEntries=12;
  private activeClipIds=new Set<string>();
  private warmFailures=new Map<string,number>();
  private warming=new Map<string,Promise<void>>();
  private upcoming=new Set<string>();
  private decoderHandoffs=0;
  private lookaheadBuilds=0;
  private lastDecoderOpenMs?:number;
  private lastDecoderSeekMs?:number;
  /** Recompile only after clip/track/asset arrays change, never at 60fps. */
  private lookahead=new WeakMap<VideoTimeline['clips'],{
    tracks:VideoTimeline['tracks'];assets:VideoTimeline['assets'];clips:VideoClip[];
    byTrack:Map<string,VideoTrack>;byAsset:Map<string,VideoAsset>;byClip:Map<string,VideoClip>;
  }>();

  private async initialize(asset:VideoAsset,identity:string):Promise<Source>{
    const url=await mediaUrl(asset);
    if(this.closed)throw Error('Video preview closed.');
    if(asset.kind==='image'){
      const raster=await loadRasterMedia(url,asset.name);
      if(raster)return {identity,kind:'image',width:raster.width,height:raster.height,image:raster};
      const image=new Image();image.decoding='async';image.crossOrigin='anonymous';image.src=url;
      await new Promise<void>((resolve,reject)=>{
        if(image.complete&&image.naturalWidth){resolve();return;}
        image.onload=()=>resolve();image.onerror=()=>reject(Error(`Unable to load image ${asset.name}.`));
      });
      if(this.closed)throw Error('Video preview closed.');
      return {identity,kind:'image',width:image.naturalWidth,height:image.naturalHeight,image};
    }
    const video=document.createElement('video');
    video.muted=true;video.volume=0;video.playsInline=true;video.preload='auto';video.crossOrigin='anonymous';
    // Never route audio from this element to the speakers. Web Audio mixes it.
    this.videos.add(video);
    try{
      video.src=url;video.load();
      if(video.readyState<2)await waitFor(video,'loadeddata','error',12000,this.closing.signal);
      if(this.closed)throw Error('Video preview closed.');
      return {identity,kind:'video',width:video.videoWidth||asset.width||1,height:video.videoHeight||asset.height||1,video};
    }catch(error){
      video.pause();video.removeAttribute('src');video.load();this.videos.delete(video);
      if(this.closed||!isNativeMediaDesktop())throw error;
      // A source decoder is allowed to use Rust. Timeline composition is not.
      return this.initializeNative(asset,identity);
    }
  }

  private async initializeNative(asset:VideoAsset,identity:string):Promise<Source>{
    const path=await resolvedAssetPath(asset);
    if(this.closed)throw Error('Video preview closed.');
    // Preserve the source aspect ratio when the native fallback is resized.
    // Independent width/height clamping would stretch portrait/ultrawide clips.
    const originalWidth=Math.max(2,asset.width??1280);
    const originalHeight=Math.max(2,asset.height??720);
    const scale=Math.min(1,1920/originalWidth,1080/originalHeight);
    const width=Math.max(2,2*Math.round(originalWidth*scale/2));
    const height=Math.max(2,2*Math.round(originalHeight*scale/2));
    const nativeId=crypto.randomUUID();
    const plan=nativeSingleSourcePlan(path,'video',0,width,height);
    plan.clips[0].duration=Math.max(1,asset.duration+1);
    await openNativeTimelinePreview(nativeId,plan);
    if(this.closed){await closeNativeTimelinePreview(nativeId);throw Error('Video preview closed.');}
    this.natives.add(nativeId);
    return {identity,kind:'video',width,height,nativeId,nativeSize:{width,height}};
  }

  private async readNative(source:Source,time:number,signal?:AbortSignal){
    if(source.surface&&source.preparedAt!==undefined&&Math.abs(source.preparedAt-time)<1e-5)return source.surface;
    const size=source.nativeSize!;
    const image=await readNativeTimelineFrame(source.nativeId!,Math.max(0,time),size.width,size.height,signal);
    signal?.throwIfAborted();
    const canvas=this.reusedSurface(source,image.width,image.height);
    canvas.getContext('2d')!.putImageData(image,0,0);source.preparedAt=time;return canvas;
  }

  private reusedSurface(source:Source,width:number,height:number){
    const canvas=source.surface??=createSurface();
    if(canvas.width!==width)canvas.width=width;
    if(canvas.height!==height)canvas.height=height;
    return canvas;
  }

  private evictInactive(){
    if(this.sources.size<=this.maxEntries)return;
    for(const [identity,entry] of this.sources){
      if(this.sources.size<=this.maxEntries)break;
      const clipId=this.clipIds.get(identity);
      // More than 12 simultaneous overlays must work: a fixed-size pool is
      // an idle-cache budget, not a limit on visible compositing layers.
      if(clipId&&this.activeClipIds.has(clipId)||this.upcoming.has(identity)||this.warming.has(identity))continue;
      this.sources.delete(identity);
      this.clipIds.delete(identity);
      this.ready.delete(entry);
      void entry.then(source=>this.release(source)).catch(()=>{});
    }
  }

  private identity(asset:VideoAsset,clipId:string):string{
    return `${asset.id}:${asset.path}:${asset.libraryId??''}:${asset.revision??0}:${clipId}`;
  }

  /** Release file handles for replaced or disabled proxies. Keep all decoders
   * whose original source still exists in the current media revision. */
  retainAssets(assets:readonly VideoAsset[]){
    const allowed=new Set(assets.map(asset=>this.identity(asset,'')));
    for(const [key,entry] of this.sources){
      const clipId=this.clipIds.get(key);
      if(clipId!==undefined&&allowed.has(key.slice(0,key.length-clipId.length)))continue;
      this.sources.delete(key);
      this.clipIds.delete(key);
      this.ready.delete(entry);
      this.upcoming.delete(key);
      void entry.then(source=>this.release(source)).catch(()=>{});
    }
  }

  /** A split/trim preserves the file and its decoded presentation clock. Move
   * an idle decoder to the new clip identity instead of opening the same MP4
   * again. Simultaneously visible clips keep independent video elements, and
   * changing file path/revision cannot inherit stale decoder state. */
  private handoffIdleDecoder(asset:VideoAsset,nextIdentity:string,nextClipId:string):Promise<Source>|undefined{
    const prefix=this.identity(asset,'');
    for(const [previous,entry] of [...this.sources].reverse()){
      if(previous===nextIdentity||!previous.startsWith(prefix))continue;
      const oldClipId=this.clipIds.get(previous)??previous.slice(prefix.length);
      if(this.activeClipIds.has(oldClipId)||this.upcoming.has(previous)||this.warming.has(previous)||!this.ready.has(entry))continue;
      const source=this.ready.get(entry)!;
      this.sources.delete(previous);
      this.clipIds.delete(previous);
      this.sources.set(nextIdentity,entry);
      this.clipIds.set(nextIdentity,nextClipId);
      source.identity=nextIdentity;
      source.handedOff=true;
      this.decoderHandoffs++;
      return entry;
    }
    return undefined;
  }

  private async get(asset:VideoAsset,clipId:string,reuse=true):Promise<Source>{
    if(this.closed)throw Error('Video preview closed.');
    const identity=this.identity(asset,clipId);
    let entry=this.sources.get(identity);
    if(entry){
      // Touch the key to retain recently used decoders across fast timeline cuts.
      this.sources.delete(identity);
      this.sources.set(identity,entry);
    }else{
      if(reuse)entry=this.handoffIdleDecoder(asset,identity,clipId);
      if(!entry){
        const openedAt=performance.now();
        entry=this.initialize(asset,identity);
        this.sources.set(identity,entry);
        this.clipIds.set(identity,clipId);
        const pending=entry;
        void pending.then(source=>{
          this.lastDecoderOpenMs=performance.now()-openedAt;
          if([...this.sources.values()].includes(pending))this.ready.set(pending,source);
        }).catch(()=>{
          if(this.sources.get(identity)===pending){this.sources.delete(identity);this.clipIds.delete(identity);}
          this.ready.delete(pending);
        });
      }
    }
    this.evictInactive();
    const source=await entry;
    if(this.closed){this.release(source);throw Error('Video preview closed.');}
    return source;
  }

  private release(source:Source){
    if(source.video){source.video.pause();source.video.removeAttribute('src');source.video.load();this.videos.delete(source.video);}
    if(source.nativeId){this.natives.delete(source.nativeId);void closeNativeTimelinePreview(source.nativeId).catch(()=>{});}
  }

  async frame(asset:VideoAsset,time:number,playing:boolean,signal?:AbortSignal,rate=1,clipId='standalone'):Promise<HTMLCanvasElement>{
    return this.resolveFrame(asset,time,playing,signal,rate,clipId,false) as Promise<HTMLCanvasElement>;
  }

  /** Canvas2D can draw the decoded video element directly without first
   * copying a full 1080p/4K frame to a scratch canvas. The source is still
   * seeked and clock-synchronized by the SAME decoder implementation.
   * A one-pixel origin check is performed on first use so Canvas2D cannot
   * silently inherit a tainted source and break later effects/readback. */
  async frameDirect(asset:VideoAsset,time:number,playing:boolean,signal?:AbortSignal,rate=1,clipId='standalone'):
    Promise<HTMLCanvasElement|HTMLVideoElement|HTMLImageElement>{
    return this.resolveFrame(asset,time,playing,signal,rate,clipId,true,true);
  }

  /** GPU presentation uses decoded video/image elements directly instead of
   * first drawing each source into an additional CPU-backed canvas. */
  async frameGpu(asset:VideoAsset,time:number,playing:boolean,signal?:AbortSignal,rate=1,clipId='standalone'):
    Promise<HTMLCanvasElement|HTMLVideoElement|HTMLImageElement>{
    return this.resolveFrame(asset,time,playing,signal,rate,clipId,true);
  }

  private async resolveFrame(asset:VideoAsset,time:number,playing:boolean,signal:AbortSignal|undefined,
    rate:number,clipId:string,gpuSource:boolean,validateCanvas=false):Promise<HTMLCanvasElement|HTMLVideoElement|HTMLImageElement>{
    signal?.throwIfAborted();
    if(asset.kind==='audio')throw Error('An audio asset cannot be rendered as an image.');
    const source=await this.get(asset,clipId);
    const warm=this.warming.get(source.identity);
    if(warm)await warm;
    signal?.throwIfAborted();
    if(source.image){
      const image=source.image instanceof GifSource?source.image.frame(time):source.image;
      // Still frames can keep their cached pixels; animated images reuse a
      // destination buffer instead of allocating one full canvas per tick.
      if(gpuSource)return image;
      if(source.surface&&!(source.image instanceof GifSource))return source.surface;
      const canvas=this.reusedSurface(source,source.width,source.height);
      canvas.getContext('2d')!.clearRect(0,0,source.width,source.height);
      canvas.getContext('2d')!.drawImage(image,0,0,source.width,source.height);
      return canvas;
    }
    if(source.nativeId&&source.nativeSize){
      return this.readNative(source,time,signal);
    }
    const video=source.video!;
    try{
      const continuous=playing&&rate>=.0625&&rate<=MAX_ELEMENT_PLAYBACK_RATE;
      const duration=Number.isFinite(video.duration)?video.duration:asset.duration;
      const position=Math.max(0,Math.min(Math.max(0,duration-0.001),time));
      const drift=Math.abs(video.currentTime-position);
      // Use the transport clock rather than allowing the hidden video to drift
      // several frames behind the audible timeline. Avoid seeking for every
      // tiny time difference, especially at high playback rates.
      const sourceFps=Math.max(12,Math.min(120,asset.frameRate??30));
      // A hardware video decoder may have to decode a whole GOP after each
      // currentTime write. During continuous playback, adjust playbackRate for
      // modest drift instead of repeatedly flushing decoded frames. A stopped
      // or newly reassigned clip still seeks accurately to its sourceIn.
      const uninterrupted=continuous&&source.wasContinuous&&(!source.handedOff||drift<=.12);
      source.handedOff=false;
      const hardSeek=uninterrupted?needsPlaybackSeek(video.currentTime,position,rate):drift>Math.max(1/120,0.5/sourceFps);
      if(hardSeek){
        const seekStartedAt=performance.now();
        video.currentTime=position;
        if(video.seeking)await waitFor(video,'seeked','error',12000,signal);
        this.lastDecoderSeekMs=performance.now()-seekStartedAt;
      }else if(video.seeking){
        await waitFor(video,'seeked','error',12000,signal);
      }
      signal?.throwIfAborted();
      source.wasContinuous=continuous;
      video.playbackRate=continuous?synchronizedPlaybackRate(video.currentTime,position,rate):1;
      if(continuous&&video.paused)await video.play();
      if(!continuous&&!video.paused)video.pause();
      // A short decoder underrun at a cut is recoverable. Keep the last
      // presented frame while the WebView catches up, then resume in place.
      if(video.readyState<2)await waitFor(video,'canplay','error',3000,signal);
      // CopyExternalImageToTexture accepts HTMLVideoElement directly, retaining
      // the decoded source in WebView's media/GPU subsystem.
      if(gpuSource){
        if(validateCanvas&&source.originClean!==true){
          // A failed pixel access is a source-decoder fault, not an invitation
          // to taint the visible composition canvas permanently.
          const probe=createSurface();probe.width=1;probe.height=1;
          const probeCtx=probe.getContext('2d')!;
          probeCtx.drawImage(video,0,0,1,1);probeCtx.getImageData(0,0,1,1);
          source.originClean=true;
        }
        return video;
      }
      const canvas=this.reusedSurface(source,source.width,source.height);
      canvas.getContext('2d')!.clearRect(0,0,canvas.width,canvas.height);
      canvas.getContext('2d')!.drawImage(video,0,0,canvas.width,canvas.height);
      if(source.originClean!==true){
        canvas.getContext('2d')!.getImageData(0,0,1,1);
        source.originClean=true;
      }
      return canvas;
    }catch(error){
      if(signal?.aborted||this.closed||!isNativeMediaDesktop()||
        (playing&&!video.error&&video.readyState<2))throw error;
      // A WebView may load metadata but fail to seek, decode a later frame,
      // autoplay, or allow Canvas pixel access. All are source-decoder faults,
      // not reasons to move authored effects into the Rust compositor.
      const native=await this.initializeNative(asset,source.identity);
      if(signal?.aborted){
        // A rapid seek can supersede a native-open operation mid-flight. Close
        // that newly opened session instead of leaking codec contexts until
        // the entire preview component unmounts.
        if(native.nativeId){this.natives.delete(native.nativeId);
          await closeNativeTimelinePreview(native.nativeId).catch(()=>{});}
        signal.throwIfAborted();
      }
      this.release(source);
      Object.assign(source,native,{video:undefined,originClean:false,surface:undefined});
      return this.readNative(source,time,signal);
    }
  }

  private lookaheadFor(timeline:VideoTimeline){
    let index=this.lookahead.get(timeline.clips);
    if(!index||index.tracks!==timeline.tracks||index.assets!==timeline.assets){
      index={tracks:timeline.tracks,assets:timeline.assets,
        clips:[...timeline.clips].sort((a,b)=>a.start-b.start),
        byTrack:new Map(timeline.tracks.map(track=>[track.id,track])),
        byAsset:new Map(timeline.assets.map(asset=>[asset.id,asset])),
        byClip:new Map(timeline.clips.map(clip=>[clip.id,clip]))};
      this.lookahead.set(timeline.clips,index);this.lookaheadBuilds++;
    }
    return index;
  }

  /** Warm the next short cut without rescanning and rebuilding the entire
   * authored timeline on every playback frame. Binary-search the next start,
   * then visit only the clips within the short lookahead window. */
  prepareUpcoming(timeline:VideoTimeline,now:number,leadSeconds=1.25){
    if(this.closed||leadSeconds<=0)return;
    const index=this.lookaheadFor(timeline),clips=index.clips;
    let left=0,right=clips.length;
    while(left<right){const mid=(left+right)>>>1;
      if(clips[mid].start<=now)left=mid+1;else right=mid;}
    // Decoding every split in the next second opens many HTMLVideoElements
    // and competes with the current frame (particularly on hardware decoders).
    // Warm only the two nearest distinct decode needs. Sequential cuts of the
    // same source can hand off one idle decoder; overlapping layers cannot.
    const warmCandidates:Array<{file:string;start:number;end:number}>=[];
    const nextUpcoming=new Set<string>();
    for(let i=left;i<clips.length&&clips[i].start<=now+leadSeconds;i++){
      const clip=clips[i];
      const track=index.byTrack.get(clip.trackId),asset=index.byAsset.get(clip.assetId??'');
      if(!track||track.muted||track.kind==='audio'||!asset||asset.missing||asset.kind==='audio')continue;
      const file=`${asset.id}:${asset.path}:${asset.revision??0}`;
      const end=clip.start+clip.duration;
      if(warmCandidates.some(other=>other.file===file&&
        (end<=other.start||clip.start>=other.end)))continue;
      if(warmCandidates.length>=2)break;
      warmCandidates.push({file,start:clip.start,end});
      const key=this.identity(asset,clip.id);
      nextUpcoming.add(key);
      const contiguous=asset.kind==='video'&&clip.holdFrame===undefined&&!clip.sourceMap&&
        [...this.activeClipIds].some(id=>{
          const prior=index.byClip.get(id);
          return prior&&prior.assetId===asset.id&&prior.holdFrame===undefined&&!prior.sourceMap&&
            Math.abs(prior.start+prior.duration-clip.start)<.008&&
            Math.abs(prior.sourceIn+prior.duration-clip.sourceIn)<.008;
        });
      const start=clip.holdFrame??clip.sourceMap?.[0]?.source??clip.sourceIn??0;
      const opener=this.sources.get(key),ready=opener&&this.ready.get(opener);
      if(contiguous||this.warming.has(key)||this.activeClipIds.has(clip.id)||
        ready&&(ready.kind==='image'||Math.abs((ready.preparedAt??-Infinity)-start)<1e-5)||
        this.warming.size>=2||(this.warmFailures.get(key)??0)>Date.now()-8000)continue;
      const warm=this.get(asset,clip.id).then(async source=>{
        if(this.activeClipIds.has(clip.id)||source.identity!==key||!this.upcoming.has(key))return;
        const video=source.video;
        if(video){
          const limit=Number.isFinite(video.duration)?video.duration:asset.duration;
          const position=Math.max(0,Math.min(start,Math.max(0,limit-.001)));
          if(Math.abs(video.currentTime-position)>.008){
            video.currentTime=position;
            if(video.seeking)await waitFor(video,'seeked','error',3000,this.closing.signal);
          }
          source.preparedAt=start;
        }else if(source.nativeId)await this.readNative(source,start,this.closing.signal);
        this.warmFailures.delete(key);
      }).catch(()=>{
        this.warmFailures.set(key,Date.now());
        if(this.warmFailures.size>64)this.warmFailures.delete(this.warmFailures.keys().next().value!);
      }).finally(()=>this.warming.delete(key));
      this.warming.set(key,warm);
    }
    this.upcoming=nextUpcoming;
  }

  /** Pause inactive decoders without destroying their retained seek/cache state. */
  pauseUnused(activeClipIds:ReadonlySet<string>){
    this.activeClipIds=new Set(activeClipIds);
    for(const [identity,pending] of this.sources){
      const clipId=this.clipIds.get(identity);
      if(clipId&&this.activeClipIds.has(clipId))continue;
      void pending.then(source=>{
        const assigned=this.clipIds.get(source.identity);
        if(assigned&&this.activeClipIds.has(assigned))return;
        source.wasContinuous=false;
        if(source.video&&!source.video.paused)source.video.pause();
      }).catch(()=>{});
    }
    this.evictInactive();
  }

  /** Safe, read-only diagnostics for the optional performance inspector. */
  get stats(){return {decoders:this.sources.size,activeClips:this.activeClipIds.size,
    nativeSources:this.natives.size,videoElements:this.videos.size,
    decoderHandoffs:this.decoderHandoffs,lookaheadBuilds:this.lookaheadBuilds,
    lastDecoderOpenMs:this.lastDecoderOpenMs,lastDecoderSeekMs:this.lastDecoderSeekMs};}

  close(){
    if(this.closed)return;this.closed=true;this.closing.abort();
    for(const video of this.videos){video.pause();video.removeAttribute('src');video.load();}
    this.videos.clear();
    for(const id of this.natives)void closeNativeTimelinePreview(id).catch(()=>{});
    this.natives.clear();this.sources.clear();this.clipIds.clear();this.ready.clear();this.activeClipIds.clear();this.warmFailures.clear();
    this.warming.clear();this.upcoming.clear();
  }
}
