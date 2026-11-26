import {useEffect,useRef,useState,type ReactNode,type PointerEvent as ReactPointerEvent} from 'react';
import {Add,Equalizer,SwapVert,DeleteOutline,Tune} from '@mui/icons-material';
import {DEFAULT_AUX,DEFAULT_MASTERING,type MusicAuxSettings,type MusicEffectParameterKey,type MusicInsertType,type MusicMasterSettings,type MusicTrack,type MusicTrackEffect} from '../../editor/music/project';
import {EFFECT_CONTROL_SPECS,effectParameter,effectSummary,setEffectParameter} from '../../editor/music/effect-controls';

type ProcessorTab='inserts'|'aux'|'master';
type Props={projectId:string;track:MusicTrack|null;mastering:MusicMasterSettings;aux:MusicAuxSettings;
  onTrack:(patch:Partial<MusicTrack>)=>void;onMaster:(next:MusicMasterSettings)=>void;onAux:(next:MusicAuxSettings)=>void;
  onGestureStart?:(id:string)=>void;onGestureEnd?:()=>void};
const ALL_EFFECTS:readonly MusicInsertType[]=['eq','compressor','reverb','chorus','delay','limiter'];
const NAMES:Record<MusicInsertType,string>={eq:'Three-band EQ',compressor:'Compressor',reverb:'Reverb',chorus:'Chorus',delay:'Delay',limiter:'Limiter'};
const bounded=(value:number,min:number,max:number)=>Math.max(min,Math.min(max,value));
const storageKey=(id:string)=>`huelith-music-mixer-width:${id}`;
export default function MixerProcessingPanel({projectId,track,mastering,aux,onTrack,onMaster,onAux,onGestureStart,onGestureEnd}:Props){
  const [tab,setTab]=useState<ProcessorTab>('inserts');
  const [expanded,setExpanded]=useState<string>('');
  const [newEffect,setNewEffect]=useState<MusicInsertType>('eq');
  const [width,setWidth]=useState(()=>{
    try{const saved=Number(localStorage.getItem(storageKey(projectId)));return saved>=280&&saved<=600?saved:350;}catch{return 350;}
  });
  const drag=useRef<{fromX:number;fromWidth:number}|null>(null);
  const widthRef=useRef(width);widthRef.current=width;
  useEffect(()=>{
    try{const saved=Number(localStorage.getItem(storageKey(projectId)));setWidth(saved>=280&&saved<=600?saved:350);}catch{setWidth(350);}
  },[projectId]);
  const resize=(event:ReactPointerEvent<HTMLElement>)=>{
    if(event.button!==0)return;
    event.preventDefault();drag.current={fromX:event.clientX,fromWidth:width};
    try{event.currentTarget.setPointerCapture(event.pointerId);}catch{/*not supported*/}
  };
  const move=(event:ReactPointerEvent<HTMLElement>)=>{
    if(!drag.current)return;
    const next=bounded(drag.current.fromWidth+drag.current.fromX-event.clientX,280,600);
    widthRef.current=next;setWidth(next);
  };
  const finish=(event:ReactPointerEvent<HTMLElement>)=>{
    if(!drag.current)return;drag.current=null;
    try{localStorage.setItem(storageKey(projectId),String(widthRef.current));}catch{/*private browsing*/}
    try{if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);}catch{/*released*/}
  };
  const editEffect=(id:string,apply:(fx:MusicTrackEffect)=>MusicTrackEffect)=>{
    if(!track)return;
    onTrack({effects:track.effects.map(effect=>effect.id===id?apply(effect):effect)});
  };
  const moveEffect=(index:number,step:number)=>{
    if(!track)return;
    const target=index+step;if(target<0||target>=track.effects.length)return;
    const next=track.effects.slice();[next[index],next[target]]=[next[target],next[index]];
    onTrack({effects:next});
  };
  const addEffect=()=>{
    if(!track||track.effects.length>=32)return;
    const id=crypto.randomUUID();onTrack({effects:[...track.effects,{id,type:newEffect,enabled:true}]});setExpanded(id);
  };
  const mixSlider=(label:string,value:number,min:number,max:number,step:number,unit:string,change:(v:number)=>void)=>
    <label className="hm22-control"><span>{label}</span><input aria-label={label} type="range" min={min} max={max} step={step} value={value}
      onPointerDown={()=>onGestureStart?.(label)} onPointerUp={onGestureEnd} onPointerCancel={onGestureEnd}
      onKeyDown={event=>{if(event.key.startsWith('Arrow'))onGestureStart?.(label);}} onKeyUp={onGestureEnd} onBlur={onGestureEnd}
      onChange={event=>change(Number(event.target.value))}/><output>{value.toFixed(step>=1?0:step>=.1?1:2)}{unit?` ${unit}`:''}</output></label>;
  const meterControls=(caption:string,value:ReactNode)=> <div className="hm22-param-heading"><strong>{caption}</strong>{value}</div>;
  return <aside className="hm22-processor" style={{width}} aria-label="Mixer processing controls">
    <div className="hm22-processor-resize" role="separator" tabIndex={0} aria-label="Resize mixer effects panel" aria-orientation="vertical"
      onPointerDown={resize} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish}
      onKeyDown={event=>{if(event.key==='ArrowLeft'||event.key==='ArrowRight'){
        event.preventDefault();const next=bounded(width+(event.key==='ArrowLeft'?16:-16),280,600);
        setWidth(next);try{localStorage.setItem(storageKey(projectId),String(next));}catch{/*private*/}
      }}}><span/></div>
    <div className="hm22-processor-tabs" role="tablist" aria-label="Mixer processing views">
      {(['inserts','aux','master'] as const).map(next=><button key={next} role="tab" aria-selected={next===tab} className={next===tab?'hm22-tab-active':''} onClick={()=>setTab(next)}>{next==='inserts'?'Inserts':next==='aux'?'Aux buses':'Master'}</button>)}
    </div>
    <div className="hm22-processor-scroll">
      {tab==='inserts'&&<>
        <div className="hm22-processor-heading"><div><span>Track processor</span><h3>{track?.name??'Select a track'}</h3></div><Tune fontSize="small"/></div>
        {track ? <>
          <div className="hm22-rack-list">{track.effects.map((effect,index)=>{
            const open=expanded===effect.id;
            return <section key={effect.id} className={`hm22-effect-card ${effect.enabled?'':'hm22-effect-disabled'}`}>
              <div className="hm22-effect-top">
                <button className="hm22-effect-expand" aria-expanded={open} title={`Edit ${NAMES[effect.type]}`} onClick={()=>setExpanded(open?'':effect.id)}>
                  <Equalizer fontSize="small"/><span><strong>{NAMES[effect.type]}</strong><small>{effectSummary(effect)}</small></span></button>
                <label className="hm22-bypass"><input aria-label={`Enable ${NAMES[effect.type]}`} type="checkbox" checked={effect.enabled} onChange={event=>editEffect(effect.id,fx=>({...fx,enabled:event.target.checked}))}/><span>On</span></label>
              </div>
              <div className="hm22-effect-order"><button aria-label={`Move ${NAMES[effect.type]} up`} disabled={index===0} onClick={()=>moveEffect(index,-1)}>↑</button>
                <button aria-label={`Move ${NAMES[effect.type]} down`} disabled={index===track.effects.length-1} onClick={()=>moveEffect(index,1)}>↓</button>
                <span>Insert {index+1}</span><button aria-label={`Remove ${NAMES[effect.type]}`} title="Remove effect" onClick={()=>onTrack({effects:track.effects.filter(item=>item.id!==effect.id)})}><DeleteOutline fontSize="small"/></button></div>
              {open&&<div className="hm22-effect-controls">
                {EFFECT_CONTROL_SPECS[effect.type].map(spec=>mixSlider(`${NAMES[effect.type]} ${spec.label}`,effectParameter(effect,spec.key),spec.min,spec.max,spec.step,spec.unit,
                  value=>editEffect(effect.id,fx=>setEffectParameter(fx,spec.key as MusicEffectParameterKey,value))))}
                <button className="hm22-reset-button" aria-label={`Reset ${NAMES[effect.type]} parameters`}
                  onClick={()=>editEffect(effect.id,fx=>({...fx,params:undefined}))}>Reset this effect</button>
                {effect.type==='eq'&&<div className="hm22-eq-curve" role="img" aria-label="Approximate EQ gain shape">
                  <svg viewBox="0 0 300 100" preserveAspectRatio="none"><path d="M0 50 H300" stroke="#68728c" strokeDasharray="4 3"/>
                    <path d={Array.from({length:61},(_,i)=>{
                      const x=i*5;const freq=40*Math.pow(500,i/60);
                      const lo=1/(1+Math.pow(freq/180,2));const hi=1/(1+Math.pow(6200/freq,2));
                      const mid=Math.exp(-Math.pow(Math.log(freq/effectParameter(effect,'midHz'))*effectParameter(effect,'midQ'),2)*1.8);
                      const gain=effectParameter(effect,'lowDb')*lo+effectParameter(effect,'midDb')*mid+effectParameter(effect,'highDb')*hi;
                      return `${i?'L':'M'} ${x} ${bounded(50-gain*2.2,5,95).toFixed(1)}`;
                    }).join(' ')} stroke="#c9a2ff" strokeWidth="2.6" fill="none"/>
                  </svg><small>Approximate EQ response · 40 Hz — 20 kHz</small></div>}
              </div>}
            </section>;
          })}</div>
          {track.effects.length===0&&<p className="hm22-hint">No insert effects. Choose one below.</p>}
          {meterControls('Add processor',<SwapVert fontSize="small"/>)}
          <div className="hm22-effect-add"><select aria-label="Choose insert effect" value={newEffect} onChange={event=>setNewEffect(event.target.value as MusicInsertType)}>{ALL_EFFECTS.map(type=><option key={type} value={type}>{NAMES[type]}</option>)}</select>
            <button onClick={addEffect} disabled={track.effects.length>=32}><Add fontSize="small"/> Add</button></div>
          <section className="hm22-bus-card"><h4>Channel routing</h4>
            <label className="hm22-routing-output">Output <select aria-label="Track mixer output" value={track.output}
              onChange={event=>onTrack({output:event.target.value as MusicTrack['output']})}>
                <option value="master">Master</option><option value="bus-a">Aux A (reverb only)</option><option value="bus-b">Aux B (echo only)</option>
              </select></label>
            {mixSlider('Track Send A',track.sendA,-36,6,.5,'dB',value=>onTrack({sendA:value}))}
            {mixSlider('Track Send B',track.sendB,-36,6,.5,'dB',value=>onTrack({sendB:value}))}
          </section>
          <p className="hm22-hint">Drag-safe: parameter changes update the active audio graph. Reordering effects rebuilds the insert chain.</p>
        </> : <p className="hm22-hint">Choose a mixer channel to edit its inserts.</p>}
      </>}
      {tab==='aux'&&<>
        <div className="hm22-processor-heading"><div><span>Send processors</span><h3>Aux buses</h3></div><Equalizer fontSize="small"/></div>
        <div className="hm22-reset-row"><button onClick={()=>onAux({...DEFAULT_AUX})}>Reset aux sends</button></div>
        <section className="hm22-bus-card"><h4>Aux A · Reverb</h4><p>100% wet return. Tracks retain their dry signal when sent to this bus.</p>
          {mixSlider('Aux A reverb return',aux.reverbWet,0,1,.01,'',value=>onAux({...aux,reverbWet:value}))}
          {mixSlider('Aux A reverb decay',aux.reverbSeconds,.25,4,.25,'s',value=>onAux({...aux,reverbSeconds:value}))}</section>
        <section className="hm22-bus-card"><h4>Aux B · Delay</h4><p>Tempo-independent echo with bounded feedback.</p>
          {mixSlider('Aux B delay return',aux.delayWet,0,1,.01,'',value=>onAux({...aux,delayWet:value}))}
          {mixSlider('Aux B delay time',aux.delayMs,30,1200,10,'ms',value=>onAux({...aux,delayMs:value}))}
          {mixSlider('Aux B feedback',aux.delayFeedback,0,.78,.01,'',value=>onAux({...aux,delayFeedback:value}))}</section>
        <p className="hm22-hint">Use each channel's Send A / Send B controls in the track Inspector to route audio into these buses.</p>
      </>}
      {tab==='master'&&<>
        <div className="hm22-processor-heading"><div><span>Final output</span><h3>Mastering</h3></div><Equalizer fontSize="small"/></div>
        <div className="hm22-reset-row"><button onClick={()=>onMaster({...DEFAULT_MASTERING})}>Reset mastering</button></div>
        <section className="hm22-bus-card"><h4>Master signal</h4>
          {mixSlider('Master input trim',mastering.inputDb,-24,24,.5,'dB',value=>onMaster({...mastering,inputDb:value}))}
          {mixSlider('Master output trim',mastering.outputDb,-24,12,.5,'dB',value=>onMaster({...mastering,outputDb:value}))}
          <label className="hm22-master-toggle"><input type="checkbox" checked={mastering.limiterEnabled} onChange={event=>onMaster({...mastering,limiterEnabled:event.target.checked})}/>Master limiter</label>
          {mixSlider('Master limiter threshold',mastering.thresholdDb,-18,0,.5,'dB',value=>onMaster({...mastering,thresholdDb:value}))}
          <p>Output trim follows the limiter. Excessive positive trim can still cause clipping.</p>
        </section>
        <section className="hm22-bus-card"><h4>Offline WAV mastering</h4>
          <label className="hm22-master-toggle"><input type="checkbox" checked={mastering.normalizeWav} onChange={event=>onMaster({...mastering,normalizeWav:event.target.checked})}/>Peak-normalize exported WAV</label>
          {mixSlider('Target WAV peak',mastering.targetPeakDb,-12,-.1,.1,'dBFS',value=>onMaster({...mastering,targetPeakDb:value}))}
          <p>Optional post-render peak normalization uses sample peaks, not LUFS or true peak.</p>
        </section>
      </>}
    </div>
  </aside>;
}
