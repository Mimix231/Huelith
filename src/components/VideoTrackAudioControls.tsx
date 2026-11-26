import {useMemo,useState} from 'react';
import {Button,Dialog,DialogActions,DialogContent,DialogTitle} from '@mui/material';
import {parameterAt,putKey} from '../editor/video/parameter-keys';
import type {TrackDucking,VideoTimeline,VideoTrack} from '../editor/video/timeline';
import VideoKeyframeGraph from './VideoKeyframeGraph';
import VideoEditPreview from './VideoEditPreview';
import {AUDIO_DYNAMICS_LIMITS,DEFAULT_COMPRESSOR,type AudioDynamics} from '../editor/video/audio-dynamics';
import {timelineAudioSources} from '../editor/video/audio-plan';

type Props={track:VideoTrack;timeline:VideoTimeline;head:number;duration:number;fps:number;sources:Record<string,string>;
  onChange:(patch:Partial<VideoTrack>,preview?:boolean)=>void;onCommit:()=>void;onSeek:(time:number)=>void;onClose:()=>void};

export default function VideoTrackAudioControls({track,timeline,head,duration,fps,sources:urls,onChange,onCommit,onSeek,onClose}:Props){
  const [lane,setLane]=useState<'gain'|'pan'>('gain');
  const [audition,setAudition]=useState<'processed'|'bypassed'>('processed');
  const dynamics=track.dynamics;
  const auditionScene=useMemo(()=>({...timeline,tracks:timeline.tracks.map(row=>row.id===track.id?{
    ...row,muted:false,dynamics:{...dynamics,bypass:audition==='bypassed'},
  }:!track.audioSolo&&row.audioSolo?{...row,audioSolo:false}:row)}),[audition,dynamics,timeline,track.id,track.audioSolo]);
  const auditionSources=useMemo(()=>timelineAudioSources(auditionScene).filter(item=>item.trackId===track.id),[auditionScene,track.id]);
  const nextAudio=auditionSources.filter(item=>item.start+item.duration>head).reduce((start,item)=>Math.min(start,Math.max(head,item.start)),Infinity);
  const auditionStart=Number.isFinite(nextAudio)?nextAudio:Math.min(head,...auditionSources.map(item=>item.start));
  const property=lane==='gain'?'gainKeys':'panKeys';
  const keys=track[property]??[];
  const minimum=lane==='gain'?0:-1,maximum=lane==='gain'?2:1;
  const amount=parameterAt(keys,head,track[lane]??(lane==='gain'?1:0));
  const duck=track.ducking;
  const sources=timeline.tracks.filter(row=>row.id!==track.id&&row.kind!=='title');
  const triggerAssets=new Set(timeline.clips.filter(clip=>clip.trackId===duck?.triggerTrackId).map(clip=>clip.assetId));
  const analyzed=timeline.assets.some(asset=>triggerAssets.has(asset.id)&&asset.waveform?.length);
  function setDynamics(patch:Partial<AudioDynamics>){onChange({dynamics:{...dynamics,...patch}});}
  function setDucking(patch:Partial<TrackDucking>){if(duck)onChange({ducking:{...duck,...patch}});}
  return <Dialog open maxWidth="sm" fullWidth onClose={onClose}>
    <DialogTitle>{track.name} audio</DialogTitle>
    <DialogContent>
      <label className="hv-field">Automation<select value={lane} onChange={event=>setLane(event.target.value as typeof lane)}>
        <option value="gain">Track gain</option><option value="pan">Track pan</option>
      </select></label>
      <label className="hv-field">{lane==='gain'?'Gain multiplier':'Pan'}
        <input type="number" min={minimum} max={maximum} step="0.01" key={`${lane}:${head}:${amount}`} defaultValue={amount}
          disabled={track.locked} onBlur={event=>{
            const value=event.currentTarget.valueAsNumber;
            if(!Number.isFinite(value))return;
            const next=Math.max(minimum,Math.min(maximum,value));
            if(next!==amount)onChange(keys.length?{[property]:putKey(keys,head,next,fps)}:{[lane]:next});
          }}/>
      </label>
      <div className="hv-inline-actions">
        <button disabled={track.locked} onClick={()=>onChange({[property]:putKey(keys,head,amount,fps)})}>Set key at playhead</button>
        <button disabled={track.locked||!keys.length} onClick={()=>onChange({[property]:undefined,[lane]:amount})}>Clear lane</button>
      </div>
      {!!keys.length&&!track.locked&&<VideoKeyframeGraph key={lane} points={keys} duration={Math.max(duration,1/fps)}
        fps={fps} min={minimum} max={maximum} onChange={(next,preview)=>onChange({[property]:next},preview)} onCommit={onCommit} onSeek={onSeek}/>}
      <label className="hv-field">Lower this track when<select value={duck?.triggerTrackId??''} disabled={track.locked}
        onChange={event=>onChange({ducking:event.target.value?{...duck,triggerTrackId:event.target.value,
          amount:duck?.amount??.65,attack:duck?.attack??.12,release:duck?.release??.28,
          sensitivity:duck?.sensitivity??.03,minimumGain:duck?.minimumGain??.2}:undefined})}>
        <option value="">Ducking off</option>{sources.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}
      </select></label>
      {duck&&<>
        {!analyzed&&<p role="status">Waiting for waveform analysis on the trigger track.</p>}
        <div className="hv-pair">{([
          ['amount','Reduction',1],['sensitivity','Signal threshold',1],['attack','Attack (s)',10],
          ['release','Release (s)',10],['minimumGain','Minimum gain',1],
        ] as const).map(([key,label,max])=><label key={key} className="hv-field">{label}
          <input type="number" min={0} max={max} step="0.01" key={`${key}:${duck[key]}`} defaultValue={duck[key]} disabled={track.locked}
            onBlur={event=>{const next=event.currentTarget.valueAsNumber;if(Number.isFinite(next)&&next!==duck[key])setDucking({[key]:Math.max(0,Math.min(max,next))});}}/>
        </label>)}</div>
      </>}
      <fieldset className="hv-audio-dynamics">
        <legend>Track processing</legend>
        <label><input type="checkbox" checked={!!dynamics?.bypass} disabled={track.locked}
          onChange={event=>setDynamics({bypass:event.target.checked})}/> Bypass in playback and export</label>
        <div className="hv-pair">
          <label><input type="checkbox" checked={dynamics?.highPassHz!==undefined} disabled={track.locked}
            onChange={event=>setDynamics({highPassHz:event.target.checked?80:undefined})}/> High-pass</label>
          {dynamics?.highPassHz!==undefined&&<DynamicsNumber field="highPassHz" value={dynamics.highPassHz} label="Cutoff (Hz)"
            disabled={track.locked} onChange={highPassHz=>setDynamics({highPassHz})}/>}
        </div>
        <label><input type="checkbox" checked={!!dynamics?.compressor} disabled={track.locked}
          onChange={event=>setDynamics({compressor:event.target.checked?DEFAULT_COMPRESSOR:undefined})}/> Compressor</label>
        {dynamics?.compressor&&<div className="hv-pair">{([
          ['thresholdDb','Threshold (dB)'],['ratio','Ratio'],['attackMs','Attack (ms)'],['releaseMs','Release (ms)'],['makeupDb','Makeup (dB)'],
        ] as const).map(([field,label])=><DynamicsNumber key={field} field={field} label={label} disabled={track.locked}
          value={dynamics.compressor![field]} onChange={value=>setDynamics({compressor:{...dynamics.compressor!,[field]:value}})}/>)}</div>}
        <div className="hv-pair">
          <label><input type="checkbox" checked={dynamics?.limiterDb!==undefined} disabled={track.locked}
            onChange={event=>setDynamics({limiterDb:event.target.checked?-1:undefined})}/> Sample-peak limiter</label>
          {dynamics?.limiterDb!==undefined&&<DynamicsNumber field="limiterDb" label="Ceiling (dBFS)" value={dynamics.limiterDb}
            disabled={track.locked} onChange={limiterDb=>setDynamics({limiterDb})}/>}
        </div>
        <div className="hv-inline-actions" role="group" aria-label="Audition track processing">
          <button type="button" aria-pressed={audition==='processed'} onClick={()=>setAudition('processed')}>A · Processed</button>
          <button type="button" aria-pressed={audition==='bypassed'} onClick={()=>setAudition('bypassed')}>B · Bypassed</button>
        </div>
        <VideoEditPreview key={auditionStart} timeline={auditionScene} sources={urls} trackId={track.id} width={1} height={1} fps={fps} video={false}
          span={{start:auditionStart,end:auditionStart+6}} label="Audition this track"/>
      </fieldset>
    </DialogContent>
    <DialogActions><Button onClick={onClose}>Done</Button></DialogActions>
  </Dialog>;
}

function DynamicsNumber({field,label,value,disabled,onChange}:{field:keyof typeof AUDIO_DYNAMICS_LIMITS;label:string;
  value:number;disabled:boolean;onChange:(value:number)=>void}){
  const [min,max]=AUDIO_DYNAMICS_LIMITS[field];
  return <label className="hv-field">{label}<input key={value} defaultValue={value} type="number" min={min} max={max} step={.1} disabled={disabled}
    onKeyDown={event=>{if(event.key==='Enter')event.currentTarget.blur();}}
    onBlur={event=>{
      const input=event.currentTarget,number=input.valueAsNumber;
      const next=Number.isFinite(number)?Math.max(min,Math.min(max,number)):value;
      input.value=String(next);if(next!==value)onChange(next);
    }}/></label>;
}
