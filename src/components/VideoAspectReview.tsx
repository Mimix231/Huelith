import {useMemo,useState} from 'react';
import {Alert,Button,Dialog,DialogActions,DialogContent,DialogTitle} from '@mui/material';
import type {VideoProject} from '../editor/project-hub';
import {applyShotFraming,aspectPair,shotFraming,type ReviewAspect,type ShotFraming} from '../editor/video/aspect-review';
import type {VideoSequence} from '../editor/video/sequences';
import {CAPTION_STYLES} from '../editor/video/text-templates';
import {durationOf,type VideoClip,type VideoTimeline} from '../editor/video/timeline';
import VideoPreviewCanvas from './VideoPreviewCanvas';
import StudioSelect from './StudioSelect';
import './VideoFinishing.css';

type Props={project:VideoProject;head:number;onClose:()=>void;onCreate:(aspect:ReviewAspect)=>void;
  onOpen:(id:string,time:number)=>void;onEdit:(id:string,edit:(timeline:VideoTimeline)=>VideoTimeline)=>void};
type Draft={sequence:string;shot:VideoClip;base:ShotFraming;values:ShotFraming};
const aspects=['landscape','portrait'] as const;
const nameOf={landscape:'Widescreen',portrait:'Vertical'};

export default function VideoAspectReview({project,head,onClose,onCreate,onOpen,onEdit}:Props){
  const [aspect,setAspect]=useState<ReviewAspect>('portrait'),[time,setTime]=useState(head);
  const [shotId,setShotId]=useState<string>(),[draft,setDraft]=useState<Draft>();
  const [safe,setSafe]=useState(false),[scrubbing,setScrubbing]=useState(false),[error,setError]=useState('');
  const [captionTrack,setCaptionTrack]=useState(''),[captionStyle,setCaptionStyle]=useState(''),[captionHeight,setCaptionHeight]=useState('');
  const pair=useMemo(()=>aspectPair(project),[project]);
  const assets=project.timeline!.assets;
  const assetNames=useMemo(()=>new Map(assets.map(asset=>[asset.id,asset.name])),[assets]);
  const widescreen=useMemo(()=>pair.landscape?{...pair.landscape.scene,assets}:undefined,[pair.landscape,assets]);
  const vertical=useMemo(()=>pair.portrait?{...pair.portrait.scene,assets}:undefined,[pair.portrait,assets]);
  const total=Math.max(widescreen?durationOf(widescreen):0,vertical?durationOf(vertical):0);
  const at=Math.max(0,Math.min(total,time));
  const target=pair[aspect]??pair[aspect==='portrait'?'landscape':'portrait'];
  const scene=target===pair.portrait?vertical:widescreen;
  const notes=scene?.tracks.filter(track=>track.purpose==='captions')??[];
  const track=notes.find(item=>item.id===captionTrack)??notes.find(item=>!item.muted)??notes[0];
  const shots=useMemo(()=>{
    const media=new Set(assets.filter(asset=>asset.kind!=='audio').map(asset=>asset.id));
    const tracks=new Set(scene?.tracks.filter(item=>item.kind==='video'&&!item.muted).map(item=>item.id));
    return scene?.clips.filter(clip=>tracks.has(clip.trackId)&&!!clip.assetId&&media.has(clip.assetId))
      .sort((a,b)=>a.start-b.start)??[];
  },[scene,assets]);
  const shot=shots.find(item=>item.id===shotId)??shots.find(item=>at>=item.start&&at<item.start+item.duration)??shots[0];
  const activeDraft=draft&&target?.id===draft.sequence&&draft.shot===shot?draft:undefined;
  const frame=activeDraft?.values??(shot?shotFraming(shot,at):undefined);
  const locked=scene?.tracks.find(item=>item.id===shot?.trackId)?.locked;
  const staged=useMemo(()=>activeDraft&&scene?applyShotFraming(scene,activeDraft.shot.id,activeDraft.base,activeDraft.values):scene,[activeDraft,scene]);

  function changeFrame(patch:Partial<ShotFraming>){
    if(!shot||!target||!frame||locked)return;
    setDraft({sequence:target.id,shot,base:activeDraft?.base??frame,values:{...frame,...patch}});
  }

  function applyCaptions(){
    const style=CAPTION_STYLES.find(item=>item.id===captionStyle)?.style;
    const y=captionHeight===''?undefined:Number(captionHeight);
    if(!target||!track||(!style&&y===undefined))return;
    onEdit(target.id,value=>{
      if(value.tracks.find(item=>item.id===track.id)?.locked)return value;
      return {...value,clips:value.clips.map(clip=>clip.trackId===track.id&&clip.caption?
        {...clip,textStyle:style??clip.textStyle,y:y??clip.y,keyframes:y===undefined?clip.keyframes:
          clip.keyframes?.map(key=>key.parameter==='y'?{...key,value:Math.max(-10000,Math.min(10000,key.value+y-clip.y))}:key)}:clip)};
    });
  }

  function renderMonitor(layout:ReviewAspect,sequence:VideoSequence|undefined,timeline:VideoTimeline|undefined){
    return <section className="hv-aspect-monitor" aria-label={nameOf[layout]} key={layout}>
      <div className="hv-aspect-monitor-heading"><strong>{nameOf[layout]}</strong>
        {sequence&&<span>{sequence.width} × {sequence.height}</span>}</div>
      {sequence&&timeline?<>
        <div className="hv-aspect-frame" style={{aspectRatio:`${sequence.width} / ${sequence.height}`,maxWidth:`${42*sequence.width/sequence.height}vh`}}>
          <VideoPreviewCanvas timeline={target?.id===sequence.id&&staged?staged:timeline} width={sequence.width} height={sequence.height}
            fps={sequence.fps} time={Math.floor(Math.min(at,Math.max(0,durationOf(timeline)-1/sequence.fps))*sequence.fps+1e-7)/sequence.fps}
            quality={.5} playing={false} warmPlayback={false} interactive={scrubbing} onError={setError}/>
          {safe&&<i className="hv-aspect-safe" aria-hidden="true" style={{inset:`${sequence.safeInset??12}%`}}/>}
        </div>
        <button type="button" onClick={()=>onOpen(sequence.id,at)}>Open {sequence.name}</button>
      </>:<button type="button" onClick={()=>onCreate(layout)}>Create {nameOf[layout].toLowerCase()} variant</button>}
    </section>;
  }

  return <Dialog open fullWidth maxWidth="lg" onClose={onClose}>
    <DialogTitle>Aspect review</DialogTitle>
    <DialogContent className="hv-finishing-dialog">
      <div className="hv-aspect-review">{renderMonitor('landscape',pair.landscape,widescreen)}{renderMonitor('portrait',pair.portrait,vertical)}</div>
      <div className="hv-aspect-scrub">
        <label className="hv-field">Review time · {at.toFixed(2)} s<input type="range" min={0} max={Math.max(.01,total)} step={1/project.fps} value={at}
          disabled={!total} onPointerDown={()=>setScrubbing(true)} onPointerUp={()=>setScrubbing(false)} onPointerCancel={()=>setScrubbing(false)}
          onLostPointerCapture={()=>setScrubbing(false)} onBlur={()=>setScrubbing(false)} onChange={event=>setTime(event.target.valueAsNumber)}/></label>
        <label><input type="checkbox" checked={safe} onChange={event=>setSafe(event.target.checked)}/> Safe areas</label>
      </div>
      {target&&<>
        <label className="hv-field">Edit sequence<select value={target.id} onChange={event=>{
          setAspect(pair.portrait?.id===event.target.value?'portrait':'landscape');setShotId(undefined);setDraft(undefined);setCaptionTrack('');
        }}>{aspects.flatMap(kind=>pair[kind]?[<option key={kind} value={pair[kind]!.id}>{pair[kind]!.name}</option>]:[])}</select></label>
        <div className="hv-aspect-controls">
          <fieldset><legend>Shot framing</legend>
            <label className="hv-field">Shot<select value={shot?.id??''} onChange={event=>{
              const next=shots.find(item=>item.id===event.target.value);setShotId(next?.id);setDraft(undefined);if(next)setTime(next.start);
            }}>{!shots.length&&<option value="">No footage</option>}{shots.map(item=><option key={item.id} value={item.id}>
              {item.start.toFixed(2)} s · {assetNames.get(item.assetId??'')??'Footage'}
            </option>)}</select></label>
            {frame&&<><div className="hv-field">Fit<StudioSelect label="Shot fit" disabled={locked} value={frame.fit} onChange={fit=>changeFrame({fit})}
              options={[{value:'fit',label:'Fit within canvas'},{value:'fill',label:'Fill canvas'},{value:'stretch',label:'Stretch to canvas'}]}/></div>
            <div className="hv-pair">{([['x','Horizontal',-1,1],['y','Vertical',-1,1],['scale','Scale',.05,8]] as const).map(([key,label,min,max])=>
              <label className="hv-field" key={key}>{label} · {Math.round(frame[key]*100)}%<input type="range" disabled={locked}
                min={min} max={max} step={.005} value={frame[key]} onChange={event=>changeFrame({[key]:event.target.valueAsNumber})}/></label>)}</div></>}
            <div className="hv-inline-actions"><button type="button" disabled={!activeDraft||locked} onClick={()=>{
              if(!activeDraft)return;
              onEdit(target.id,value=>value.clips.includes(activeDraft.shot)?
                applyShotFraming(value,activeDraft.shot.id,activeDraft.base,activeDraft.values):value);setDraft(undefined);
            }}>Apply shot framing</button><button type="button" disabled={!activeDraft} onClick={()=>setDraft(undefined)}>Reset draft</button></div>
          </fieldset>
          <fieldset><legend>Caption styling</legend>
            <label className="hv-field">Track<select value={track?.id??''} onChange={event=>setCaptionTrack(event.target.value)}>
              {!notes.length&&<option value="">No caption tracks</option>}{notes.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
            </select></label>
            <div className="hv-field">Style<StudioSelect label="Caption style" value={captionStyle} onChange={setCaptionStyle}
              options={[{value:'',label:'Keep current style'},...CAPTION_STYLES.map(item=>({value:item.id,label:item.name.replace(' · Caption','')}))]}/></div>
            <div className="hv-field">Placement<StudioSelect label="Caption placement" value={captionHeight} onChange={setCaptionHeight}
              options={[{value:'',label:'Keep current position'},{value:'0.29',label:'Above lower overlays'},
                {value:'0.36',label:'Lower safe area'},{value:'-0.33',label:'Upper safe area'}]}/></div>
            <button type="button" disabled={!track||!!track.locked||!captionStyle&&!captionHeight} onClick={applyCaptions}>Apply to this sequence</button>
          </fieldset>
        </div>
      </>}
      {error&&<Alert severity="error">{error}</Alert>}
    </DialogContent>
    <DialogActions><Button onClick={onClose}>Done</Button></DialogActions>
  </Dialog>;
}
