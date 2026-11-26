/** Latest-frame presentation queue for the interactive editor.
 *
 * Scrubbing and authoring changes supersede in-flight work immediately.
 * Playback, however, may take longer than a display refresh: aborting every
 * unfinished frame would starve the monitor. We retain one active frame and
 * coalesce future playback requests into the newest pending frame instead.
 *
 * This scheduler knows nothing about React, decoding or Rust. It is easy to
 * test independently, and is shared by every type of authored preview frame.
 */
export type PreviewFrameRequest<T> = {
  key: string;
  revision: number;
  /** Changes when an audio/video transport is restarted without editing. */
  generation?:number;
  seconds: number;
  mode: 'editing'|'playback';
  payload: T;
};

export type PreviewPresented<T> = {
  request:PreviewFrameRequest<T>;
  elapsedMs:number;
};

export class PreviewRenderQueue<T, R> {
  private pending?:PreviewFrameRequest<T>;
  private latest?:PreviewFrameRequest<T>;
  private active?:{request:PreviewFrameRequest<T>;controller:AbortController};
  private lastPresented='';
  private lastFailed='';
  private lastFailedAt=-Infinity;
  private closed=false;
  private busy=false;

  constructor(
    private readonly render:(request:PreviewFrameRequest<T>,signal:AbortSignal)=>Promise<R>,
    private readonly present:(result:R,info:PreviewPresented<T>)=>void,
    private readonly failed:(error:unknown,request:PreviewFrameRequest<T>)=>void,
    private readonly now:()=>number=()=>performance.now(),
  ){}

  request(request:PreviewFrameRequest<T>){
    if(this.closed)return;
    // Do not repeatedly draw an already presented frame or requeue the same
    // in-flight frame when requestAnimationFrame runs faster than decoding.
    if(request.key===this.lastPresented && !this.active && !this.pending)return;
    // A failed first frame must be retryable. Previously `latest` kept the
    // failed key forever, so a transport waiting at that timestamp could stay
    // frozen until the user sought or changed the timeline. Retry at most once
    // per short cooldown to avoid spinning on an unavailable media source.
    if(request.key===this.latest?.key){
      if(this.active||this.pending||this.lastPresented===request.key)return;
      if(this.lastFailed===request.key&&this.now()-this.lastFailedAt<150)return;
    }
    this.latest=request;
    this.pending=request;
    // When Play starts while an edit/seek frame is still decoding, the old
    // editing request must not monopolize the single preview worker. Likewise
    // a split or effect edit changes revision while playback is active: abort
    // the old scene immediately, even though the new request is 'playback'.
    // Only same-revision, same-generation playback frames may finish while a
    // newer playback frame is pending (the normal smooth coalescing path).
    const active=this.active;
    if(active && active.request.key!==request.key && (
      request.mode==='editing'||active.request.mode!=='playback'||
      active.request.revision!==request.revision||
      active.request.generation!==request.generation)){
      active.controller.abort();
    }
    void this.drain();
  }

  /** Cancel all older revisions, e.g. after changing the clip/effect stack. */
  invalidate(){
    this.pending=undefined;
    this.latest=undefined;
    this.lastPresented='';
    this.lastFailed='';
    this.lastFailedAt=-Infinity;
    this.active?.controller.abort();
  }

  close(){
    if(this.closed)return;
    this.closed=true;
    this.invalidate();
  }

  private stillRelevant(request:PreviewFrameRequest<T>){
    const latest=this.latest;
    if(this.closed||!latest||latest.revision!==request.revision||
      latest.generation!==request.generation)return false;
    if(latest.key===request.key)return true;
    if(request.mode!=='playback'||latest.mode!=='playback')return false;
    // Showing a frame a quarter second behind the audible transport is worse
    // than dropping it and processing the newest queued frame. For moderately
    // expensive effects, allow a small amount of latency instead of freezing.
    // A fixed 250 ms age limit starves the monitor completely when a real
    // effect takes longer than that: every finished frame is discarded, so
    // the viewer sees one frame forever. Present completed work from this
    // playback run, then render the newest pending time. Pending work remains
    // bounded to one; seeks, edits and new generations still reject old work.
    return latest.seconds>=request.seconds;
  }

  private async drain(){
    if(this.busy||this.closed)return;
    this.busy=true;
    try{
      while(!this.closed&&this.pending){
        const request=this.pending;
        this.pending=undefined;
        const controller=new AbortController();
        this.active={request,controller};
        const started=this.now();
        try{
          const result=await this.render(request,controller.signal);
          if(!controller.signal.aborted&&this.stillRelevant(request)){
            // Rendering a frame may reveal a clip loading error or a canvas
            // failure; both are routed through the same error callback.
            this.present(result,{request,elapsedMs:this.now()-started});
            this.lastPresented=request.key;
            this.lastFailed='';
          }
        }catch(error){
          if(!controller.signal.aborted&&this.stillRelevant(request)){
            this.lastFailed=request.key;
            this.lastFailedAt=this.now();
            this.failed(error,request);
          }
        }finally{if(this.active?.controller===controller)this.active=undefined;}
      }
    }finally{
      this.busy=false;
      if(!this.closed&&this.pending)void this.drain();
    }
  }
}
