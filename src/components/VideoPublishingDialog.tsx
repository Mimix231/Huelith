import {useMemo, useState} from 'react';
import {Button, Dialog, DialogActions, DialogContent, DialogTitle} from '@mui/material';
import {isNativeMediaDesktop} from '../editor/video/native-media';
import {PUBLISH_FIELDS, PUBLISH_PLATFORMS, publishingChecks, publishingEvidence, publishingPackage, publishingPlatformText, publishingStamp,
  suggestPublishing,type PublishField, type PublishPlatform, type PublishingBrief, type PublishingDraft} from '../editor/video/publishing';
import type {VideoRange, VideoTimeline} from '../editor/video/timeline';
import './VideoPublishingDialog.css';

type Props = {name:string; timeline:VideoTimeline; range?:Pick<VideoRange,'start'|'end'>; initial?:PublishingDraft;
  width:number;height:number;onSave:(draft:PublishingDraft)=>void; onClose:()=>void};

export default function VideoPublishingDialog({name,timeline,range,initial,width,height,onSave,onClose}:Props) {
  const [draft,setDraft] = useState<PublishingDraft>(()=>initial ?? {brief:{language:'en',topic:'',audience:'',notes:'',keywords:''},
    fields:{},platform:height>width?'shorts':'youtube'});
  const platform=draft.platform??'youtube';
  const fields:readonly PublishField[]=PUBLISH_PLATFORMS[platform].fields;
  const [activeField,setField] = useState<PublishField>('titles');
  const field=fields.includes(activeField)?activeField:fields[0];
  const [notice,setNotice] = useState('');
  const [error,setError] = useState('');
  const [saving,setSaving] = useState(false);
  const evidence = useMemo(()=>publishingEvidence(timeline,draft.range),[timeline,draft.range]);
  const checks = useMemo(()=>publishingChecks(draft,name,evidence),[draft,name,evidence]);
  const suggestions=useMemo(()=>suggestPublishing(name,draft.brief,evidence),[name,draft.brief,evidence]);
  const platformText=publishingPlatformText(draft);
  const hasContent = Object.values(draft.fields).some(value=>value.trim());
  const canExport = hasContent && !checks.some(item=>item.blocking);
  const editBrief = (patch:Partial<PublishingBrief>)=>setDraft(current=>({...current,brief:{...current.brief,...patch}}));
  const editField = (value:string)=>setDraft(current=>({...current,fields:{...current.fields,[field]:value}}));

  function fillEmpty() {
    setDraft(current=>({...current,fields:{...suggestions,...Object.fromEntries(Object.entries(current.fields).filter(([,value])=>value.trim()))}}));
    setNotice('Empty fields filled.');
    setError('');
  }

  async function copy(text:string,label:string) {
    try {
      await navigator.clipboard.writeText(text);
      setNotice(`${label} copied.`);
      setError('');
    } catch (reason) {setError(`Could not copy the field. ${String(reason)}`);}
  }

  async function exportPackage(format:'txt'|'json') {
    if (!canExport || saving) return;
    setSaving(true);
    setError('');
    try {
      const filename = (name.replace(/[<>:"/\\|?*\u0000-\u001f]+/g,'_').trim().slice(0,110) || 'Video') + '-publishing.' + format;
      const contents = publishingPackage(name,draft,format);
      if (isNativeMediaDesktop()) {
        const [{save},{writeFile}] = await Promise.all([import('@tauri-apps/plugin-dialog'),import('@tauri-apps/plugin-fs')]);
        const path = await save({title:'Save publishing package',defaultPath:filename,filters:[{name:'Publishing package',extensions:[format]}]});
        if (!path) return;
        await writeFile(path,new TextEncoder().encode(contents));
      } else {
        const url = URL.createObjectURL(new Blob([contents],{type:format==='json'?'application/json':'text/plain;charset=utf-8'}));
        const link = document.createElement('a');
        link.download = filename;
        link.href = url;
        link.click();
        setTimeout(()=>URL.revokeObjectURL(url),1000);
      }
      setNotice('Publishing package saved.');
    } catch (reason) {setError(`Could not save the publishing package. ${String(reason)}`);}
    finally {setSaving(false);}
  }

  function addTag(term:string){
    const tags=(draft.fields.tags??'').split(/[,;\n]/).map(value=>value.trim()).filter(Boolean);
    if(tags.some(tag=>tag.toLowerCase()===term.toLowerCase())){setNotice('That tag is already in your draft.');return;}
    const next=[...tags,term].join(', ');
    if(tags.length>=15||next.length>500){setError('The tag list is full. Remove a tag before adding another.');return;}
    setDraft(current=>({...current,fields:{...current.fields,tags:next}}));
    setNotice(`Added tag: ${term}`);setError('');
  }

  return <Dialog open fullWidth maxWidth="lg" aria-labelledby="hv-publishing-title" onClose={()=>{if(!saving)onClose();}}>
    <DialogTitle id="hv-publishing-title">Publishing <span className="hv-publishing-badge">SEO WORKSPACE</span></DialogTitle>
    <DialogContent>
      <p className="hv-publishing-intro">Draft search keywords and upload copy from text actually in your edit. Runs locally; it does not estimate search volume or publish for you.</p>
      <nav className="hv-publishing-platforms" aria-label="Publishing platform">
        {(Object.keys(PUBLISH_PLATFORMS) as PublishPlatform[]).map(id=><button type="button" key={id}
          aria-pressed={id===platform} onClick={()=>{setDraft(current=>({...current,platform:id}));setField(PUBLISH_PLATFORMS[id].fields[0]);}}>
          {PUBLISH_PLATFORMS[id].label}</button>)}
      </nav>
      {platform!=='youtube'&&width>=height&&<p className="hv-publishing-tip">This sequence is {width} × {height}. Use the monitor's aspect menu to create a 9:16 copy for vertical delivery.</p>}
      <div className="hv-publishing-layout">
        <section aria-label="Publishing brief" className="hv-publishing-brief">
          <h3>Brief and evidence</h3>
          <label className="hv-field">Draft language<select value={draft.brief.language} onChange={event=>editBrief({language:event.target.value as PublishingBrief['language']})}>
            <option value="en">English</option><option value="nl">Nederlands</option>
          </select></label>
          <label className="hv-field">Topic<input value={draft.brief.topic} placeholder={name} maxLength={240} onChange={event=>editBrief({topic:event.target.value})}/></label>
          <label className="hv-field">Audience<input value={draft.brief.audience} maxLength={240} onChange={event=>editBrief({audience:event.target.value})}/></label>
          <label className="hv-field">Details about the video<textarea rows={4} value={draft.brief.notes} maxLength={5000} onChange={event=>editBrief({notes:event.target.value})}/></label>
          <label className="hv-field">Keywords<input value={draft.brief.keywords} placeholder="Separate terms with commas" maxLength={1000} onChange={event=>editBrief({keywords:event.target.value})}/></label>
          <label className="hv-field">Use timeline evidence from<select value={draft.range?'marked':'timeline'} onChange={event=>{
            const next=event.target.value==='marked'?range??draft.range:undefined;
            setDraft(current=>({...current,range:next}));
          }}>
            <option value="timeline">Full timeline</option>{(range||draft.range)&&<option value="marked">{range?'Marked In/Out':'Saved drafting range'}</option>}
          </select></label>
          <small>{evidence.overlays.length} title overlays · {evidence.cues.length} caption cues · {evidence.markers.length} named markers</small>
          <div className="hv-inline-actions"><button onClick={fillEmpty}>{hasContent?'Fill empty fields':'Generate draft'}</button></div>
          <details className="hv-publishing-checks" open>
            <summary>Keyword evidence ({evidence.phrases.length})</summary>
            <ul className="hv-publishing-evidence">{evidence.phrases.slice(0,12).map(item=><li key={item.text}>
              <button type="button" onClick={()=>addTag(item.text)} aria-label={`Add tag ${item.text}`}>+ {item.text}</button>
              <small title={item.example.text}>{item.source} · {publishingStamp(item.example.time)}</small>
            </li>)}</ul>
            {!evidence.phrases.length&&<small>Add a title overlay or describe the clip in the brief to get relevant suggestions.</small>}
          </details>
        </section>
        <section aria-label="Metadata draft" className="hv-publishing-draft">
          <h3>{PUBLISH_PLATFORMS[platform].label} draft</h3>
          <label className="hv-field">Section<select value={field} onChange={event=>setField(event.target.value as PublishField)}>
            {fields.map(key=><option key={key} value={key}>{PUBLISH_FIELDS[key]}</option>)}
          </select></label>
          <label className="hv-field">{PUBLISH_FIELDS[field]}
            <textarea rows={8} value={draft.fields[field]??''} maxLength={12000} onChange={event=>editField(event.target.value)}/>
          </label>
          <small>{(draft.fields[field]??'').length.toLocaleString()} characters{field==='tags'?' / 500':field==='shortsTitle'?' / 100':''}</small>
          <div className="hv-inline-actions">
            <button onClick={()=>{editField(suggestions[field]);setNotice(`${PUBLISH_FIELDS[field]} regenerated.`);setError('');}}>Regenerate section</button>
            <button disabled={!draft.fields[field]?.trim()} onClick={()=>void copy(draft.fields[field]??'',PUBLISH_FIELDS[field])}>Copy section</button>
            <button disabled={!platformText} onClick={()=>void copy(platformText,`${PUBLISH_PLATFORMS[platform].label} draft`)}>Copy platform draft</button>
          </div>
          {platformText&&<details className="hv-publishing-checks"><summary>Preview platform copy</summary><pre className="hv-publishing-copy">{platformText}</pre></details>}
          <details className="hv-publishing-checks" open>
            <summary>Review draft {checks.length ? `(${checks.length})` : '✓'}</summary>
            {checks.length>0&&<ul>{checks.map(item=><li key={item.label} data-blocking={item.blocking||undefined}>
              <strong>{item.label}</strong> {item.detail}
            </li>)}</ul>}
            <small>Check that the thumbnail subject is clear, the text reads at small sizes, and the image represents the edit.</small>
          </details>
        </section>
      </div>
      <p className="hv-publishing-status" role={error?'alert':'status'}>{error||notice}</p>
    </DialogContent>
    <DialogActions>
      <Button disabled={!canExport||saving} onClick={()=>void exportPackage('txt')}>Save TXT</Button>
      <Button disabled={!canExport||saving} onClick={()=>void exportPackage('json')}>Save JSON</Button>
      <Button disabled={saving} onClick={onClose}>Cancel</Button>
      <Button disabled={saving} variant="contained" onClick={()=>onSave(draft)}>Save draft</Button>
    </DialogActions>
  </Dialog>;
}
