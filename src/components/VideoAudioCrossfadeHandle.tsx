import {useRef} from 'react';
import {GraphicEq} from '@mui/icons-material';
import {audioCrossfade,MAX_AUDIO_CROSSFADE,type AudioCut} from '../editor/video/audio-crossfade';

export default function VideoAudioCrossfadeHandle({cut,zoom,disabled,onEdit,onEnd}:{
  cut:AudioCut;zoom:number;disabled:boolean;
  onEdit:(length:number,preview:boolean)=>void;onEnd:(cancel:boolean)=>void;
}){
  const value=cut.to.audioCrossfadeIn?.previous===cut.from.id?cut.to.audioCrossfadeIn.duration:0;
  const span=audioCrossfade(cut,value);
  const max=Math.min(MAX_AUDIO_CROSSFADE,cut.before+cut.after);
  const drag=useRef<{id:number;x:number;duration:number;direction:number;moved:boolean}|undefined>(undefined);
  const center=span?(span.start+span.end)/2:cut.to.start;
  function update(length:number,preview:boolean){onEdit(Math.max(.001,Math.min(max,length)),preview);}
  return <button type="button" className={`hv-audio-crossfade${span?' is-applied':''}`}
    style={{left:center*zoom,width:span?Math.max(18,span.duration*zoom):18}}
    aria-label={span?'Audio crossfade duration':'Add audio crossfade'} role={span?'slider':undefined}
    aria-valuemin={span?.duration?0:undefined} aria-valuemax={span?max:undefined} aria-valuenow={span?.duration}
    aria-valuetext={span?`${span.duration.toFixed(3)} seconds`:undefined} disabled={disabled||max<.001}
    data-hint={span?`Audio crossfade · ${span.duration.toFixed(3)} s · drag to resize · Delete to remove`:'Add audio crossfade'}
    onPointerDown={event=>{
      if(event.button!==0)return;
      event.stopPropagation();event.currentTarget.focus();event.currentTarget.setPointerCapture(event.pointerId);
      drag.current={id:event.pointerId,x:event.clientX,duration:span?.duration??Math.min(.25,max),
        direction:cut.after>=cut.before?1:-1,moved:false};
    }} onPointerMove={event=>{
      const state=drag.current;if(state?.id!==event.pointerId)return;
      event.stopPropagation();const delta=event.clientX-state.x;
      if(!state.moved&&Math.abs(delta)<3)return;
      state.moved=true;update(state.duration+state.direction*delta/zoom,true);
    }} onPointerUp={event=>{
      const state=drag.current;if(state?.id!==event.pointerId)return;
      event.stopPropagation();drag.current=undefined;
      if(state.moved)onEnd(false);else if(!span)update(.25,false);
    }} onLostPointerCapture={()=>{if(drag.current){drag.current=undefined;onEnd(true);}}}
    onPointerCancel={()=>{if(drag.current){drag.current=undefined;onEnd(true);}}}
    onClick={event=>{event.stopPropagation();if(!span&&event.detail===0)update(.25,false);}}
    onKeyDown={event=>{
      if(!span)return;
      if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Delete','Backspace','Home','End'].includes(event.key)){
        event.preventDefault();event.stopPropagation();
        if(['Delete','Backspace','Home'].includes(event.key))onEdit(0,false);
        else if(event.key==='End')update(max,false);
        else update(span.duration+(['ArrowRight','ArrowUp'].includes(event.key)?1:-1)*(event.shiftKey?.1:.01),false);
      }
    }}><GraphicEq fontSize="inherit"/></button>;
}
