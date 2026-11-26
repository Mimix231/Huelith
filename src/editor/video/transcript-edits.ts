import {captionCues,type CaptionCue} from './captions';
import {keysFromOffset,parameterAt,type ParameterKey} from './parameter-keys';
import {durationOf,splitClip,type VideoClip,type VideoTimeline} from './timeline';
import type {TimeSpan} from './working-edit';

const epsilon=1e-7;
export type TranscriptWord=TimeSpan&{text:string};

export function transcriptWords(cue:CaptionCue):TranscriptWord[]{
  const words=(cue.words??[]).flatMap(word=>{
    const start=Math.max(cue.start,cue.start+word.start),end=Math.min(cue.end,cue.start+word.end);
    return end>start&&word.text.trim()?[{start,end,text:word.text}]:[];
  });
  return words.length?words:[{start:cue.start,end:cue.end,text:cue.text}];
}

export function visibleTranscript(timeline:VideoTimeline,track:string){
  return captionCues(timeline,track||undefined);
}

export function normalizeTranscriptCuts(spans:readonly TimeSpan[],duration:number,fps:number):TimeSpan[]{
  if(!Number.isFinite(fps)||fps<=0)return [];
  const ordered=spans.flatMap(({start,end})=>{
    if(!Number.isFinite(start)||!Number.isFinite(end)||start>=end)return [];
    const left=Math.max(0,Math.floor(start*fps+epsilon)/fps);
    const right=Math.min(duration,Math.ceil(end*fps-epsilon)/fps);
    return right-left>=1/fps-epsilon?[{start:left,end:right}]:[];
  }).sort((a,b)=>a.start-b.start);
  const merged:TimeSpan[]=[];
  for(const span of ordered){
    const last=merged.at(-1);
    if(last&&span.start<=last.end+epsilon)last.end=Math.max(last.end,span.end);
    else merged.push(span);
  }
  return merged;
}

function keepCaption(piece:VideoClip,original:VideoClip):VideoClip|undefined{
  const words=original.caption?.words;
  if(!words?.length)return piece;
  const from=piece.start-original.start,to=from+piece.duration;
  const retained=words.filter(word=>{
    const center=(word.start+word.end)/2;
    return center>=from-epsilon&&center<to-epsilon;
  }).map(word=>({...word,start:Math.max(0,word.start-from),end:Math.min(piece.duration,word.end-from)}));
  if(!retained.length)return undefined;
  return {...piece,title:retained.map(word=>word.text).join(' ').slice(0,2000),caption:{...original.caption!,words:retained}};
}

function spliceAutomation(keys:ParameterKey[]|undefined,span:TimeSpan):ParameterKey[]|undefined{
  if(!keys?.length||keys.at(-1)!.time<span.start)return keys;
  const tail=keysFromOffset(keys,span.end)??[];
  const edge=Math.max(0,span.start-epsilon);
  const preceding=keys.filter(key=>key.time<edge);
  const last=preceding.at(-1),next=keys[preceding.length];
  if(last&&next&&edge<next.time){
    const [low,high]=last.easeRange??[0,1];
    preceding[preceding.length-1]={...last,easeRange:[low,low+(high-low)*(edge-last.time)/(next.time-last.time)]};
  }
  if(edge<span.start)preceding.push({time:edge,value:parameterAt(keys,edge,0),easing:'hold'});
  const result=[...preceding,...tail.map(key=>({...key,time:key.time+span.start}))];
  if(result.length>4096)throw Error('This cut exceeds a track automation lane’s key limit.');
  return result;
}

type SplitIds=Map<string,string>;
/** Remove project time from every lane in one transaction. Both halves reuse
 * the normal trim math so transitions, effects and source clocks still align. */
export function rippleTranscriptCuts(timeline:VideoTimeline,cuts:readonly TimeSpan[],fps:number,ids:SplitIds=new Map()):VideoTimeline {
  const spans=normalizeTranscriptCuts(cuts,durationOf(timeline),fps);
  const fixed=new Set(timeline.tracks.filter(track=>track.locked).map(track=>track.id));
  if(spans.length&&timeline.clips.some(clip=>fixed.has(clip.trackId)&&clip.start+clip.duration>spans[0].start+epsilon))
    throw Error('Unlock the tracks that intersect or follow the first cut.');
  if(spans.length&&timeline.tracks.some(track=>track.locked&&(track.gainKeys?.some(key=>key.time>=spans[0].start)||track.panKeys?.some(key=>key.time>=spans[0].start))))
    throw Error('Unlock track automation that follows the first cut.');
  let result=timeline;
  const generated=(key:string)=>{
    const existing=ids.get(key);
    if(existing)return existing;
    const value=crypto.randomUUID();ids.set(key,value);return value;
  };
  for(const span of spans.slice().reverse()){
    const delta=span.end-span.start;
    const before:VideoClip[]=[],after:VideoClip[]=[];
    for(const clip of result.clips){
      const end=clip.start+clip.duration;
      if(end<=span.start+epsilon){before.push(clip);continue;}
      if(clip.start>=span.end-epsilon){after.push(clip);continue;}
      const left=span.start-clip.start,right=end-span.end;
      if(left>epsilon&&left<1/fps-epsilon||right>epsilon&&right<1/fps-epsilon)
        throw Error('A cut is within one frame of a clip boundary. Adjust its range.');
      if(left>epsilon){
        const split=splitClip({...result,clips:[clip]},clip.id,span.start,Math.min(1/fps,end-span.start));
        if(!split.rightId)throw Error('The selected range cannot be cut cleanly.');
        const piece=keepCaption(split.timeline.clips[0],clip);
        if(piece)before.push(piece);
      }
      if(right>epsilon){
        const split=splitClip({...result,clips:[clip]},clip.id,span.end,Math.min(1/fps,span.end-clip.start));
        const rightClip=split.timeline.clips.find(piece=>piece.id===split.rightId);
        if(!rightClip)throw Error('The selected range cannot be cut cleanly.');
        const piece=keepCaption({...rightClip,id:left>epsilon?generated(`${span.start}/${clip.id}`):clip.id},clip);
        if(piece)after.push(piece);
      }
    }
    const links=new Set(before.flatMap(clip=>clip.linkId?[clip.linkId]:[]));
    const clips=[...before,...after.map(clip=>({...clip,start:Math.max(0,clip.start-delta),
      linkId:clip.linkId&&links.has(clip.linkId)?generated(`${span.start}/link/${clip.linkId}`):clip.linkId}))];
    if(clips.length>4096)throw Error('This cut exceeds the timeline clip limit.');
    const timeAfter=(time:number)=>time<=span.start?time:Math.max(span.start,time-delta);
    result={...result,clips,
      tracks:result.tracks.map(track=>{
        const gainKeys=spliceAutomation(track.gainKeys,span),panKeys=spliceAutomation(track.panKeys,span);
        return gainKeys===track.gainKeys&&panKeys===track.panKeys?track:{...track,gainKeys,panKeys};
      }),
      markers:result.markers?.filter(marker=>marker.time<span.start||marker.time>=span.end)
        .map(marker=>({...marker,time:timeAfter(marker.time)})),
      ranges:result.ranges?.map(range=>({...range,start:timeAfter(range.start),end:timeAfter(range.end)}))
        .filter(range=>range.end-range.start>epsilon),
    };
  }
  if(spans.length&&!result.clips.length)throw Error('Choose a cut that leaves at least one clip in the sequence.');
  return result;
}

/** Analyze actual stereo PCM in bounded windows. Leave handles around speech
 * and hand the proposed ranges to the user for review. */
export async function findQuietRanges(span:TimeSpan,rate:number,window:number,
  read:(start:number)=>Promise<Int16Array>,thresholdDb:number,minSeconds:number,signal:AbortSignal,
  onProgress:(progress:number)=>void):Promise<TimeSpan[]> {
  const threshold=32768*10**(thresholdDb/20),block=Math.round(rate*.025);
  const first=Math.round(span.start*rate),last=Math.round(span.end*rate);
  let quietStart:number|undefined;
  const ranges:TimeSpan[]=[];
  function close(end:number){
    if(quietStart!==undefined&&end-quietStart>=minSeconds*rate){
      const padding=Math.round(Math.min(.12,minSeconds/4)*rate);
      ranges.push({start:(quietStart+padding)/rate,end:(end-padding)/rate});
    }
    quietStart=undefined;
  }
  for(let at=Math.floor(first/window)*window;at<last;at+=window){
    signal.throwIfAborted();
    const samples=await read(at);
    signal.throwIfAborted();
    const end=Math.min(window,last-at);
    for(let i=Math.max(0,first-at);i<end;i+=block){
      let peak=0;
      for(let sample=i*2;sample<Math.min(end,i+block)*2;sample++){
        peak=Math.max(peak,Math.abs(samples[sample]??0));
        if(peak>=threshold)break;
      }
      if(peak<threshold)quietStart??=at+i;
      else close(at+i);
    }
    onProgress(Math.min(1,(at+end-first)/Math.max(1,last-first)));
  }
  close(last);
  return ranges;
}
