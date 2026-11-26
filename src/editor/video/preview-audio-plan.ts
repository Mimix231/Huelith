/** Preview-only normalization of trivially contiguous source segments.
 *
 * Splitting a plain clip must not create a different audio decoder/mix session
 * when the resulting audio is sample-for-sample identical to the original.
 * Preserve all authored fades, keyframes, pitch maps, ducking, voice effects,
 * and compound gain layers by refusing to merge those complex segments.
 * Final-export audio plans are deliberately NOT modified.
 */
import type {NativeAudioSource,NativeGainLayer} from './native-media';

const near=(a:number,b:number)=>Math.abs(a-b)<=1/48_000;
const empty=<T>(items:readonly T[]|undefined)=>!items?.length;

function flatLayer(source:NativeAudioSource):NativeGainLayer|undefined{
  const layers=source.gainLayers;
  if(layers?.length!==1)return undefined;
  const layer=layers[0];
  if(!near(layer.offset,0)||!near(layer.duration,source.duration)||
    layer.fadeIn!==0||layer.fadeOut!==0||!empty(layer.keys)||!empty(layer.panKeys)||!empty(layer.duck)||!empty(layer.crossfades))return;
  if(source.fadeIn!==0||source.fadeOut!==0||!empty(source.sourceMap)||source.maintainPitch||source.voice||source.voiceOffset)return;
  return layer;
}

function compatible(left:NativeAudioSource,right:NativeAudioSource):boolean{
  const a=flatLayer(left),b=flatLayer(right);
  if(!a||!b)return false;
  return left.assetId===right.assetId&&left.trackId===right.trackId&&left.path===right.path&&
    left.required===right.required&&left.channelMode===right.channelMode&&
    JSON.stringify(left.buses??[])===JSON.stringify(right.buses??[])&&
    left.volume===right.volume&&left.pan===right.pan&&
    a.volume===b.volume&&a.busGain===b.busGain&&a.pan===b.pan&&
    near(left.start+left.duration,right.start)&&
    near(left.sourceIn+left.duration,right.sourceIn);
}

/** Returns the original entries when no merge is possible. Otherwise sorting
 * by media/track and start makes a new split equivalent to the pre-split plan,
 * even if the timeline editor appended the two replacement clips at its end. */
export function mergePreviewAudioSegments(plan:readonly NativeAudioSource[]):NativeAudioSource[]{
  if(plan.length<2)return [...plan];
  const grouped=[...plan].sort((a,b)=>
    (a.assetId??'').localeCompare(b.assetId??'')||
    (a.trackId??'').localeCompare(b.trackId??'')||
    a.path.localeCompare(b.path)||a.start-b.start||(a.id??'').localeCompare(b.id??''));
  const merged:NativeAudioSource[]=[];
  for(const item of grouped){
    const previous=merged.at(-1);
    if(!previous||!compatible(previous,item)) {merged.push(item);continue;}
    const duration=previous.duration+item.duration;
    merged[merged.length-1]={...previous,duration,
      gainLayers:previous.gainLayers!.map(layer=>({...layer,duration}))};
  }
  return merged;
}
