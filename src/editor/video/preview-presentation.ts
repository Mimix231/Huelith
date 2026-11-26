/** Stable live-preview presentation policy (not final-export resolution).
 *
 * Auto always uses the same raster size, so toggling Play or dragging a title
 * cannot clear a React-controlled canvas width/height attribute. Users may
 * explicitly choose higher resolution for exact pixel inspection.
 */
export function previewScale(quality: number | undefined): number {
  return quality === 0 ? .5 : quality ?? 1;
}

export type CompletedPreviewFrame = {
  revision:number;
  frameIndex:number;
  width:number;
  height:number;
};

/** Skip a redundant first-frame decode only when the *displayed* paused frame
 * exactly matches the playback start. Edits, seeks or resize invalidations
 * increase the revision and therefore require a fresh frame. */
export function reusableStartupFrame(completed:CompletedPreviewFrame|null,
  revision:number,time:number,fps:number,width:number,height:number):boolean {
  if(!completed||!Number.isFinite(time)||!Number.isFinite(fps)||fps<=0)return false;
  const frameIndex=Math.floor((Math.floor((Math.max(0,time)+1e-7)*fps)/fps+1e-7)*fps);
  return completed.revision===revision&&completed.frameIndex===frameIndex&&
    completed.width===width&&completed.height===height;
}
