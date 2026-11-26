import {useEffect,useRef,type RefObject} from 'react';

export default function VideoAmbientLight({workspace,suspended}:{workspace:RefObject<HTMLElement|null>;suspended:boolean}){
  const light=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const root=workspace.current,element=light.current;
    if(!root||!element||suspended)return;
    const motion=window.matchMedia('(prefers-reduced-motion: reduce)');
    let scheduled=0,x=0,y=0;
    function fade(){
      cancelAnimationFrame(scheduled);scheduled=0;
      element!.removeAttribute('data-active');
    }
    function move(event:PointerEvent){
      if(motion.matches||event.pointerType==='touch'||event.buttons){fade();return;}
      x=event.clientX;y=event.clientY;
      if(scheduled)return;
      scheduled=requestAnimationFrame(()=>{
        scheduled=0;
        const bounds=root!.getBoundingClientRect();
        element!.style.transform=`translate3d(${x-bounds.left}px,${y-bounds.top}px,0) translate(-50%,-50%)`;
        element!.setAttribute('data-active','');
      });
    }
    root.addEventListener('pointermove',move,{passive:true});
    root.addEventListener('pointerdown',fade);
    root.addEventListener('pointerleave',fade);
    window.addEventListener('blur',fade);
    motion.addEventListener('change',fade);
    return()=>{
      fade();root.removeEventListener('pointermove',move);root.removeEventListener('pointerdown',fade);
      root.removeEventListener('pointerleave',fade);window.removeEventListener('blur',fade);
      motion.removeEventListener('change',fade);
    };
  },[workspace,suspended]);
  return <div ref={light} className="hv-ambient-light" aria-hidden="true"/>;
}
