/** Huelith Video Editor export overlay: one export workflow for both native
 * timeline rendering and compatible WebView frames encoded by Rust. */
import {useEffect,useMemo,useRef,useState,type CSSProperties} from 'react';
import {Dialog} from '@mui/material';
import {motion,useReducedMotion} from 'motion/react';
import {readRenderInsights} from '../editor/video/export-display';
import {CheckCircleOutline,Close,FolderOpen,MovieOutlined,PlayArrow,StopCircleOutlined,AutoAwesomeOutlined,SpeedOutlined,TimerOutlined} from '@mui/icons-material';
import {save} from '@tauri-apps/plugin-dialog';
import {invoke} from '@tauri-apps/api/core';
import {isNativeMediaDesktop} from '../editor/video/native-media';
import {durationOf,type VideoRange,type VideoTimeline} from '../editor/video/timeline';
import {countExportFrames} from '../editor/video/export-ranges';
import {selectVideoExportBackend} from '../editor/video/hybrid-timeline-export';
import type {VideoExportSettings} from '../editor/video/delivery';
import {MP4_VIDEO_CODECS,MP4_BITRATE_PRESETS_MBPS,MP4_DEFAULT_BITRATES_MBPS,
  estimateMp4Megabytes,formatEstimatedMp4Size,toEncoderBitsPerSecond,recommendGameplayBitrateMbps,
  MP4_ENCODER_INPUT_OPTIONS,type Mp4VideoCodec,type Mp4EncoderInput} from '../editor/video/encoding-options';
import type {FinishedExport} from '../editor/video/working-storage';
import {bitrateForMp4TargetSize,forecastMp4Size,formattedVideoBytes,observedAverageMbps} from '../editor/video/export-size-planner';
import type {ExportIssue} from '../editor/video/export-review';
import type {VideoJob} from './useVideoJobs';
import './VideoEditorExportOverlay.css';
import './VideoRound7Polish.css';

type Stage='settings'|'choosing'|'rendering'|'complete';
export type ExternalDelivery={id:string;path:string;format:string;width:number;height:number;fps:number;duration:number};
type Props={open:boolean;name:string;width:number;height:number;fps:number;timeline:VideoTimeline;
  jobs:readonly VideoJob[];recent:readonly FinishedExport[];
  onClose:()=>void;onQueue:(requests:VideoExportSettings[])=>string;onCancel:(id:string)=>void;onRetry?:(id:string)=>void;
  onAdvanced?:()=>void;delivery?:ExternalDelivery;
  ranges?:readonly VideoRange[];
  issues?:ExportIssue[];onReview?:(issue:ExportIssue)=>void};

const resolutionOptions=[
  {label:'720p · HD',width:1280,height:720},
  {label:'1080p · Full HD',width:1920,height:1080},
  {label:'1440p · QHD',width:2560,height:1440},
  {label:'2160p · 4K',width:3840,height:2160},
];
function cleanName(value:string){
  return value.replace(/\.mp4$/i,'').replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').replace(/[. ]+$/g,'').trim().slice(0,110);
}
function validName(value:string){
  const cleaned=cleanName(value);
  return cleaned.length>0&&!/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(cleaned);
}
function clock(seconds:number){
  const n=Math.max(0,Math.floor(seconds));
  return [Math.floor(n/3600),Math.floor(n/60)%60,n%60].map(v=>String(v).padStart(2,'0')).join(':');
}

export default function VideoEditorExportOverlay(props:Props){
  const reducedMotion=useReducedMotion();
  const [stage,setStage]=useState<Stage>('settings');
  const [filename,setFilename]=useState(cleanName(props.name)||'Untitled video');
  const [size,setSize]=useState({width:props.width,height:props.height});
  const [fps,setFps]=useState(props.fps);
  const [codec,setCodec]=useState<Mp4VideoCodec>('h264');
  const [encoderInput,setEncoderInput]=useState<Mp4EncoderInput>('auto');
  const [bitrates,setBitrates]=useState<Record<Mp4VideoCodec,number>>({...MP4_DEFAULT_BITRATES_MBPS});
  const [customBitrate,setCustomBitrate]=useState<Record<Mp4VideoCodec,boolean>>({h264:false,hevc:false});
  const [targetSize,setTargetSize]=useState('');
  const [rangeId,setRangeId]=useState('');
  const range=props.ranges?.find(range=>range.id===rangeId);
  const timelineDuration=durationOf(props.timeline);
  const selectedDuration=range?range.end-range.start:timelineDuration;
  const [includeAudio,setIncludeAudio]=useState(true);
  const targetBitrate=targetSize===''?undefined:bitrateForMp4TargetSize(Number(targetSize),selectedDuration,includeAudio);
  const bitrate=targetBitrate??bitrates[codec];
  const estimatedSize=formatEstimatedMp4Size(estimateMp4Megabytes(selectedDuration,bitrate,includeAudio));
  const sizeForecast=useMemo(()=>forecastMp4Size(selectedDuration,codec,toEncoderBitsPerSecond(
    Math.max(.5,Math.min(100,Number.isFinite(bitrate)?bitrate:12))),size.width,size.height,fps,includeAudio,props.recent),
    [selectedDuration,codec,bitrate,size.width,size.height,fps,includeAudio,props.recent]);
  const [error,setError]=useState('');
  const [jobId,setJobId]=useState<string>();
  const [destination,setDestination]=useState('');
  const renderDuration=useRef<number|undefined>(undefined);
  const completedRecord=props.recent.find(item=>item.outputPath===destination);
  const outputFormat=completedRecord?.format??(props.delivery&&props.delivery.id===jobId?props.delivery.format:'mp4');
  const recordedSeconds=completedRecord?.plannedDurationSeconds??durationOf(props.timeline);
  const measuredAverage=completedRecord?.outputBytes!==undefined
    ?observedAverageMbps(completedRecord.outputBytes,recordedSeconds):undefined;
  const initialized=useRef(false);
  const saveRequest=useRef(0);
  useEffect(()=>()=>{saveRequest.current++;},[]);
  useEffect(()=>{if(props.delivery){initialized.current=true;setJobId(props.delivery.id);setDestination(props.delivery.path);
    setSize({width:props.delivery.width,height:props.delivery.height});setFps(props.delivery.fps);setStage('rendering');}},[props.delivery?.id]);
  const job=useMemo(()=>props.jobs.find(item=>item.id===jobId),[props.jobs,jobId]);
  const verificationWarning=job?.status==='needs-verification';
  const duration=props.delivery&&props.delivery.id===jobId?props.delivery.duration:
    jobId?renderDuration.current??selectedDuration:selectedDuration;
  const fraction=Math.max(0,Math.min(1,job?.fraction??0));
  // Keep sub-one-percent progress visible for long 60 FPS projects. A
  // finished encoder is not a verified file until the MP4 probe succeeds.
  const percent=stage==='complete'?100:Math.min(99,Math.floor(fraction*100));
  const waiting=stage==='rendering'&&(!job||job.status==='queued'||fraction===0);
  const insights=useMemo(()=>readRenderInsights(job?.message??'',stage==='complete'?'complete':job?.status),[job?.message,job?.status,stage]);
  const progressPercent=stage==='complete'?100:Math.min(99.5,Math.max(0,fraction*100));
  const motionProps={initial:reducedMotion?false:{opacity:0,y:9},animate:{opacity:1,y:0},
    transition:{duration:reducedMotion?0:.28,ease:'easeOut' as const}};
  // The playhead label follows acknowledged encoded frames, not the global
  // progress fraction (which can include preparation and verification stages).
  const encodedTime=stage==='complete'?duration:insights.completed!==null&&insights.total!==null&&insights.total>0
    ?Math.min(duration,Math.max(0,duration*insights.completed/insights.total)):0;

  useEffect(()=>{
    if(!props.open){initialized.current=false;return;}
    if(initialized.current)return;
    initialized.current=true;
    // Reopening an active render brings its progress back into this window.
    if(jobId&&(job?.status==='running'||job?.status==='queued'||job?.status==='needs-verification'))setStage('rendering');
    else if(jobId&&job?.status==='complete')setStage('complete');
    else {
      setStage('settings');setFilename(cleanName(props.name)||'Untitled video');
      setSize({width:props.width,height:props.height});setFps(props.fps);
      setCodec('h264');setEncoderInput('auto');setBitrates({...MP4_DEFAULT_BITRATES_MBPS});setCustomBitrate({h264:false,hevc:false});
      setError('');setJobId(undefined);setDestination('');
    }
  },[props.open,props.name,props.width,props.height,props.fps,jobId,job?.status]);

  useEffect(()=>{
    if(stage!=='rendering'||!job)return;
    if(job.status==='complete'){setStage('complete');setError('');}
    else if(job.status==='failed'||job.status==='cancelled'){
      setStage('settings');setJobId(undefined);
      setError(job.status==='failed'?job.message:'Export canceled. Your settings are unchanged.');
    }
  },[job?.status,job?.message,stage]);

  const canRender=validName(filename)&&size.width>=16&&size.height>=16&&size.width<=3840&&size.height<=2160
    &&size.width%2===0&&size.height%2===0&&fps>=1&&fps<=120&&bitrate>=.5&&bitrate<=100
    &&(targetSize===''||targetBitrate!==undefined)&&isNativeMediaDesktop();

  async function render(){
    if(stage!=='settings'||!canRender)return;
    const request=++saveRequest.current;
    setStage('choosing');setError('');
    try{
      // Decide on an accurate export backend before Save As. Unsupported
      // edits never create or truncate a destination file.
      selectVideoExportBackend(props.timeline,range??{start:0,end:timelineDuration},fps,size);
      if(request!==saveRequest.current)return;
      // Save As must finish BEFORE any render job or output file is created.
      const outputPath=await save({title:'Save rendered video',defaultPath:cleanName(filename)+'.mp4',
        filters:[{name:`MP4 video (${codec==='hevc'?'H.265 / HEVC':'H.264 / AVC'})`,extensions:['mp4']}]});
      if(request!==saveRequest.current)return;
      if(!outputPath){setStage('settings');return;}
      if(!/\.mp4$/i.test(outputPath))throw Error('Choose an MP4 output file.');
      const settings:VideoExportSettings={width:size.width,height:size.height,fps,bitrate:toEncoderBitsPerSecond(bitrate),codec,encoderInput,
        outputPath,format:'mp4',transparent:false,includeAudio,range};
      // The delivery plan already owns the frozen edit. Do not duplicate
      // media decoders or clone the whole project just for the progress view.
      renderDuration.current=selectedDuration;
      const id=props.onQueue([settings]);
      setDestination(outputPath);setJobId(id);setStage('rendering');
    }catch(reason){if(request===saveRequest.current){setError(String(reason).replace(/^Error:\s*/,''));setStage('settings');}}
  }
  function cancel(){
    if(jobId){props.onCancel(jobId);setJobId(undefined);}
    setStage('settings');setError('');
  }
  function close(){
    if(stage==='choosing')return;
    // Closing an overlay does not cancel an active native export.
    if(stage==='complete'){setJobId(undefined);setDestination('');}
    props.onClose();
  }
  const currentArtwork=stage==='rendering'?'rendering':stage==='complete'?'complete':'settings';
  const shadowTheme=typeof document!=='undefined'&&!!document.querySelector('.app.theme-shadow');
  return <Dialog open={props.open} onClose={close} fullWidth maxWidth={false}
    aria-labelledby="hv-export-dialog-title" slotProps={{paper:{className:`hv-export-dialog${shadowTheme?' hv-export-theme-shadow':''}`}}}>
    <section className="hv-export-window" data-stage={stage}>
      <header className="hv-export-heading">
        <span className="hv-export-logo" aria-hidden="true">H</span><strong>Huelith</strong>
        <span className="hv-export-heading-divider"/>
        <span id="hv-export-dialog-title">{stage==='settings'||stage==='choosing'?'Export video':stage==='complete'?'Export complete':'Exporting video'}</span>
        <button className="hv-export-close" type="button" onClick={close} disabled={stage==='choosing'} aria-label="Close export overlay"><Close fontSize="small"/></button>
      </header>
      <div className="hv-export-layout">
        <aside className="hv-export-sidebar">
          <div className={`hv-export-cover hv-export-shadow-art hv-export-art-${currentArtwork}`} aria-label="Shadow valley theme artwork" role="img">
            <span className="hv-export-cover-clock">{clock(duration)}</span>
          </div>
          <div className="hv-export-project-label"><AutoAwesomeOutlined fontSize="inherit"/> PROJECT DELIVERY</div>
          <strong className="hv-export-sidebar-title" title={filename}>{cleanName(filename)}.mp4</strong>
          <small>{outputFormat==='mp4'?`MP4 (${codec==='hevc'?'H.265 / HEVC':'H.264 / AVC'})`:outputFormat.toUpperCase()} · {size.width} × {size.height}</small>
          <div className="hv-export-recent">
            <h3>Recent Exports</h3>
            {props.recent.length?props.recent.slice(0,3).map(item=><div className="hv-export-history-row" key={item.id}>
              <span className="hv-export-history-icon"><MovieOutlined fontSize="small"/></span>
              <span title={item.outputPath}><b>{item.name}</b><small><CheckCircleOutline fontSize="inherit"/>
                {item.outputBytes?` ${formattedVideoBytes(item.outputBytes)} · Verified`:' Completed'}</small></span>
            </div>):<p>No finished exports yet</p>}
          </div>
        </aside>
        <div className="hv-export-main">
          {stage==='settings'||stage==='choosing'?<motion.div key="export-settings" className="hv-export-panel" {...motionProps}>
            <div className="hv-export-intro"><span className="hv-export-eyebrow"><AutoAwesomeOutlined fontSize="inherit"/> FINAL DELIVERY</span>
              <h2>Make it yours.</h2><p>Choose the quality of your finished video. Your edits, effects and audio remain intact.</p>
              {props.onAdvanced&&<button className="hv-export-button-secondary" type="button" disabled={stage==='choosing'} onClick={props.onAdvanced}>Audio, PNG sequences, ranges &amp; packages…</button>}</div>
            <div className="hv-export-settings-grid">
              {!!props.ranges?.length&&<label className="hv-export-control hv-export-name">Timeline section
                <select aria-label="Export timeline section" value={range?.id??''} onChange={event=>setRangeId(event.target.value)} disabled={stage==='choosing'}>
                  <option value="">Entire timeline</option>{props.ranges.map(range=><option key={range.id} value={range.id}>{range.name}</option>)}
                </select>
                <small>{selectedDuration.toFixed(2)} seconds · {countExportFrames(0,selectedDuration,fps).toLocaleString()} frames</small>
              </label>}
              <label className="hv-export-control hv-export-name">Video name
                <input type="text" aria-label="Video name" disabled={stage==='choosing'} maxLength={110} value={filename}
                  onChange={event=>setFilename(event.target.value)}/>
              </label>
              <label className="hv-export-control">Resolution
                <select disabled={stage==='choosing'} value={`${size.width}x${size.height}`} onChange={event=>{
                  const selected=resolutionOptions.find(item=>`${item.width}x${item.height}`===event.target.value);
                  if(selected)setSize({width:selected.width,height:selected.height});
                }}>
                  {!resolutionOptions.some(item=>item.width===size.width&&item.height===size.height)&&
                    <option value={`${size.width}x${size.height}`}>Project · {size.width} × {size.height}</option>}
                  {resolutionOptions.map(option=><option key={option.label} value={`${option.width}x${option.height}`}>{option.label}</option>)}
                </select>
              </label>
              <label className="hv-export-control">Frame rate
                <select disabled={stage==='choosing'} value={fps} onChange={event=>setFps(Number(event.target.value))}>
                  {[...new Set([props.fps,24,25,30,50,60,120])].sort((a,b)=>a-b).map(value=><option value={value} key={value}>{value} FPS{value===props.fps?' · Timeline':''}</option>)}
                </select>
              </label>
              <label className="hv-export-control">Video codec
                <select aria-label="Video codec" disabled={stage==='choosing'} value={codec}
                  onChange={event=>setCodec(event.target.value as Mp4VideoCodec)}>
                  {MP4_VIDEO_CODECS.map(option=><option key={option.id} value={option.id}>{option.label}</option>)}
                </select>
              </label>
              <label className="hv-export-control">Video bitrate
                <select aria-label="Video bitrate preset" disabled={stage==='choosing'}
                  value={targetSize!==''?'target':customBitrate[codec]?'custom':bitrate}
                  onChange={event=>{
                    setTargetSize('');
                    if(event.target.value==='custom')setCustomBitrate(previous=>({...previous,[codec]:true}));
                    else {setBitrates(previous=>({...previous,[codec]:Number(event.target.value)}));setCustomBitrate(previous=>({...previous,[codec]:false}));}
                  }}>
                  {MP4_BITRATE_PRESETS_MBPS.map(value=><option key={value} value={value}>{value} Mb/s</option>)}
                  {targetSize!==''&&<option value="target">Size target · {targetBitrate?.toFixed(2)??'—'} Mb/s</option>}
                  <option value="custom">Custom bitrate…</option>
                </select>
              </label>
              {customBitrate[codec]&&targetSize===''&&<label className="hv-export-control">Custom bitrate (Mb/s)
                <input type="number" aria-label="Custom video bitrate in megabits per second" min="0.5" max="100" step="0.5"
                  value={bitrate} disabled={stage==='choosing'} onChange={event=>setBitrates(previous=>({...previous,[codec]:Number(event.target.value)}))}/>
              </label>}
            </div>
            <details className="hv19-encoder-tuning">
              <summary>Encoder compatibility and speed</summary>
              <label className="hv-export-control">Input format negotiation
                <select aria-label="Encoder input preference" value={encoderInput} disabled={stage==='choosing'}
                  onChange={event=>setEncoderInput(event.target.value as Mp4EncoderInput)}>
                  {MP4_ENCODER_INPUT_OPTIONS.map(option=><option key={option.id} value={option.id}>{option.label}</option>)}
                </select>
              </label>
              <small>{MP4_ENCODER_INPUT_OPTIONS.find(option=>option.id===encoderInput)?.description}.
                {' '}HEVC always uses NV12. Windows selects the available encoder; NV12 does not guarantee hardware encoding.</small>
            </details>
            <div className="hv19-recommendations" aria-label="Suggested gameplay compression settings">
              <span>Gameplay starting points</span>
              <div className="hv19-recommendation-buttons">
                {(['small','balanced','high'] as const).map(goal=>{
                  const proposed=recommendGameplayBitrateMbps(codec,size.width,size.height,fps,goal);
                  return <button key={goal} type="button" disabled={stage==='choosing'}
                    onClick={()=>{setTargetSize('');setBitrates(previous=>({...previous,[codec]:proposed}));
                      setCustomBitrate(previous=>({...previous,[codec]:!MP4_BITRATE_PRESETS_MBPS.some(value=>value===proposed)}));}}
                    title="Suggested starting bitrate. Compare the encoded result before publishing.">
                    {goal==='small'?'Smaller file':goal==='balanced'?'Balanced':'More detail'} · {proposed} Mb/s
                  </button>;
                })}
              </div>
              <label className="hv-export-control">Target file size (MB)
                <input type="number" min="1" step="1" placeholder="Optional" disabled={stage==='choosing'}
                  aria-label="Target file size in megabytes" value={targetSize} onChange={event=>setTargetSize(event.target.value)}/>
              </label>
              {targetSize!==''&&targetBitrate===undefined&&<small role="alert">Choose a larger size to fit the video and audio.</small>}
              {targetBitrate!==undefined&&<small>Video target {targetBitrate.toFixed(2)} Mb/s. Actual size depends on the encoder.</small>}
            </div>
            <div className="hv-export-size-estimate" aria-live="polite">
              <span><strong>{estimatedSize}</strong> estimated for {clock(duration)} at {bitrate} Mb/s</span>
              <small>{MP4_VIDEO_CODECS.find(item=>item.id===codec)?.description}. Estimated size includes {includeAudio?'192 kb/s audio':'video only'}; actual size depends on encoder behavior.</small>
              {sizeForecast.calibratedBytes!==undefined&&<small>
                Based on {sizeForecast.calibrationCount} similar finished export{sizeForecast.calibrationCount===1?'':'s'}:
                {' '}<strong>{formattedVideoBytes(sizeForecast.calibratedBytes)}</strong> (advisory; different footage varies).
              </small>}
              <small>Mb/s = megabits per second; 8 Mb/s ≈ 1 MB/s. {sizeForecast.calibrationCount===0?'The estimate is a bitrate budget, not an actual sample encode.':''}</small>
            </div>
            <label className="hv-export-audio"><input type="checkbox" checked={includeAudio} disabled={stage==='choosing'} onChange={event=>setIncludeAudio(event.target.checked)}/> Include timeline audio</label>
            {props.issues?.some(issue=>issue.blocking)&&<div className="hv-export-inline-alert" role="alert">
              <strong>Missing media must be relinked before export.</strong>
              <button onClick={()=>props.onReview?.(props.issues!.find(issue=>issue.blocking)!)}>Locate media on timeline</button>
            </div>}
            {error&&<p className="hv-export-error" role="alert">{error}</p>}
            {!isNativeMediaDesktop()&&<p className="hv-export-error">Video rendering requires the Windows desktop application.</p>}
            <div className="hv-export-spacer"/>
            <footer className="hv-export-actions">
              <span>Output path is chosen after Render.</span>
              <button className="hv-export-button-secondary" type="button" onClick={close} disabled={stage==='choosing'}>Cancel</button>
              <button className="hv-export-button-primary" type="button" onClick={()=>void render()}
                disabled={!canRender||stage==='choosing'||!!props.issues?.some(issue=>issue.blocking)}>
                <PlayArrow fontSize="small"/>{stage==='choosing'?'Choosing location…':'Render'}
              </button>
            </footer>
          </motion.div>:<motion.div key="export-progress" className="hv-export-panel" {...motionProps}>
            <div className="hv-export-progress-heading">
              <div className={`hv-export-progress-ring${waiting?' hv-export-progress-waiting':''}`} style={{'--hv-percent':`${progressPercent}%`} as CSSProperties}>
                <strong>{stage==='complete'?'✓':fraction>0&&percent===0?'<1%':`${percent}%`}</strong>
              </div>
              <div className="hv-export-progress-detail">
                <div className="hv-export-status-chip"><span className="hv-export-status-dot"/>{stage==='complete'?'DELIVERY COMPLETE':verificationWarning?'VERIFICATION NEEDED':insights.stage.toUpperCase()}</div>
                <h2>{stage==='complete'?'Export saved successfully':verificationWarning?'MP4 saved; verification needs attention':insights.label}</h2>
                <div className="hv-export-progress-bar" role="progressbar" aria-label="Video export progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
                  <span style={{width:`${progressPercent}%`}}/>
                </div>
                <small role="status" aria-live="polite" className="hv-export-live-status">{stage==='complete'?`${outputFormat.toUpperCase()} delivery complete`:insights.stage==='rendering'&&insights.completed!==null
                  ?`${insights.completed.toLocaleString()} / ${insights.total?.toLocaleString()??'…'} frames encoded`
                  :insights.label}</small>
              </div>
            </div>
            <div className="hv-export-insights" aria-label="Export performance">
              <div><SpeedOutlined fontSize="small"/><span>OUTPUT SPEED</span><strong>{stage==='complete'&&completedRecord?.elapsedMs&&completedRecord.elapsedMs>0
                ?`${(completedRecord.framesWritten*1000/completedRecord.elapsedMs).toFixed(1)} FPS`
                :insights.fps!==null?`${insights.fps.toFixed(1)} FPS`:'—'}</strong></div>
              <div><TimerOutlined fontSize="small"/><span>TIME LEFT</span><strong>{stage==='complete'?'Complete':insights.eta??'Calculating'}</strong></div>
              <div><MovieOutlined fontSize="small"/><span>WORK DONE</span><strong>{stage==='complete'?'Verified':`${percent}%`}</strong></div>
            </div>
            <div className="hv-export-video-preview">
              {job?.previewDataUrl
                ? <img src={job.previewDataUrl} className="hv-export-frame-image" alt="An actual frame composed by the video export"/>
                : <div className="hv-export-preview-pending" role="status">
                    <MovieOutlined fontSize="large"/><strong>{stage==='complete'?`${outputFormat.toUpperCase()} saved — thumbnail unavailable`:waiting?'Preparing delivery…':'Rendering — live frame unavailable'}</strong>
                    <span>{job?.message??'Checking media and starting the native encoder'}</span>
                  </div>}
              <div className="hv-export-video-controls"><MovieOutlined fontSize="small"/>
                <span>{clock(encodedTime)} / {clock(duration)}</span><span className="hv-export-video-sample">{job?.previewDataUrl?'Export compositor · actual frame':'Export status · no live frame'}</span></div>
            </div>
            <div className="hv-export-stepper" aria-label="Export pipeline">
              {(['preparing','initializing','rendering','finalizing','verifying'] as const).map((step,index)=>{
                const stages=['preparing','initializing','rendering','finalizing','verifying','complete'];
                const reached=stages.indexOf(insights.stage)>=index;
                return <span key={step} className={reached?'is-reached':''}><i/>{['Prepare','Encode','Frames','Finalize','Verify'][index]}</span>;
              })}
            </div>
            <details className="hv-export-diagnostics"><summary>Technical diagnostics</summary><p>{job?.message??'Waiting for the export pipeline'}</p></details>
            {verificationWarning&&<p className="hv-export-error" role="alert">{job.message}</p>}
            {stage==='complete'&&<>
              <p className="hv-export-saved-location" title={destination}>Saved to {destination}</p>
              {completedRecord?.outputBytes!==undefined&&<p className="hv19-actual-output" role="status">
                Verified output size: <strong>{formattedVideoBytes(completedRecord.outputBytes)}</strong>
                {measuredAverage!==undefined&&` · ${measuredAverage.toFixed(2)} Mb/s average (including audio)`}
              </p>}
            </>}
            <div className="hv-export-spacer"/>
            <footer className="hv-export-actions">
              {stage==='complete'?<>
                <button className="hv-export-button-secondary" onClick={()=>void invoke('video_open_delivery',{path:destination,reveal:true}).catch(error=>setError(String(error)))}><FolderOpen fontSize="small"/> Open folder</button>
                <button className="hv-export-button-primary" onClick={close}>Done</button>
              </>:verificationWarning&&jobId?<>
                <button className="hv-export-button-secondary" onClick={close}>Close</button>
                <button className="hv-export-button-primary" onClick={()=>props.onRetry?.(jobId)}>Retry verification</button>
              </>:job?.savedPath?<button className="hv-export-button-secondary" onClick={close}>Close</button>:
                <button className="hv-export-button-secondary" type="button" onClick={cancel}><StopCircleOutlined fontSize="small"/> Cancel render</button>}
            </footer>
            {error&&<p className="hv-export-error" role="alert">{error}</p>}
          </motion.div>}
        </div>
      </div>
    </section>
  </Dialog>;
}
