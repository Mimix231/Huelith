import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from 'react';
import type { RasterLayer } from '../editor/types';
import {resolveCutoutHistory,cutoutBounds,cutoutHandles,cutoutShapeHit,resizeCutout,translateCutout,insertCutoutNode,drawCutoutEditHandles,
 type CutoutShape,type CutoutHistoryEntry} from '../editor/cutout-edit';
import './CutoutWorkspace.css';
import {runBirefnetCutout} from '../editor/effects/birefnet-cutout';
import {matteToRgba} from '../editor/effects/birefnet-matte';
import type {NormalizedBox} from '../editor/subject-segmentation';
import {initializeFullCutoutMask} from '../editor/cutout-manual';
import {drawMattedCutout,refineDetectedMatte,refineMatte} from '../editor/cutout-matting';

type MaskTool = CutoutShape['tool'] | 'edit' | 'hand';
type MaskView = 'source' | 'original' | 'mask' | 'preview';
type P = { x: number; y: number };
type Command = { tool: MaskTool | 'clear'; operation: 'keep' | 'remove'; size: number; points: P[] };
const TOOLS: ReadonlyArray<[MaskTool, string, string]> = [
  ['edit','◇','Edit mask shapes'], ['keep','✎','Keep brush'], ['remove','⊖','Remove brush'], ['eraser','⌫','Erase selection'],
  ['line','╱','Line'], ['lasso','〰','Freehand lasso'], ['polygon','⬠','Polygon lasso'],
  ['rectangle','▭','Rectangle'], ['ellipse','◯','Ellipse'], ['hand','✋','Pan'],
];
const constrain = (n: number, minimum: number, maximum: number) => Math.min(maximum, Math.max(minimum, n));

/** Native-size mask boundaries stay antialiased. Contour smoothing and feather
 * are distinct operations; RGB source pixels never enter this function. */
export function refineCutoutMask(input: HTMLCanvasElement, feather: number, expand: number, smoothing: boolean): HTMLCanvasElement {
  if (feather <= 0 && expand === 0 && !smoothing) return input;
  const output = document.createElement('canvas'); output.width = input.width;output.height = input.height;
  const ctx = output.getContext('2d'); if (!ctx) return input;
  if (expand > 0) {
    const n = Math.round(expand);
    for(let x=-n;x<=n;x++) for(let y=-n;y<=n;y++) if(x*x+y*y<=n*n) ctx.drawImage(input,x,y);
  } else if (expand < 0) {
    const n = Math.round(Math.abs(expand));ctx.drawImage(input,0,0);
    ctx.globalCompositeOperation='destination-in';
    for(let x=-n;x<=n;x++) for(let y=-n;y<=n;y++) if(x*x+y*y<=n*n) ctx.drawImage(input,x,y);
    ctx.globalCompositeOperation='source-over';
  } else ctx.drawImage(input,0,0);
  if (smoothing) {
    // Remove stairstep bumps by smoothing only the alpha contour; interior
    // stays opaque and the pixels never leak into the RGB image.
    const source = document.createElement('canvas');source.width=output.width;source.height=output.height;
    source.getContext('2d')?.drawImage(output,0,0);
    ctx.clearRect(0,0,output.width,output.height);
    ctx.filter = 'blur(0.95px)';ctx.drawImage(source,0,0);ctx.filter='none';
    const data=ctx.getImageData(0,0,output.width,output.height);
    for(let i=3;i<data.data.length;i+=4) {
      const x=constrain((data.data[i]/255-.18)/.64,0,1);
      data.data[i]=Math.round((x*x*(3-2*x))*255);
    }
    ctx.putImageData(data,0,0);
  }
  if (feather>0) {
    const source=document.createElement('canvas');source.width=output.width;source.height=output.height;
    source.getContext('2d')?.drawImage(output,0,0);
    ctx.clearRect(0,0,output.width,output.height);
    ctx.filter=`blur(${constrain(feather,0,40)}px)`;
    ctx.drawImage(source,0,0);ctx.filter='none';
  }
  return output;
}

/** Reproducible command history: one continuous brush stroke is one action.
 * Undo/redo replays the original saved mask plus commands, avoiding async PNG
 * decoding races and unbounded full-resolution snapshot memory. */
export function paintCutoutCommand(ctx: CanvasRenderingContext2D, command: Command, guide?:HTMLImageElement): void {
  const {points,tool,size,operation}=command;
  if (tool==='clear') {ctx.clearRect(0,0,ctx.canvas.width,ctx.canvas.height);return;}
  if (!points.length) return;
  if(tool==='refine'){
    if(!guide)return;
    const bounds=cutoutBounds({...command,id:'',tool}),pad=size/2+21;
    const x=Math.max(0,Math.floor(bounds.x-pad)),y=Math.max(0,Math.floor(bounds.y-pad));
    const w=Math.min(ctx.canvas.width,Math.ceil(bounds.x+bounds.width+pad))-x;
    const h=Math.min(ctx.canvas.height,Math.ceil(bounds.y+bounds.height+pad))-y;
    if(w<1||h<1)return;
    const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
    const brush=canvas.getContext('2d',{willReadFrequently:true})!;
    paintCutoutCommand(brush,{tool:'keep',operation:'keep',size,points:points.map(point=>({x:point.x-x,y:point.y-y}))});
    const coverage=brush.getImageData(0,0,w,h).data;
    brush.clearRect(0,0,w,h);brush.drawImage(guide,x,y,w,h,0,0,w,h);
    const matte=ctx.getImageData(x,y,w,h),alpha=new Uint8ClampedArray(w*h);
    for(let i=0;i<alpha.length;i++)alpha[i]=matte.data[i*4+3];
    const refined=refineMatte(alpha,brush.getImageData(0,0,w,h),coverage);
    ctx.putImageData(new ImageData(matteToRgba(refined),w,h),x,y);
    return;
  }
  ctx.save();
  ctx.globalCompositeOperation = tool==='eraser'||tool==='remove'||operation==='remove' ? 'destination-out' : 'source-over';
  ctx.strokeStyle='#fff';ctx.fillStyle='#fff';ctx.lineWidth=size;ctx.lineCap='round';ctx.lineJoin='round';
  const first=points[0], last=points[points.length-1];
  if (tool==='ellipse') {ctx.beginPath();ctx.ellipse((first.x+last.x)/2,(first.y+last.y)/2,Math.max(.5,Math.abs(last.x-first.x)/2),Math.max(.5,Math.abs(last.y-first.y)/2),0,0,Math.PI*2);ctx.fill();}
  else if(tool==='rectangle') ctx.fillRect(Math.min(first.x,last.x),Math.min(first.y,last.y),Math.abs(last.x-first.x),Math.abs(last.y-first.y));
  else {
    ctx.beginPath();ctx.moveTo(first.x,first.y);
    if(tool==='line' && points.length===4){ctx.bezierCurveTo(points[1].x,points[1].y,points[2].x,points[2].y,points[3].x,points[3].y);}
    else for(const point of points.slice(1))ctx.lineTo(point.x,point.y);
    if(tool==='lasso'||tool==='polygon'){ctx.closePath();ctx.fill();}
    else if(points.length===1){ctx.arc(first.x,first.y,Math.max(.5,size/2),0,Math.PI*2);ctx.fill();}
    else ctx.stroke();
  }
  ctx.restore();
}

export default function CutoutWorkspace({ layer, onClose, onProcess, inline=false, automatic=false }: {
  layer: RasterLayer; onClose: () => void; onProcess: (data: string, width: number, height: number,
    editable?:NonNullable<RasterLayer['cutoutMask']>['editable']) => void;
  inline?:boolean;automatic?:boolean;
}) {
  const mask=useRef<HTMLCanvasElement|null>(null);
  const initial=useRef<HTMLCanvasElement|null>(null);
  const preview=useRef<HTMLCanvasElement|null>(null);
  const original=useRef<HTMLImageElement|null>(null);
  const viewport=useRef<HTMLDivElement|null>(null);
  const dialog=useRef<HTMLElement|null>(null);
  const pointer=useRef<number|null>(null);
  const points=useRef<P[]>([]);
  const polygon=useRef<P[]>([]);
  const activeCommand=useRef<Command|null>(null);
  const history=useRef<CutoutHistoryEntry[]>([]);
  const future=useRef<CutoutHistoryEntry[]>([]);
  const [selectedId,setSelectedId]=useState<string|null>(null);
  const [selectedNode,setSelectedNode]=useState<number|null>(null);
  const [editCursor,setEditCursor]=useState('grab');
  const previewEdit=useRef<CutoutShape|null>(null);
  const modifying=useRef<{id:string;original:CutoutShape;mode:'move'|'handle';handle:number;start:P}|null>(null);
  const originalMaskSnapshot=useRef(false);
  const request=useRef<AbortController|null>(null),autoStarted=useRef(false);
  const focusOrigin=useRef<P|undefined>(undefined),previousMask=useRef<{base:HTMLCanvasElement;commands:CutoutHistoryEntry[];hasBase:boolean;smoothing:boolean}|null>(null);
  const dragPan=useRef<P|null>(null);
  const stagePan=useRef<{pointerId:number,dx:number,dy:number}|null>(null);
  const spacePressed=useRef(false);
  const [historySize,setHistorySize]=useState(0);
  const [futureSize,setFutureSize]=useState(0);
  const [ready,setReady]=useState(false);
  const [hasSelection,setHasSelection]=useState(false);
  const [tool,setTool]=useState<MaskTool>('keep');
  const [view,setView]=useState<MaskView>('original');
  const [operation,setOperation]=useState<'keep'|'remove'>('keep');
  const [size,setSize]=useState(64);
  const [zoom,setZoom]=useState(1);
  const [pan,setPan]=useState<P>({x:0,y:0});
  const [feather,setFeather]=useState(0);
  const [expand,setExpand]=useState(0);
  const [smoothing,setSmoothing]=useState(false);
  const [removeSpill,setRemoveSpill]=useState(false);
  const [overlayOpacity,setOverlayOpacity]=useState(45);
  const [revision,setRevision]=useState(0);
  const [error,setError]=useState('');
  const [aiBusy,setAiBusy]=useState(false);
  const [aiStatus,setAiStatus]=useState('');
  const [choosingSubject,setChoosingSubject]=useState(false),[subjectArea,setSubjectArea]=useState<NormalizedBox>();
  const [canRestore,setCanRestore]=useState(false),[backdrop,setBackdrop]=useState<'checker'|'light'|'dark'>('checker');
  const [cursor,setCursor]=useState<P|null>(null);
  const [dimensions,setDimensions]=useState({width:1,height:1});
  const [viewportSize,setViewportSize]=useState({width:0,height:0});
  const displayRatio=Math.min(1,1300/Math.max(dimensions.width,dimensions.height),
    viewportSize.width?Math.max(1,viewportSize.width-32)/dimensions.width:1,
    viewportSize.height?Math.max(1,viewportSize.height-32)/dimensions.height:1);
  const repaint=useCallback(()=>setRevision(n=>n+1),[]);

  useEffect(()=>{
    const stage=viewport.current;
    if(!stage)return;
    const observer=new ResizeObserver(([entry])=>{
      const {width,height}=entry.contentRect;
      setViewportSize(previous=>previous.width===width&&previous.height===height?previous:{width,height});
    });
    observer.observe(stage);
    return ()=>observer.disconnect();
  },[]);

  useEffect(()=>{
    let cancelled=false; const image=new Image();
    image.onload=()=>{
      if(cancelled)return;
      const w=image.naturalWidth,h=image.naturalHeight;
      if(!w||!h||w*h>64_000_000){setError('Unsupported image dimensions (maximum 64 megapixels).');return;}
      original.current=image;
      const base=document.createElement('canvas');base.width=w;base.height=h;
      const working=document.createElement('canvas');working.width=w;working.height=h;
      initial.current=base;mask.current=working;
      setSmoothing(layer.cutoutMask?.editable?.smoothing??false);
      setRemoveSpill(layer.cutoutMask?.editable?.removeSpill??false);
      originalMaskSnapshot.current=Boolean(layer.cutoutMask?.data&&!layer.cutoutMask.editable || layer.cutoutMask?.editable?.baseData);
      if(layer.cutoutMask?.editable){
        const editable=layer.cutoutMask.editable;
        history.current=editable.shapes.map(shape=>({kind:'add',shape:structuredClone(shape)}));
        setFeather(editable.feather);setExpand(editable.expand);
        setHistorySize(history.current.length);setHasSelection(!!editable.baseData||editable.shapes.some(shape=>shape.operation==='keep'));
        setView(editable.baseData?'preview':'original');
        // Reopened editable masks should show their last shape and grips right
        // away; the user should not have to hunt for the Edit tool first.
        if (editable.shapes.length) {
          setSelectedId(editable.shapes[editable.shapes.length-1].id);
          setTool('edit');
          setSelectedNode(null);
        }
      }
      const setup=()=>{
        if(cancelled)return;
        const display=preview.current;
        if(display){const ratio=Math.min(1,1300/Math.max(w,h));display.width=Math.max(1,Math.round(w*ratio));display.height=Math.max(1,Math.round(h*ratio));}
        setDimensions({width:w,height:h});setReady(true);repaint();
        window.setTimeout(()=>dialog.current?.focus({preventScroll:true}),0);
      };
      if(layer.cutoutMask?.editable){
        const editable=layer.cutoutMask.editable;
        const paintSavedShapes=()=>{
          const ctx=working.getContext('2d');if(ctx){ctx.clearRect(0,0,w,h);ctx.drawImage(base,0,0);
            for(const shape of editable.shapes)paintCutoutCommand(ctx,shape,image);}
          setup();
        };
        if(editable.baseData){const saved=new Image();saved.onload=()=>{if(cancelled)return;
          base.getContext('2d')?.drawImage(saved,0,0,w,h);
          paintSavedShapes();};saved.onerror=()=>{if(!cancelled)paintSavedShapes();};saved.src=editable.baseData;}
        else paintSavedShapes();
      }
      else if(layer.cutoutMask?.data){const stored=new Image();stored.onload=()=>{
        if(cancelled)return;
        base.getContext('2d')?.drawImage(stored,0,0,w,h);
        working.getContext('2d')?.drawImage(stored,0,0,w,h);
        setHasSelection(true);setView('preview');setup();
      };stored.onerror=()=>{setError('Saved mask could not be loaded; starting empty.');setup();};stored.src=layer.cutoutMask.data;}
      else setup();
    };
    image.onerror=()=>{if(!cancelled)setError('Unable to decode the original image.');};
    image.src=layer.image;
    return()=>{cancelled=true;request.current?.abort();request.current=null;};
  },[layer.id,layer.image,layer.cutoutMask?.data,repaint]);

  const countHistory=()=>{setHistorySize(history.current.length);setFutureSize(future.current.length);};
  const shapes=()=>resolveCutoutHistory(history.current);
  const replay=()=>{
    if(!mask.current)return;
    const ctx=mask.current.getContext('2d');if(!ctx)return;
    ctx.clearRect(0,0,mask.current.width,mask.current.height);
    // Original committed mask is preserved until the first Clear operation.
    if(!history.current.some(entry=>entry.kind==='clear')&&initial.current)ctx.drawImage(initial.current,0,0);
    for(const shape of shapes())paintCutoutCommand(ctx,shape,original.current??undefined);
    const mostRecentClear=history.current.map((entry:CutoutHistoryEntry)=>entry.kind).lastIndexOf('clear');
    const anyKeeping=shapes().some(item=>item.operation==='keep'&&!['eraser','remove'].includes(item.tool));
    setHasSelection((mostRecentClear<0&&originalMaskSnapshot.current)||anyKeeping);
    countHistory();repaint();
  };
  const addHistory=(entry:CutoutHistoryEntry)=>{history.current.push(entry);future.current=[];replay();};
  const commit=(command:Command,_alreadyDrawn=false)=>{
    if(command.tool==='clear'){addHistory({kind:'clear'});setSelectedId(null);return;}
    if(command.tool==='edit'||command.tool==='hand')return;
    const id=`mask-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,8)}`;
    const points=structuredClone(command.points);
    if(command.tool==='line'&&points.length===2){const a=points[0],b=points[1];
      points.splice(1,0,{x:a.x+(b.x-a.x)/3,y:a.y+(b.y-a.y)/3},{x:a.x+(b.x-a.x)*2/3,y:a.y+(b.y-a.y)*2/3});}
    addHistory({kind:'add',shape:{id,tool:command.tool,operation:command.operation,size:command.size,points}});
    setSelectedId(id);
    setSelectedNode(null);
    // A fresh line/shape is immediately selectable with visible control dots.
    // Freehand Keep/Remove brushes remain in drawing mode for consecutive strokes.
    if (['line','rectangle','ellipse','polygon','lasso'].includes(command.tool)) setTool('edit');
  };
  const undoStep=()=>{const item=history.current.pop();if(!item)return;future.current.push(item);previewEdit.current=null;replay();};
  const redoStep=()=>{const item=future.current.pop();if(!item)return;history.current.push(item);previewEdit.current=null;replay();};
  const reset=()=>addHistory({kind:'clear'});
  const finishPolygon=()=>{if(polygon.current.length>=3)commit({tool:'polygon',operation,size,points:[...polygon.current]});polygon.current=[];repaint();};
  const selectedShape=()=>shapes().find(item=>item.id===selectedId);
  const commitSelectedUpdate=(next:CutoutShape)=>{addHistory({kind:'update',id:next.id,shape:structuredClone(next)});};
  const deleteSelected=()=>{if(selectedId){addHistory({kind:'delete',id:selectedId});setSelectedId(null);}};
  const local=(event:{currentTarget:HTMLCanvasElement;clientX:number;clientY:number}):P=>{
    const rect=event.currentTarget.getBoundingClientRect();
    return{x:constrain((event.clientX-rect.left)/Math.max(1,rect.width)*dimensions.width,0,dimensions.width),
      y:constrain((event.clientY-rect.top)/Math.max(1,rect.height)*dimensions.height,0,dimensions.height)};
  };
  const subjectBounds=(a:P,b:P):NormalizedBox=>({
    x:Math.min(a.x,b.x)/dimensions.width,y:Math.min(a.y,b.y)/dimensions.height,
    width:Math.abs(a.x-b.x)/dimensions.width,height:Math.abs(a.y-b.y)/dimensions.height,
  });
  const zoomAbout=(factor:number,x?:number,y?:number)=>{
    const previous=zoom,next=constrain(zoom*factor,.1,16);
    const bounds=viewport.current?.getBoundingClientRect();
    if(bounds&&x!==undefined&&y!==undefined){
      const px=x-bounds.left-bounds.width/2,py=y-bounds.top-bounds.height/2;
      setPan(offset=>({x:px-(px-offset.x)*next/previous,y:py-(py-offset.y)*next/previous}));
    }
    setZoom(next);
  };
  const onWheel=(event:ReactWheelEvent<HTMLDivElement>)=>{
    if(event.ctrlKey||event.metaKey){event.preventDefault();zoomAbout(event.deltaY<0?1.15:1/1.15,event.clientX,event.clientY);}
    else if(event.shiftKey)setPan(v=>({...v,x:v.x-event.deltaY}));
    else setPan(v=>({...v,y:v.y-event.deltaY}));
  };
  /** Manual Clear starts with the image completely visible. Removing from an
   * empty selection is otherwise a no-op, which felt like a broken brush.
   * The full mask is stored as editable baseData and never modifies source RGB. */
  const beginFullMask=()=>{
    if(!ready||aiBusy||!mask.current||!initial.current)return;
    initializeFullCutoutMask(initial.current,mask.current);
    originalMaskSnapshot.current=true;
    history.current=[];future.current=[];activeCommand.current=null;points.current=[];
    setHistorySize(0);setFutureSize(0);setHasSelection(true);
    setSelectedId(null);setSelectedNode(null);setView('preview');
    setAiStatus('Full image mask ready. Brush over anything you want to clear.');
    repaint();
  };
  const changeTool=(next:MaskTool)=>{
    if(polygon.current.length)finishPolygon();
    setTool(next);
    if(next==='keep'||next==='remove')setOperation(next);
    if(next==='refine'){setOperation('keep');setSmoothing(false);setView('preview');}
  };
  const down=(event:ReactPointerEvent<HTMLCanvasElement>)=>{
    if(!ready||aiBusy)return;
    if(event.button!==0&&event.button!==1)return;
    if (event.button===1) event.preventDefault();
    pointer.current=event.pointerId;
    event.currentTarget.setPointerCapture(event.pointerId);
    if(event.button===1||spacePressed.current||tool==='hand'){
      dragPan.current={x:event.clientX-pan.x,y:event.clientY-pan.y};return;
    }
    const pos=local(event);
    if(choosingSubject){focusOrigin.current=pos;setSubjectArea(undefined);return;}
    if(tool==='remove'&&!hasSelection&&!originalMaskSnapshot.current)beginFullMask();
    if(tool==='edit'){
      const chosen=selectedShape();const threshold=10/(zoom* Math.min(1,1300/Math.max(dimensions.width,dimensions.height)));
      const handles=chosen?cutoutHandles(chosen):[];
      const index=handles.findIndex(handle=>Math.hypot(handle.x-pos.x,handle.y-pos.y)<threshold);
      const hit=index>=0?chosen:[...shapes()].reverse().find(item=>cutoutShapeHit(item,pos,threshold));
      if(hit){setSelectedId(hit.id);setSelectedNode(index>=0?index:null);modifying.current={id:hit.id,original:structuredClone(hit),mode:index>=0?'handle':'move',handle:index,start:pos};}
      else{setSelectedId(null);pointer.current=null;}repaint();return;
    }
    if(tool==='polygon'){polygon.current.push(pos);pointer.current=null;repaint();return;}
    points.current=[pos];
    activeCommand.current={tool,operation,size,points:[pos]};
    if(['keep','remove','eraser'].includes(tool)){
      const ctx=mask.current?.getContext('2d');if(ctx)paintCutoutCommand(ctx,activeCommand.current);
      if(operation==='keep'&&tool==='keep')setHasSelection(true);
      repaint();
    }
  };
  const move=(event:ReactPointerEvent<HTMLCanvasElement>)=>{
    if(ready){
      const pos=local(event);setCursor(pos);
      if(tool==='edit'&&!modifying.current){
        const chosen=selectedShape(),radius=12/(zoom*Math.min(1,1300/Math.max(dimensions.width,dimensions.height)));
        const overHandle=chosen?.id&&cutoutHandles(chosen).some(p=>Math.hypot(p.x-pos.x,p.y-pos.y)<radius);
        const overShape=shapes().some(item=>cutoutShapeHit(item,pos,radius));
        const next=overHandle?'move':overShape?'grab':'crosshair';setEditCursor(last=>last===next?last:next);
      }
    }
    if(pointer.current!==event.pointerId)return;
    if(dragPan.current){setPan({x:event.clientX-dragPan.current.x,y:event.clientY-dragPan.current.y});return;}
    if(focusOrigin.current){setSubjectArea(subjectBounds(focusOrigin.current,local(event)));return;}
    if(modifying.current){
      const m=modifying.current,pos=local(event);
      previewEdit.current=m.mode==='move'?translateCutout(m.original,pos.x-m.start.x,pos.y-m.start.y):resizeCutout(m.original,m.handle,pos);
      repaint();return;
    }
    const command=activeCommand.current;if(!command)return;
    const pos=local(event), previous=points.current.at(-1)??pos;
    if(['keep','remove','eraser'].includes(command.tool)){
      if(Math.hypot(pos.x-previous.x,pos.y-previous.y)<.75)return;
      command.points.push(pos);points.current.push(pos);
      const ctx=mask.current?.getContext('2d');if(ctx)paintCutoutCommand(ctx,{...command,points:[previous,pos]});
    }else if(['line','rectangle','ellipse'].includes(command.tool))command.points=[command.points[0],pos];
    else command.points.push(pos);
    points.current=[...command.points];repaint();
  };
  const finish=(event:ReactPointerEvent<HTMLCanvasElement>)=>{
    if(pointer.current!==event.pointerId)return;
    if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);
    pointer.current=null;
    if(dragPan.current){dragPan.current=null;return;}
    if(focusOrigin.current){
      const area=subjectBounds(focusOrigin.current,local(event));focusOrigin.current=undefined;
      if(area.width<.012||area.height<.012){setSubjectArea(undefined);setError('Drag a box large enough to cover the figure.');return;}
      setSubjectArea(area);setChoosingSubject(false);void runAI(area);return;
    }
    if(modifying.current){const modified=previewEdit.current;modifying.current=null;previewEdit.current=null;
      if(modified)commitSelectedUpdate(modified);return;}
    const command=activeCommand.current;
    if(command){commit({...command,points:[...command.points]},['keep','remove','eraser'].includes(command.tool));activeCommand.current=null;}
    points.current=[];repaint();
  };
  const runAI=async(subject?:NormalizedBox)=>{
    if(!ready||!original.current||!initial.current||!mask.current||request.current)return;
    const job=new AbortController();request.current=job;
    if(!subject)setSubjectArea(undefined);
    setAiBusy(true);setError('');setAiStatus('Initializing local BiRefNet');
    try{
      const guide=original.current;
      const coarse=await runBirefnetCutout(guide,text=>{if(request.current===job)setAiStatus(text);},{subject,signal:job.signal});
      if(job.signal.aborted||request.current!==job)return;
      setAiStatus('Refining hair and fine edges at source resolution');
      const alpha=await refineDetectedMatte(guide,coarse,job.signal);
      if(job.signal.aborted||request.current!==job)return;
      const w=dimensions.width,h=dimensions.height;
      previousMask.current={base:initial.current,hasBase:originalMaskSnapshot.current,commands:history.current,smoothing};
      setCanRestore(hasSelection);
      const base=document.createElement('canvas');base.width=w;base.height=h;
      const working=mask.current;
      const image=new ImageData(matteToRgba(alpha),w,h);
      for(const canvas of [base,working]){
        const ctx=canvas.getContext('2d');if(!ctx)throw Error('Cannot initialize the Cutout mask canvas.');
        ctx.clearRect(0,0,w,h);ctx.putImageData(image,0,0);
      }
      initial.current=base;
      originalMaskSnapshot.current=true;
      history.current=[];future.current=[];points.current=[];activeCommand.current=null;
      setHistorySize(0);setFutureSize(0);setHasSelection(true);
      setSelectedId(null);setView('preview');setTool('keep');
      setSmoothing(false);
      setAiStatus('Subject mask ready. Brush over fine edges with Refine Hair.');
      repaint();
    }catch(cause){if(!job.signal.aborted){setError(cause instanceof Error?cause.message:String(cause));setAiStatus('');}}
    finally{if(request.current===job){request.current=null;setAiBusy(false);}}
  };
  useEffect(()=>{
    if(ready&&automatic&&!layer.cutoutMask&&!autoStarted.current){autoStarted.current=true;void runAI();}
  },[ready,automatic,layer.cutoutMask]);
  const cancelDetection=()=>{
    request.current?.abort();request.current=null;setAiBusy(false);setAiStatus('Detection cancelled.');
  };
  const restoreMask=()=>{
    const previous=previousMask.current;
    if(!previous||aiBusy)return;
    initial.current=previous.base;originalMaskSnapshot.current=previous.hasBase;history.current=previous.commands;future.current=[];
    setSmoothing(previous.smoothing);
    previousMask.current=null;setCanRestore(false);setSelectedId(null);setAiStatus('Previous mask restored.');replay();
  };
  const process=()=>{
    if(!mask.current||!hasSelection||aiBusy)return;
    const output=refineCutoutMask(mask.current,feather,expand,smoothing);
    onProcess(output.toDataURL('image/png'),output.width,output.height,{shapes:shapes().map(item=>structuredClone(item)),feather,expand,smoothing,removeSpill,
      ...(!history.current.some(entry=>entry.kind==='clear') && originalMaskSnapshot.current && initial.current
        ? {baseData:initial.current.toDataURL('image/png')} : {})});
  };
  useEffect(()=>{
    const press=(event:KeyboardEvent)=>{
      if(!dialog.current||inline&&!dialog.current.contains(event.target as Node))return;
      if(event.code==='Space' && !(event.target instanceof HTMLInputElement)){spacePressed.current=true;event.preventDefault();}
      if(tool==='edit' && !event.ctrlKey && !event.metaKey){
        if(event.key==='Delete'||event.key==='Backspace'){event.preventDefault();
          const active=selectedShape();
          if(active&&selectedNode!==null&&active.points.length>(active.tool==='line'?2:3)&&!['rectangle','ellipse'].includes(active.tool)){
            commitSelectedUpdate({...active,points:active.points.filter((_,i)=>i!==selectedNode)});setSelectedNode(null);
          }else deleteSelected();return;}
        if(event.key.startsWith('Arrow')){const selected=selectedShape();if(selected){event.preventDefault();
          const nudge=event.shiftKey?10:1,dx=event.key==='ArrowLeft'?-nudge:event.key==='ArrowRight'?nudge:0,
            dy=event.key==='ArrowUp'?-nudge:event.key==='ArrowDown'?nudge:0;
          commitSelectedUpdate(translateCutout(selected,dx,dy));return;}}
      }
      if(!(event.ctrlKey||event.metaKey))return;
      const key=event.key.toLowerCase();
      if(key==='z'){event.preventDefault();event.stopPropagation();event.shiftKey?redoStep():undoStep();}
      else if(key==='y'){event.preventDefault();event.stopPropagation();redoStep();}
      else if(key==='+'||key==='='||key==='add'){event.preventDefault();zoomAbout(1.25);}
      else if(key==='-'||key==='subtract'){event.preventDefault();zoomAbout(1/1.25);}
      else if(key==='0'){event.preventDefault();setZoom(1);setPan({x:0,y:0});}
    };
    const release=(event:KeyboardEvent)=>{if(event.code==='Space')spacePressed.current=false;};
    window.addEventListener('keydown',press,true);window.addEventListener('keyup',release,true);
    return()=>{window.removeEventListener('keydown',press,true);window.removeEventListener('keyup',release,true);};
  });
  useEffect(()=>{
    if(!ready||!mask.current||!original.current||!preview.current)return;
    const output=preview.current;
    const resolution=Math.min(1,Math.max(Math.min(1,1300/Math.max(dimensions.width,dimensions.height)),zoom*displayRatio),
      Math.sqrt(16_777_216/(dimensions.width*dimensions.height)));
    const width=Math.max(1,Math.round(dimensions.width*resolution)),height=Math.max(1,Math.round(dimensions.height*resolution));
    if(output.width!==width||output.height!==height){output.width=width;output.height=height;}
    const ctx=output.getContext('2d',{willReadFrequently:true});if(!ctx)return;
    const w=output.width,h=output.height;
    ctx.clearRect(0,0,w,h);
    // Live inspection stays responsive for very large source images. Exact
    // native-resolution refinement is performed only on Process mask.
    const draftMask=document.createElement('canvas');draftMask.width=w;draftMask.height=h;
    draftMask.getContext('2d')?.drawImage(mask.current,0,0,w,h);
    const ratio=w/dimensions.width;
    const matte=view==='original'?draftMask:refineCutoutMask(draftMask,feather*ratio,Math.round(expand*ratio),smoothing);
    if(view==='source')ctx.drawImage(original.current,0,0,w,h);
    else if(view==='original'){
      ctx.drawImage(original.current,0,0,w,h);
      ctx.save();ctx.globalAlpha=overlayOpacity/100;ctx.fillStyle='#1ce5a0';
      const overlay=document.createElement('canvas');overlay.width=w;overlay.height=h;
      const painter=overlay.getContext('2d');if(painter){painter.fillStyle='#1ce5a0';painter.fillRect(0,0,w,h);
        painter.globalCompositeOperation='destination-in';painter.drawImage(mask.current,0,0,w,h);ctx.drawImage(overlay,0,0);}
      ctx.restore();
    }else if(view==='mask'){
      ctx.fillStyle='#101522';ctx.fillRect(0,0,w,h);ctx.drawImage(matte,0,0,w,h);
    }else{
      drawMattedCutout(ctx,original.current,matte,w,h,removeSpill);
    }
    const dx=w/dimensions.width,dy=h/dimensions.height;
    if(subjectArea&&(choosingSubject||aiBusy)){
      ctx.save();ctx.strokeStyle='#7df4cb';ctx.lineWidth=2;ctx.setLineDash([6,4]);
      ctx.strokeRect(subjectArea.x*w,subjectArea.y*h,subjectArea.width*w,subjectArea.height*h);ctx.restore();
    }
    ctx.save();ctx.strokeStyle=operation==='keep'?'#44ffc4':'#ff668e';ctx.lineWidth=2;
    for(const outline of [polygon.current,activeCommand.current?.points??[]]) if(outline.length>1){
      ctx.beginPath();ctx.moveTo(outline[0].x*dx,outline[0].y*dy);
      for(const next of outline.slice(1))ctx.lineTo(next.x*dx,next.y*dy);
      if(tool==='lasso')ctx.closePath();ctx.stroke();
    }
    ctx.restore();
    if(tool==='edit'){
      const selected=previewEdit.current??selectedShape();
      if(selected){
        const bounds=cutoutBounds(selected);
        ctx.save();
        if(previewEdit.current){
          ctx.save();ctx.scale(dx,dy);ctx.fillStyle=selected.operation==='keep'?'rgba(55,245,181,.28)':'rgba(255,90,118,.28)';
          ctx.strokeStyle=selected.operation==='keep'?'#5ff6c9':'#ff759d';ctx.lineWidth=Math.max(1,selected.size*.2);
          const first=selected.points[0];
          if(selected.tool==='rectangle')ctx.fillRect(bounds.x,bounds.y,bounds.width,bounds.height);
          else if(selected.tool==='ellipse'){ctx.beginPath();ctx.ellipse((bounds.x+bounds.x+bounds.width)/2,(bounds.y+bounds.y+bounds.height)/2,Math.max(.5,bounds.width/2),Math.max(.5,bounds.height/2),0,0,Math.PI*2);ctx.fill();}
          else{ctx.beginPath();ctx.moveTo(first.x,first.y);
            if(selected.tool==='line'&&selected.points.length===4){const points=selected.points;
              ctx.bezierCurveTo(points[1].x,points[1].y,points[2].x,points[2].y,points[3].x,points[3].y);}
            else for(const point of selected.points.slice(1))ctx.lineTo(point.x,point.y);
            if(['polygon','lasso'].includes(selected.tool)){ctx.closePath();ctx.fill();}else ctx.stroke();}
          ctx.restore();
        }
        // The native Bezier endpoints and control grips remain a constant
        // screen size at any zoom and follow the live drag before committing.
        drawCutoutEditHandles(ctx,selected,dx,dy,zoom,selectedNode);
        ctx.restore();
      }
    }
    void revision;
  },[ready,revision,view,dimensions,feather,expand,smoothing,removeSpill,operation,tool,zoom,displayRatio,overlayOpacity,subjectArea,choosingSubject,aiBusy]);
  const editValue=previewEdit.current??selectedShape();
  const previewChange=(changes:Partial<CutoutShape>)=>{
    const base=previewEdit.current??selectedShape();if(!base)return;
    previewEdit.current={...base,...changes};repaint();
  };
  const previewCommit=()=>{
    if(!previewEdit.current)return;const next=previewEdit.current;previewEdit.current=null;
    commitSelectedUpdate(next);
  };
  return <div className={`huelith-cutout-backdrop${inline?' is-inline':''}`} role="presentation">
    <section ref={dialog} tabIndex={-1} className="huelith-cutout-dialog" data-huelith-cutout role={inline?'region':'dialog'} aria-modal={inline?undefined:true} aria-label="Huelith Cutout workspace"
      onKeyDown={event=>{if(event.key==='Escape'){event.stopPropagation();if(choosingSubject){setChoosingSubject(false);setSubjectArea(undefined);focusOrigin.current=undefined;}
        else if(polygon.current.length){polygon.current=[];repaint();}else onClose();}
        if(event.key==='Enter'&&tool==='polygon'){event.preventDefault();finishPolygon();}}}>
      <header><div className="cutout-brand"><span aria-hidden="true">✦</span><div><strong>Remove Background</strong><small>{layer.name}</small></div></div><span className="cutout-header-help">Layer mask</span><button type="button" onClick={onClose} aria-label="Close Cutout">×</button></header>
      <div className="huelith-cutout-layout">
        <nav className="huelith-cutout-tools" aria-label="Selection tools">
          {TOOLS.filter(([id])=>['keep','remove','hand'].includes(id)).map(([id,symbol,label])=><button
            type="button" key={id} title={label} aria-label={label} aria-pressed={tool===id} onClick={()=>changeTool(id)}>
            <span aria-hidden="true">{symbol}</span><small>{id==='keep'?'Keep':id==='remove'?'Remove':'Pan'}</small>
          </button>)}
          <details className="cutout-more-tools"><summary title="More selection tools">More tools</summary>
            {TOOLS.filter(([id])=>!['keep','remove','hand'].includes(id)).map(([id,symbol,label])=><button
              type="button" key={id} title={label} aria-label={label} aria-pressed={tool===id} onClick={()=>changeTool(id)}>
              <span aria-hidden="true">{symbol}</span><small>{label}</small>
            </button>)}
          </details>
        </nav>
        <div ref={viewport} className="huelith-cutout-viewport" data-preview-backdrop={backdrop} aria-label="Image and mask editor" onWheel={onWheel}
          onPointerDown={event=>{
            // Pan across empty stage space as well as directly over the image.
            if(event.target!==event.currentTarget || !(event.button===1||tool==='hand'||spacePressed.current))return;
            event.preventDefault();event.currentTarget.setPointerCapture(event.pointerId);
            stagePan.current={pointerId:event.pointerId,dx:event.clientX-pan.x,dy:event.clientY-pan.y};
          }}
          onPointerMove={event=>{
            const moving=stagePan.current;
            if(moving?.pointerId===event.pointerId)setPan({x:event.clientX-moving.dx,y:event.clientY-moving.dy});
          }}
          onPointerUp={event=>{if(stagePan.current?.pointerId===event.pointerId){stagePan.current=null;if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);}}}
          onPointerCancel={()=>{stagePan.current=null;}}>
          <canvas ref={preview} className="huelith-cutout-canvas" style={{
            width:`${dimensions.width*displayRatio*zoom}px`,height:`${dimensions.height*displayRatio*zoom}px`,
            transform:`translate(calc(-50% + ${pan.x}px),calc(-50% + ${pan.y}px))`,
            cursor:choosingSubject?'crosshair':tool==='hand'?'grab':tool==='edit'?editCursor:'crosshair'}} onPointerDown={down} onPointerMove={move} onPointerUp={finish}
            onPointerCancel={()=>{pointer.current=null;dragPan.current=null;focusOrigin.current=undefined;activeCommand.current=null;
              modifying.current=null;previewEdit.current=null;setSubjectArea(undefined);replay();}}
            onDoubleClick={event=>{
              if(tool==='polygon'){event.preventDefault();finishPolygon();}
              else if(tool==='edit'){
                const current=selectedShape();if(!current||!['line','polygon','lasso'].includes(current.tool)||current.tool==='line'&&current.points.length>=4)return;
                const point=local(event);const bounds=cutoutBounds(current);
                if(point.x<bounds.x-25||point.x>bounds.x+bounds.width+25)return;
                let best=Infinity,index=1;
                for(let i=1;i<current.points.length;i++){
                  const a=current.points[i-1],b=current.points[i],vx=b.x-a.x,vy=b.y-a.y,t=constrain(((point.x-a.x)*vx+(point.y-a.y)*vy)/(vx*vx+vy*vy||1),0,1);
                  const dist=Math.hypot(point.x-a.x-t*vx,point.y-a.y-t*vy);if(dist<best){best=dist;index=i;}}
                if(best<20/zoom)commitSelectedUpdate(insertCutoutNode(current,index,point));
              }
            }} onContextMenu={event=>event.preventDefault()} />
          {cursor&&ready&&['keep','remove','eraser','refine'].includes(tool)&&<div className="cutout-brush-indicator" style={{
            width:Math.max(3,size*displayRatio*zoom),height:Math.max(3,size*displayRatio*zoom),
            left:`calc(50% + ${pan.x+ (cursor.x-dimensions.width/2)*displayRatio*zoom}px)`,
            top:`calc(50% + ${pan.y+(cursor.y-dimensions.height/2)*displayRatio*zoom}px)`,
          }}/>}<div className="cutout-stage-hint">Ctrl + +/− zoom · Ctrl + wheel zoom to cursor · Middle drag or Space drag to pan</div>
        </div>
        <aside className="huelith-cutout-options" aria-label="Mask controls">
          <div className="cutout-section-title">Subject</div>
          <button type="button" className="cutout-ai-button" disabled={!ready||aiBusy} onClick={()=>void runAI()}>
            {aiBusy?'Isolating subject locally…':hasSelection?'Detect subject again':'Detect subject'}
          </button>
          <button type="button" className="cutout-manual-start" disabled={!ready||aiBusy} aria-pressed={choosingSubject} onClick={()=>{
            setChoosingSubject(!choosingSubject);setSubjectArea(undefined);setView('source');setError('');
          }}>Select subject area</button>
          {choosingSubject&&<p role="status">Drag a box around the figure, leaving room for hair and loose edges.</p>}
          {aiBusy&&<button type="button" onClick={cancelDetection}>Cancel detection</button>}
          {canRestore&&<button type="button" disabled={aiBusy} onClick={restoreMask}>Restore previous mask</button>}
          <button type="button" className="cutout-manual-start" disabled={!ready||aiBusy}
            onClick={()=>{beginFullMask();changeTool('remove');}}>Manual Clear — start with image</button>
          {aiStatus&&<p role="status" className="cutout-ai-status">{aiStatus}</p>}

          <div className="cutout-section-title">Paint mask</div>
          <div className="cutout-action-toggle" role="group" aria-label="Brush action">
            <button type="button" aria-pressed={tool==='keep'} onClick={()=>changeTool('keep')}>＋ Keep</button>
            <button type="button" aria-pressed={tool==='remove'} onClick={()=>changeTool('remove')}>－ Clear</button>
          </div>
          <label className="cutout-slider">Brush size <output>{size}px</output>
            <input aria-label="Selection brush size" type="range" min="1" max="4096" value={Math.min(4096,size)}
              onChange={event=>setSize(+event.target.value)}/></label>

          <div className="cutout-section-title">Inspect</div>
          <div className="huelith-cutout-view-modes" role="group" aria-label="Preview mode">
            {(['source','preview','original','mask'] as const).map(item=><button type="button" key={item} aria-pressed={view===item}
              onClick={()=>setView(item)}>{item==='source'?'Original':item==='original'?'Overlay':item==='preview'?'Cutout':'Mask'}</button>)}
          </div>
          {view==='preview'&&<div className="huelith-cutout-view-modes" role="group" aria-label="Cutout preview backdrop">
            {(['checker','dark','light'] as const).map(item=><button type="button" key={item} aria-pressed={backdrop===item}
              onClick={()=>setBackdrop(item)}>{item==='checker'?'Checker':item==='dark'?'Black':'White'}</button>)}
          </div>}
          <label className="cutout-slider">Zoom <output>{Math.round(zoom*100)}%</output>
            <input aria-label="Cutout zoom" type="range" min=".1" max="16" step=".1" value={zoom}
              onChange={event=>setZoom(+event.target.value)}/></label>
          <div className="cutout-zoom-shortcuts">
            <button type="button" onClick={()=>zoomAbout(1/1.25)} aria-label="Zoom out">−</button>
            <button type="button" onClick={()=>{setZoom(1);setPan({x:0,y:0});}}>100% / Center</button>
            <button type="button" onClick={()=>zoomAbout(1.25)} aria-label="Zoom in">＋</button>
            <button type="button" onClick={()=>{setZoom(Math.min(16,2/displayRatio));setView('preview');}}>200% pixels</button>
          </div>
          {view==='original'&&<label className="cutout-slider">Overlay opacity <output>{overlayOpacity}%</output>
            <input aria-label="Mask overlay opacity" type="range" min="5" max="85" step="5" value={overlayOpacity}
              onChange={event=>setOverlayOpacity(+event.target.value)}/></label>}

          <div className="cutout-section-title">Refine edge</div>
          <button type="button" disabled={!hasSelection||aiBusy} aria-pressed={tool==='refine'} onClick={()=>changeTool('refine')}>Refine Hair brush</button>
          <label className="huelith-cutout-checkbox"><input type="checkbox" checked={removeSpill}
            onChange={event=>setRemoveSpill(event.target.checked)}/> Remove color spill</label>
          <label className="cutout-slider">Soft edge <output>{feather}px</output>
            <input aria-label="Mask feather" type="range" min="0" max="20" step=".5" value={feather}
              onChange={event=>setFeather(+event.target.value)}/></label>
          <label className="cutout-slider">Expand / Contract <output>{expand}px</output>
            <input aria-label="Expand or contract mask" type="range" min="-10" max="10" value={expand}
              onChange={event=>setExpand(+event.target.value)}/></label>
          <label className="huelith-cutout-checkbox"><input type="checkbox" checked={smoothing}
            onChange={event=>setSmoothing(event.target.checked)}/> Smooth selection outline</label>

          {tool==='edit'&&<details className="cutout-shape-inspector" open><summary>Editable mask geometry</summary>
            <p>{selectedId?'Drag a mask shape or its control handles. Double-click a path segment to insert a node.':'Choose a previously drawn shape to edit it.'}</p>
            {editValue&&<div className="cutout-edit-parameters">
              <label className="cutout-slider">Selected shape size <output>{Math.round(editValue.size)}px</output>
                <input aria-label="Selected shape size" type="range" min="1" max="4096" value={Math.min(4096,editValue.size)}
                  onChange={event=>previewChange({size:+event.target.value})} onPointerUp={previewCommit} onKeyUp={previewCommit}/></label>
              <div className="cutout-action-toggle" role="group" aria-label="Shape action">
                <button type="button" aria-pressed={editValue.operation==='keep'} onClick={()=>commitSelectedUpdate({...editValue,operation:'keep'})}>Keep</button>
                <button type="button" aria-pressed={editValue.operation==='remove'} onClick={()=>commitSelectedUpdate({...editValue,operation:'remove'})}>Clear</button>
              </div>
            </div>}
            <div className="huelith-cutout-actions">
              <button type="button" disabled={!selectedId} onClick={()=>{const item=selectedShape();if(item)commitSelectedUpdate(translateCutout(item,0,-1));}}>↑ Nudge</button>
              <button type="button" disabled={!selectedId||selectedNode===null} onClick={()=>{
                const item=selectedShape();if(item&&selectedNode!==null&&item.points.length>(item.tool==='line'?2:3)&&!['rectangle','ellipse'].includes(item.tool)){
                  commitSelectedUpdate({...item,points:item.points.filter((_,i)=>i!==selectedNode)});setSelectedNode(null);}
              }}>Remove point</button>
              <button type="button" disabled={!selectedId} onClick={deleteSelected}>Delete shape</button>
            </div>
          </details>}
          <div className="cutout-history-actions" role="group" aria-label="Mask history">
            <button type="button" onClick={undoStep} disabled={!historySize}>↶ Undo</button>
            <button type="button" onClick={redoStep} disabled={!futureSize}>↷ Redo</button>
            <button type="button" onClick={reset}>Reset selection</button>
          </div>
        </aside>
      </div>
      {error&&<p role="alert" className="huelith-cutout-error">{error}</p>}
      <footer><span>{ready?`${dimensions.width} × ${dimensions.height} · Editable mask · ${historySize} operations`:'Loading image…'}</span>
        <button onClick={onClose}>Cancel</button><button className="primary" disabled={!ready||!hasSelection||aiBusy} onClick={process}>Apply mask</button></footer>
    </section>
  </div>;
}
