import {useLayoutEffect,useMemo,useRef,useState} from 'react';
import {timelineAudioSources} from '../editor/video/audio-plan';
import {VideoPlaybackTransport} from '../editor/video/playback-transport';
import {durationOf,type VideoTimeline} from '../editor/video/timeline';
import type {TimeSpan} from '../editor/video/working-edit';
import VideoAudioPreview from './VideoAudioPreview';
import VideoPreviewCanvas from './VideoPreviewCanvas';
import VideoLevelMeter,{createVideoMeterBus} from './VideoLevelMeter';

type Props={timeline:VideoTimeline;width:number;height:number;fps:number;sources:Record<string,string>;
  span:TimeSpan;label:string;video?:boolean;trackId?:string};

/** Use a private clock and mixer so a review never changes the editor playhead. */
export default function VideoEditPreview({timeline,width,height,fps,sources,span,label,video=true,trackId}:Props){
  const [transport]=useState(()=>new VideoPlaybackTransport());
  const [meters]=useState(createVideoMeterBus);
  const [playing,setPlaying]=useState(false),[time,setTime]=useState(span.start),[error,setError]=useState('');
  const playAt=useRef(span.start);
  const start=Math.max(0,span.start),end=Math.min(span.end,durationOf(timeline));
  const audio=useMemo(()=>timelineAudioSources(timeline).filter(source=>!trackId||source.trackId===trackId),[timeline,trackId]);
  useLayoutEffect(()=>{
    if(!playing||end<=start)return;
    transport.start(Math.max(start,Math.min(playAt.current,end)),end,1,undefined,audio.length>0,video);
    let frame=0;
    function next(){
      const current=transport.time();
      if(current>=end-1e-6){setTime(start);setPlaying(false);}
      else frame=requestAnimationFrame(next);
    }
    frame=requestAnimationFrame(next);
    return()=>{cancelAnimationFrame(frame);transport.pause();};
  },[playing,start,end,transport,audio,video]);
  function toggle(){
    setError('');
    if(playing){setTime(transport.time());setPlaying(false);}
    else {playAt.current=start;setTime(start);setPlaying(true);}
  }
  return <div className="hv-edit-preview">
    {video&&<div className="hv-edit-preview-image" style={{aspectRatio:`${width} / ${height}`}}>
      <VideoPreviewCanvas timeline={timeline} width={width} height={height} fps={fps} time={time}
        playing={playing} transport={transport} quality={.5} synchronizeStart onError={setError}/>
    </div>}
    <div className="hv-inline-actions"><button type="button" disabled={end<=start||!video&&!audio.length} onClick={toggle}>{playing?'Pause preview':label}</button>
      {!video&&<VideoLevelMeter bus={meters} id={trackId} name="Audition peak"/>}
      <VideoAudioPreview plan={audio} sources={sources} time={time} playing={playing} transport={transport} meters={meters} onError={setError}/>
    </div>
    {error&&<p role="alert">{error}</p>}
  </div>;
}
