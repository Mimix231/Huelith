import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';

/** Round 20 docked panel sizes are local UI preferences, not project audio data.
 * Drags are pointer-captured globally so releasing outside a narrow splitter works.
 */
export type MusicPanelLayout = { browser: number; inspector: number; arrange: number; piano: number; mixer: number };
export const DEFAULT_MUSIC_LAYOUT: MusicPanelLayout = { browser: 240, inspector: 275, arrange: 30, piano: 52, mixer: 18 };
const cap = (n: number, low: number, high: number) => Math.min(Math.max(n,low),high);
export function sanitizeMusicPanelLayout(value: unknown): MusicPanelLayout {
  const src = value && typeof value === 'object' ? value as Partial<Record<keyof MusicPanelLayout,unknown>> : {};
  const valid = (key: keyof MusicPanelLayout, minimum: number, maximum: number) =>
    typeof src[key] === 'number' && Number.isFinite(src[key]) ? cap(src[key],minimum,maximum) : DEFAULT_MUSIC_LAYOUT[key];
  const arrange=valid('arrange',18,64),piano=valid('piano',18,64),mixer=valid('mixer',18,64);
  // Allocate only the flexible 46% after giving all three panes 18%.
  // Dividing raw weights by their sum could inadvertently shrink one pane
  // below its accessible resizing minimum.
  const extra=[arrange-18,piano-18,mixer-18],sum=extra.reduce((a,b)=>a+b,0);
  const flex=(index:number)=>sum>0?18+46*extra[index]/sum:100/3;
  return { browser:valid('browser',175,540), inspector:valid('inspector',205,540),
    arrange:flex(0), piano:flex(1), mixer:flex(2) };
}
function load(projectId:string):MusicPanelLayout {
  try {return sanitizeMusicPanelLayout(JSON.parse(localStorage.getItem(`huelith-music-splitters:${projectId}`)??'null'));}
  catch {return {...DEFAULT_MUSIC_LAYOUT};}
}
type Drag={axis:'x'|'y';which:'browser'|'inspector'|'arrange'|'piano'|'arrange-mixer';at:number;origin:MusicPanelLayout;rootSize:number};
export function useMusicPanelLayout(projectId:string,rootRef:RefObject<HTMLDivElement|null>,centerRef:RefObject<HTMLElement|null>) {
  const [stored,setStored]=useState<{id:string;layout:MusicPanelLayout}>(()=>({id:projectId,layout:load(projectId)}));
  const layout=stored.id===projectId?stored.layout:load(projectId);
  const setLayout=useCallback((next:MusicPanelLayout|((before:MusicPanelLayout)=>MusicPanelLayout))=>{
    setStored(previous=>{
      const before=previous.id===projectId?previous.layout:load(projectId);
      return {id:projectId,layout:typeof next==='function'?next(before):next};
    });
  },[projectId]);
  const drag=useRef<Drag|null>(null);
  useEffect(()=>{
    if(stored.id!==projectId)return; // Never write a previous song's layout under a new project ID.
    try{localStorage.setItem(`huelith-music-splitters:${projectId}`,JSON.stringify(stored.layout));}
    catch{/* layout remains usable */}
  },[projectId,stored]);
  const resize=useCallback((d:Drag,change:number)=>{
    if(d.axis==='x'){
      const key=d.which as 'browser'|'inspector';
      const sign=key==='browser'?1:-1;
      const other=key==='browser'?d.origin.inspector:d.origin.browser;
      const minimum=key==='browser'?175:205;
      const available=Math.max(minimum,d.rootSize-other-280);
      setLayout(prev=>({...prev,[key]:cap(d.origin[key]+change*sign,minimum,Math.min(540,available))}));
      return;
    }
    const percent=(change/Math.max(1,d.rootSize))*100;
    const first=d.which==='piano'?'piano':'arrange';
    const second=d.which==='arrange'?'piano':'mixer';
    const lower=18-d.origin[first],upper=d.origin[second]-18;
    const delta=cap(percent,lower,upper);
    setLayout(prev=>({...prev,[first]:d.origin[first]+delta,[second]:d.origin[second]-delta}));
  },[setLayout]);
  useEffect(()=>{
    const onMove=(event:globalThis.PointerEvent)=>{const current=drag.current;if(current)resize(current,(current.axis==='x'?event.clientX:event.clientY)-current.at);};
    const end=()=>{drag.current=null;document.body.classList.remove('hm20-resizing-panels','hm20-resizing-vertical');};
    window.addEventListener('pointermove',onMove);window.addEventListener('pointerup',end);window.addEventListener('pointercancel',end);
    return ()=>{end();window.removeEventListener('pointermove',onMove);window.removeEventListener('pointerup',end);window.removeEventListener('pointercancel',end);};
  },[resize]);
  const beginSide=useCallback((which:'browser'|'inspector',event:ReactPointerEvent<HTMLElement>)=>{
    if(event.button!==0)return;
    const width=rootRef.current?.getBoundingClientRect().width??1300;
    drag.current={axis:'x',which,origin:layout,at:event.clientX,rootSize:width};
    event.preventDefault();event.stopPropagation();document.body.classList.add('hm20-resizing-panels');
  },[layout,rootRef]);
  const beginStack=useCallback((which:'arrange'|'piano'|'arrange-mixer',event:ReactPointerEvent<HTMLElement>)=>{
    if(event.button!==0)return;
    const height=centerRef.current?.getBoundingClientRect().height??700;
    drag.current={axis:'y',which,origin:layout,at:event.clientY,rootSize:height};
    event.preventDefault();event.stopPropagation();document.body.classList.add('hm20-resizing-panels','hm20-resizing-vertical');
  },[layout,centerRef]);
  const adjustSide=useCallback((which:'browser'|'inspector',change:number)=>{
    const width=rootRef.current?.getBoundingClientRect().width??1300;
    resize({axis:'x',which,origin:layout,at:0,rootSize:width},which==='browser'?change:-change);
  },[layout,resize,rootRef]);
  const adjustStack=useCallback((which:'arrange'|'piano'|'arrange-mixer',change:number)=>{
    const height=centerRef.current?.getBoundingClientRect().height??700;
    resize({axis:'y',which,origin:layout,at:0,rootSize:height},height*change/100);
  },[layout,resize,centerRef]);
  const reset=()=>setLayout({...DEFAULT_MUSIC_LAYOUT});
  const cssStyle={
    '--hm20-browser-width':`${layout.browser}px`,
    '--hm20-inspector-width':`${layout.inspector}px`,
    '--hm20-arrange-flex':layout.arrange,
    '--hm20-piano-flex':layout.piano,
    '--hm20-mixer-flex':layout.mixer,
  } as CSSProperties;
  return {layout,cssStyle,beginSide,beginStack,adjustSide,adjustStack,reset};
}
