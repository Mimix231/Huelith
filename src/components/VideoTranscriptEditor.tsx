import {useEffect,useMemo,useRef,useState} from 'react';
import {Alert,Button,Dialog,DialogActions,DialogContent,DialogTitle,LinearProgress} from '@mui/material';
import {timelineAudioSources} from '../editor/video/audio-plan';
import {AUDIO_RATE,AUDIO_WINDOW,PreviewAudioWindows} from '../editor/video/preview-audio';
import {findQuietRanges,normalizeTranscriptCuts,rippleTranscriptCuts,transcriptWords,visibleTranscript} from '../editor/video/transcript-edits';
import {durationOf,type VideoTimeline} from '../editor/video/timeline';
import type {TimeSpan} from '../editor/video/working-edit';
import VideoEditPreview from './VideoEditPreview';
import './VideoFinishing.css';

type Props={timeline:VideoTimeline;trackId?:string;width:number;height:number;fps:number;head:number;range?:TimeSpan;
  sources:Record<string,string>;onSeek:(time:number)=>void;onApply:(edited:VideoTimeline,cuts:TimeSpan[],ids:Map<string,string>)=>void;onClose:()=>void};
const PAGE_SIZE=24;
const stamp=(time:number)=>`${Math.floor(time/60)}:${(time%60).toFixed(2).padStart(5,'0')}`;

export default function VideoTranscriptEditor({timeline,trackId,width,height,fps,head,range,sources,onSeek,onApply,onClose}:Props){
  const [track,setTrack]=useState(trackId??timeline.tracks.find(item=>item.purpose==='captions'&&!item.muted)?.id??'');
  const [query,setQuery]=useState(''),[page,setPage]=useState(0),[startWord,setStartWord]=useState<number>(),[endWord,setEndWord]=useState<number>();
  const [cuts,setCuts]=useState<TimeSpan[]>([]),[review,setReview]=useState(false),[reviewIndex,setReviewIndex]=useState(0);
  const [proposalPage,setProposalPage]=useState(0);
  const [source,setSource]=useState(''),[threshold,setThreshold]=useState(-38),[minimum,setMinimum]=useState(.65);
  const [progress,setProgress]=useState<number>(),[error,setError]=useState(''),[status,setStatus]=useState('');
  const scan=useRef<AbortController|null>(null);
  useEffect(()=>()=>scan.current?.abort(),[]);
  const total=durationOf(timeline);
  const {cues,words}=useMemo(()=>{
    const entries=visibleTranscript(timeline,track);
    const all=entries.flatMap(cue=>transcriptWords(cue).map(word=>({...word,cueId:cue.id})));
    const indexed=new Map<string,number[]>();
    all.forEach((word,index)=>{const indices=indexed.get(word.cueId)??[];indices.push(index);indexed.set(word.cueId,indices);});
    return {words:all,cues:entries.map(cue=>({...cue,indices:indexed.get(cue.id)??[]}))};
  },[timeline,track]);
  const matching=useMemo(()=>cues.filter(cue=>cue.text.toLowerCase().includes(query.trim().toLowerCase())),[cues,query]);
  const currentPage=Math.min(page,Math.max(0,Math.ceil(matching.length/PAGE_SIZE)-1));
  const pages=Math.max(1,Math.ceil(matching.length/PAGE_SIZE));
  const audio=useMemo(()=>timelineAudioSources(timeline),[timeline]);
  const audioTracks=new Set(audio.map(item=>item.trackId));
  const low=Math.min(startWord??-1,endWord??-1),high=Math.max(startWord??-1,endWord??-1);
  const plan=useMemo(()=>{
    if(!review||!cuts.length)return;
    const ids=new Map<string,string>();
    try{return {edited:rippleTranscriptCuts(timeline,cuts,fps,ids),ids};}
    catch(reason){return {error:String(reason)};}
  },[timeline,cuts,fps,review]);
  const cutDuration=cuts.reduce((sum,cut)=>sum+cut.end-cut.start,0);
  const selectedWords=useMemo(()=>low>=0?words.slice(low,high+1):[],[words,low,high]);
  const activeCut=Math.min(reviewIndex,Math.max(0,cuts.length-1));
  const proposalPages=Math.max(1,Math.ceil(cuts.length/PAGE_SIZE));
  const currentProposalPage=Math.min(proposalPage,proposalPages-1);
  const join=(cuts[activeCut]?.start??head)-cuts.slice(0,activeCut).reduce((sum,cut)=>sum+cut.end-cut.start,0);

  function choose(index:number,extend:boolean){
    if(!extend||startWord===undefined)setStartWord(index);
    setEndWord(index);
    onSeek(words[index].start);
  }

  async function analyze(){
    if(scan.current)return;
    const chosen=audio.filter(item=>!source||item.trackId===source);
    if(!chosen.length)return;
    const first=Math.min(...chosen.map(item=>item.start)),last=Math.max(...chosen.map(item=>item.start+item.duration));
    const scope={start:Math.max(first,range?.start??0),end:Math.min(last,range?.end??total)};
    if(scope.end<=scope.start){setError('The chosen audio does not intersect the marked range.');return;}
    const controller=new AbortController();scan.current=controller;
    const windows=new PreviewAudioWindows(chosen,sources);
    setError('');setStatus('');setProgress(0);
    try{
      const quiet=await findQuietRanges(scope,AUDIO_RATE,AUDIO_WINDOW,async from=>(await windows.get(from)).samples,threshold,minimum,
        controller.signal,fraction=>setProgress(Math.floor(fraction*100)));
      setCuts(previous=>normalizeTranscriptCuts([...previous,...quiet],total,fps));setReview(false);
      setStatus(quiet.length?`Review ${quiet.length} suggested pauses.`:'No pauses met these settings.');
    }catch(reason){if(!controller.signal.aborted)setError(String(reason));}
    finally{windows.close();if(scan.current===controller){scan.current=null;setProgress(undefined);}}
  }

  return <Dialog open fullWidth maxWidth="lg" onClose={onClose}>
    <DialogTitle>Transcript editor</DialogTitle>
    <DialogContent className="hv-finishing-dialog">
      <div className="hv-transcript-grid">
        <section aria-label="Timed transcript">
          <div className="hv-pair">
            <label className="hv-field">Caption track<select value={track} onChange={event=>{
              setTrack(event.target.value);setStartWord(undefined);setEndWord(undefined);setPage(0);
            }}><option value="">All captions</option>{timeline.tracks.filter(row=>row.purpose==='captions').map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
            <label className="hv-field">Find words<input type="search" value={query} onChange={event=>{setQuery(event.target.value);setPage(0);}}/></label>
          </div>
          <p className="hv-detail">Select a word to seek. Shift-click the last word to select a passage.</p>
          <div className="hv-transcript-cues">{matching.slice(currentPage*PAGE_SIZE,(currentPage+1)*PAGE_SIZE).map(cue=><div key={cue.id} className="hv-transcript-cue">
            <button type="button" className="hv-transcript-time" onClick={()=>onSeek(cue.start)}>{stamp(cue.start)}</button>
            <div>{cue.indices.map(index=><button type="button" key={index} aria-pressed={index>=low&&index<=high}
              onClick={event=>choose(index,event.shiftKey)}>{words[index].text}</button>)}</div>
          </div>)}{!matching.length&&<p>{query?'No matching cues.':'Generate or import captions to edit from the transcript.'}</p>}</div>
          {pages>1&&<div className="hv-inline-actions">
            <button type="button" disabled={!currentPage} onClick={()=>setPage(currentPage-1)}>Previous</button>
            <span>{currentPage+1} / {pages}</span><button type="button" disabled={currentPage+1>=pages} onClick={()=>setPage(currentPage+1)}>Next</button>
          </div>}
          <button type="button" disabled={!selectedWords.length||progress!==undefined} onClick={()=>{
            const passage=selectedWords.reduce<TimeSpan>((span,word)=>({start:Math.min(span.start,word.start),end:Math.max(span.end,word.end)}),selectedWords[0]);
            setCuts(normalizeTranscriptCuts([...cuts,passage],total,fps));
            setReview(false);
          }}>Add selected passage to cuts</button>
        </section>
        <section aria-label="Proposed ripple cuts">
          <details><summary>Find quiet pauses</summary>
            <label className="hv-field">Analyze<select value={source} onChange={event=>setSource(event.target.value)}>
              <option value="">Audible mix</option>{timeline.tracks.filter(row=>audioTracks.has(row.id)).map(row=><option key={row.id} value={row.id}>{row.name}</option>)}
            </select></label>
            <div className="hv-pair"><label className="hv-field">Threshold · dBFS<input type="number" min={-72} max={-12} value={threshold}
              onChange={event=>setThreshold(event.target.valueAsNumber)}/></label>
              <label className="hv-field">Minimum pause · seconds<input type="number" min={.25} max={12} step={.05} value={minimum}
                onChange={event=>setMinimum(event.target.valueAsNumber)}/></label></div>
            <div className="hv-inline-actions"><button type="button" disabled={!audio.length||progress!==undefined||!(minimum>=.25&&minimum<=12&&threshold>=-72&&threshold<=-12)}
              onClick={()=>void analyze()}>{range?'Scan marked range':'Scan audio'}</button>
              {progress!==undefined&&<button type="button" onClick={()=>scan.current?.abort()}>Cancel scan</button>}</div>
            {progress!==undefined&&<LinearProgress variant="determinate" value={progress} aria-label="Scanning audio"/>}
            {status&&<p role="status">{status}</p>}
          </details>
          <p className="hv-detail">Ripple cuts remove time across the sequence, including linked audio, captions and automation.</p>
          <div className="hv-transcript-proposals">
            {cuts.slice(currentProposalPage*PAGE_SIZE,(currentProposalPage+1)*PAGE_SIZE).map((cut,row)=>{
              const index=currentProposalPage*PAGE_SIZE+row;
              return <div key={`${cut.start}:${cut.end}`} className="hv-transcript-proposal">
              <button type="button" aria-pressed={index===activeCut} onClick={()=>{setReviewIndex(index);onSeek(cut.start);}}>{stamp(cut.start)}–{stamp(cut.end)}</button>
              <button type="button" aria-label={`Keep the passage at ${stamp(cut.start)}`} onClick={()=>{setReview(false);setCuts(cuts.filter(item=>item!==cut));}}>Keep this section</button>
              </div>;
            })}
          </div>
          {proposalPages>1&&<div className="hv-inline-actions">
            <button type="button" disabled={!currentProposalPage} onClick={()=>setProposalPage(currentProposalPage-1)}>Previous cuts</button>
            <span>{currentProposalPage+1} / {proposalPages}</span>
            <button type="button" disabled={currentProposalPage+1>=proposalPages} onClick={()=>setProposalPage(currentProposalPage+1)}>Next cuts</button>
          </div>}
          {!!cuts.length&&<p role="status">{cuts.length} {cuts.length===1?'cut':'cuts'} · {cutDuration.toFixed(2)} s shorter</p>}
          {plan?.error&&<Alert severity="error">{plan.error}</Alert>}
          {plan?.edited&&<VideoEditPreview key={join} timeline={plan.edited}
            width={width} height={height} fps={fps} sources={sources} span={{start:Math.max(0,join-1.5),end:join+2.5}} label="Play around the cut"/>}
        </section>
      </div>
      {error&&<Alert severity="error">{error}</Alert>}
    </DialogContent>
    <DialogActions>
      <Button onClick={onClose}>Close</Button>
      <Button disabled={!cuts.length||progress!==undefined} onClick={()=>{setReview(true);setError('');}}>Review cuts</Button>
      <Button variant="contained" disabled={!plan?.edited||progress!==undefined} onClick={()=>{
        if(!plan?.edited)return;
        try{onApply(plan.edited,cuts,plan.ids);}catch(reason){setError(String(reason));}
      }}>Apply ripple cuts</Button>
    </DialogActions>
  </Dialog>;
}
