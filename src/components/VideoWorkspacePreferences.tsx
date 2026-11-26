import {useState} from 'react';
import {Button,Dialog,DialogActions,DialogContent,DialogTitle} from '@mui/material';
import {DEFAULT_STUDIO_LAYOUT,validStudioKey,VIDEO_COMMANDS,VIDEO_LAYOUTS,type StudioCommand,type StudioPreferences} from '../editor/video/workspace-preferences';

export type WorkspaceAction={id:string;label:string;run:()=>void;disabled?:boolean;keywords?:string};

export default function VideoWorkspacePreferences({commands,value,actions=[],onChange,onRun,onClose,onMonitor,onLayout}:{
  commands:boolean;value:StudioPreferences;onChange:(value:StudioPreferences)=>void;onRun:(id:StudioCommand)=>void;
  actions?:WorkspaceAction[];onClose:()=>void;onMonitor?:()=>void;onLayout?:(mode:StudioPreferences['layout']['mode'])=>void;
}){
  const [search,setSearch]=useState(''),[name,setName]=useState(''),[error,setError]=useState('');
  const layout=value.layout;
  const matches=(label:string)=>search.trim().toLowerCase().split(/\s+/).every(word=>label.toLowerCase().includes(word));
  const shortcuts=commands?VIDEO_COMMANDS.filter(([,label])=>matches(label)):[];
  const results=commands?actions.filter(action=>matches(`${action.label} ${action.keywords??''}`)):[];
  function runFirst(){
    const action=results.find(item=>!item.disabled);
    if(action){onClose();action.run();}
    else if(shortcuts[0])onRun(shortcuts[0][0]);
  }
  return <Dialog open maxWidth="sm" fullWidth onClose={onClose}>
    <DialogTitle>{commands?'Editing commands':'Workspace layout'}</DialogTitle>
    <DialogContent className="hv-editorial">
      {commands?<><label className="hv-field">Find command<input autoFocus type="search" value={search} onChange={event=>setSearch(event.target.value)}
        onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();runFirst();}}}/></label>
        {results.map(action=><div className="hv-mixer-channel" key={action.id}>
          <button disabled={action.disabled} onClick={()=>{onClose();action.run();}}>{action.label}</button>
        </div>)}
        {shortcuts.map(([id,label])=>
          <div className="hv-mixer-channel" key={id}>
            <span>{label}</span><button onClick={()=>onRun(id)}>Run</button>
            <input aria-label={'Shortcut for '+label} readOnly value={value.keys[id].replace(/^Key|^Digit/,'')} onKeyDown={event=>{
              if(event.key==='Tab'||event.key==='Escape')return;
              event.preventDefault();
              if(event.ctrlKey||event.metaKey||event.altKey||event.shiftKey||!validStudioKey(event.code)){setError('Use an unmodified letter, number or punctuation key.');return;}
              if(VIDEO_COMMANDS.some(([other])=>id!==other&&value.keys[other]===event.code)){setError('That key already has an editing command.');return;}
              setError('');onChange({...value,keys:{...value.keys,[id]:event.code}});
            }}/><small>Press a key</small>
          </div>)}
        {!results.length&&!shortcuts.length&&<p role="status">No commands match.</p>}
      </>:<>
        <div className="hv-inline-actions" role="group" aria-label="Editing layouts">
          {VIDEO_LAYOUTS.map(preset=><button key={preset.name} aria-pressed={layout.mode===preset.layout.mode}
            onClick={()=>{onChange({...value,layout:{...preset.layout}});onLayout?.(preset.layout.mode);}}>{preset.name}</button>)}
        </div>
        {([['library','Library width',175,720],['inspector','Inspector width',180,600],['timeline','Timeline height',180,700]] as const).map(([key,label,min,max])=>
          <label className="hv-field" key={key}>{label} · {Math.round(layout[key])} px<input type="range" min={min} max={max} value={layout[key]}
            onChange={event=>onChange({...value,layout:{...layout,[key]:event.target.valueAsNumber}})}/></label>)}
        <div className="hv-inline-actions"><button aria-pressed={layout.swap} onClick={()=>onChange({...value,layout:{...layout,swap:!layout.swap}})}>Swap side panels</button>
          <button onClick={()=>onChange({...value,layout:DEFAULT_STUDIO_LAYOUT})}>Reset layout</button>
          {onMonitor&&<button onClick={onMonitor}>Open second monitor player</button>}</div>
        <label className="hv-field">Preview proxy cache limit
          <select value={value.proxyLimitMb} onChange={event=>onChange({...value,proxyLimitMb:Number(event.target.value)})}>
            {[256,512,1024,2048,4096,8192,16384,32768].map(mb=><option key={mb} value={mb}>{mb<1024?mb+' MiB':mb/1024+' GiB'}</option>)}
          </select>
          <small>Cached proxies reopen with the source. Exports use full-resolution media.</small>
        </label>
        <div className="hv-inline-actions"><input aria-label="Layout preset name" value={name} maxLength={42} onChange={event=>setName(event.target.value)}/>
          <button disabled={!name.trim()||value.presets.length>=12&&!value.presets.some(item=>item.name===name.trim())} onClick={()=>{
            const key=name.trim();onChange({...value,presets:[...value.presets.filter(item=>item.name!==key),{name:key,layout}]});setName('');
          }}>Save layout</button></div>
        {value.presets.map(preset=><div className="hv-inline-actions" key={preset.name}><button onClick={()=>{onChange({...value,layout:preset.layout});onLayout?.(preset.layout.mode);}}>{preset.name}</button>
          <button aria-label={'Remove layout '+preset.name} onClick={()=>onChange({...value,presets:value.presets.filter(item=>item!==preset)})}>×</button></div>)}
      </>}
      {error&&<p role="alert">{error}</p>}
    </DialogContent><DialogActions><Button onClick={onClose}>Close</Button></DialogActions>
  </Dialog>;
}
