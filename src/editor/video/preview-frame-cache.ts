import type {VideoAsset,VideoClip,VideoTimeline} from './timeline';
import {createVideoRenderContract,visibleVideoOperations} from './preview-render-contract';
import {authoredTransitions} from './transition-placement';

/** Lossless compressed RAM cache with at most two decoded frames. */
export class PreviewFrameCache {
  private frames=new Map<number,Blob>();
  private decoded=new Map<number,ImageBitmap>();
  private epoch=0;
  bytes=0;
  hits=0;
  constructor(readonly budget=128*1024*1024){}
  get size(){return this.frames.size;}
  has(frame:number){return this.frames.has(frame);}
  put(frame:number,png:Blob):boolean{
    if(this.frames.has(frame))return true;
    if(this.bytes+png.size>this.budget)return false;
    this.frames.set(frame,png);this.bytes+=png.size;return true;
  }
  async get(frame:number):Promise<ImageBitmap|undefined>{
    const existing=this.decoded.get(frame);
    if(existing){this.hits++;return existing;}
    const png=this.frames.get(frame);if(!png)return;
    const epoch=this.epoch,bitmap=await createImageBitmap(png);
    if(epoch!==this.epoch){bitmap.close();return;}
    const decoded=this.decoded.get(frame);
    if(decoded){bitmap.close();this.hits++;return decoded;}
    this.decoded.set(frame,bitmap);this.hits++;
    while(this.decoded.size>2){const oldest=this.decoded.keys().next().value!;
      this.decoded.get(oldest)!.close();this.decoded.delete(oldest);}
    return bitmap;
  }
  retain(keep:(frame:number)=>boolean){
    this.epoch++;
    for(const [index,png] of this.frames)if(!keep(index)){
      this.decoded.get(index)?.close();this.decoded.delete(index);
      this.frames.delete(index);this.bytes-=png.size;
    }
  }
  clear(){this.epoch++;for(const image of this.decoded.values())image.close();
    this.decoded.clear();this.frames.clear();this.bytes=0;this.hits=0;}
}
export type PreviewCacheStatus={active:boolean;completed:number;total:number;bytes:number};

const visualClipSignatures=new WeakMap<VideoClip,string>();
function visualClip(clip:VideoClip){
  let signature=visualClipSignatures.get(clip);
  if(signature===undefined){
    const {volume,volumeKeys,pan,panKeys,audioMuted,audioFadeIn,audioFadeOut,maintainPitch,gameplayAccents,audioCrossfadeIn,
      channelMode,voice,ducking,linkId,groupId,labelColor,...picture}=clip;
    signature=JSON.stringify(picture);visualClipSignatures.set(clip,signature);
  }
  return signature;
}

function visualAsset(asset:VideoAsset){
  const {waveform,hasAudio,credit,selects,...picture}=asset;
  return JSON.stringify(picture);
}

/** Compare the source, layer order and transition inputs of each cached frame.
 * An edit late in a long timeline can leave the rest of a cache usable. */
export function keepUnchangedPreviewFrames(before:VideoTimeline,after:VideoTimeline,fps:number){
  if(before.background!==after.background)return ()=>false;
  const signatures=(timeline:VideoTimeline)=>{
    const assets=new Map(timeline.assets.filter(asset=>asset.kind!=='audio').map(asset=>[asset.id,visualAsset(asset)]));
    const plan=createVideoRenderContract(timeline,1,1,fps);
    const spans=authoredTransitions(timeline,fps);
    const assetList=JSON.stringify([...assets]);
    const clip=(item:VideoClip|undefined)=>item?[visualClip(item),item.compound?assetList:assets.get(item.assetId??'')]:null;
    return (time:number)=>JSON.stringify([
      visibleVideoOperations(plan,time).map(item=>clip(item.clip)),
      spans.filter(span=>time>=span.start&&time<span.end)
        .map(span=>[span.start,span.end,span.transition,clip(span.from),clip(span.to)]),
    ]);
  };
  const oldFrame=signatures(before),newFrame=signatures(after);
  return (index:number)=>oldFrame(index/fps)===newFrame(index/fps);
}
