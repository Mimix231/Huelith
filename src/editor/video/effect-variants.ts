import {VIDEO_EFFECT_LOOKUP} from './effects/catalog';
import type {VideoEffect} from './effects/types';
import type {ClipMask} from './studio-types';

type Region=[x:number,y:number,width:number,height:number];
type Look={id:string;name:string;description:string;shape:'rectangle'|'ellipse';region:Region;feather:number;
  invert?:boolean;rotation?:number;profile?:'fine'|'wide'};

// Each treatment answers a different compositing need. Spatial controls also
// make one-knob effects such as Invert useful without cloning their processors.
const TREATMENTS:readonly Look[]=[
  {id:'subject-spot',name:'Subject spot',description:'Treat a small centered focal area.',shape:'ellipse',region:[.28,.19,.44,.62],feather:.04,profile:'fine'},
  {id:'portrait-pool',name:'Portrait pool',description:'Keep the treatment around a tall central subject.',shape:'ellipse',region:[.21,.05,.58,.90],feather:.10},
  {id:'vista',name:'Wide stage',description:'Spread the effect across a broad horizontal subject.',shape:'ellipse',region:[.08,.24,.84,.52],feather:.07,profile:'wide'},
  {id:'edge-frame',name:'Edge frame',description:'Treat the perimeter and leave the middle clear.',shape:'rectangle',region:[.16,.17,.68,.66],feather:.045,invert:true},
  {id:'halo',name:'Soft surround',description:'Wrap the corners around an untreated oval center.',shape:'ellipse',region:[.17,.12,.66,.76],feather:.11,invert:true,profile:'wide'},
  {id:'upper-sweep',name:'Sky sweep',description:'Sweep from the top into an untreated lower frame.',shape:'rectangle',region:[0,0,1,.41],feather:.12,profile:'wide'},
  {id:'floor-wash',name:'Floor wash',description:'Treat the lower foreground with a soft boundary.',shape:'rectangle',region:[0,.60,1,.40],feather:.10,profile:'wide'},
  {id:'left-third',name:'Left third',description:'Aim at a subject on the left side.',shape:'rectangle',region:[0,0,.37,1],feather:.055},
  {id:'right-third',name:'Right third',description:'Aim at a subject on the right side.',shape:'rectangle',region:[.63,0,.37,1],feather:.055},
  {id:'side-wings',name:'Side wings',description:'Treat both sides and protect a vertical center column.',shape:'rectangle',region:[.31,0,.38,1],feather:.06,invert:true},
  {id:'top-bottom',name:'Cinematic bands',description:'Treat the top and bottom, leaving the center untouched.',shape:'rectangle',region:[0,.24,1,.52],feather:.02,invert:true,profile:'fine'},
  {id:'left-focus',name:'Left spotlight',description:'Isolate a speaker or object at center-left.',shape:'ellipse',region:[.04,.18,.43,.65],feather:.09},
  {id:'right-focus',name:'Right spotlight',description:'Isolate a speaker or object at center-right.',shape:'ellipse',region:[.53,.18,.43,.65],feather:.09},
  {id:'upper-left',name:'Top-left accent',description:'Confine the effect to the upper-left corner.',shape:'ellipse',region:[0,0,.48,.53],feather:.035,profile:'fine'},
  {id:'upper-right',name:'Top-right accent',description:'Confine the effect to the upper-right corner.',shape:'ellipse',region:[.52,0,.48,.53],feather:.035,profile:'fine'},
  {id:'lower-left',name:'Bottom-left accent',description:'Confine the effect to the lower-left corner.',shape:'ellipse',region:[0,.47,.48,.53],feather:.035,profile:'fine'},
  {id:'lower-right',name:'Bottom-right accent',description:'Confine the effect to the lower-right corner.',shape:'ellipse',region:[.52,.47,.48,.53],feather:.035,profile:'fine'},
  {id:'slash-up',name:'Rising slash',description:'Draw a tilted stripe rising across the frame.',shape:'rectangle',region:[0,.35,1,.30],rotation:-25,feather:.045},
  {id:'slash-down',name:'Falling slash',description:'Draw a tilted stripe falling across the frame.',shape:'rectangle',region:[0,.35,1,.30],rotation:25,feather:.045},
  {id:'center-line',name:'Center lane',description:'Treat a narrow strip through the middle of the action.',shape:'rectangle',region:[0,.43,1,.14],feather:.018,profile:'fine'},
  {id:'vertical-slit',name:'Vertical lane',description:'Draw attention to a slim center column.',shape:'rectangle',region:[.42,0,.16,1],feather:.02,profile:'fine'},
];
const DEFAULT_LOOK={id:'default',name:'Default',description:'Use the original full-frame library settings.'};
export const VIDEO_EFFECT_VARIANTS:readonly {id:string;name:string;description:string}[]=[DEFAULT_LOOK,...TREATMENTS];

export function effectVariantExists(id:string){return id==='default'||TREATMENTS.some(look=>look.id===id);}

export function applyEffectVariant(base:VideoEffect,id:string):VideoEffect{
  if(id==='default')return base;
  const look=TREATMENTS.find(item=>item.id===id),descriptor=VIDEO_EFFECT_LOOKUP.get(base.kind);
  if(!look||!descriptor)throw Error('This effect variation is unavailable.');
  const [x,y,width,height]=look.region;
  const mask:ClipMask={shape:look.shape,region:{x,y,width,height},feather:look.feather,
    ...(look.rotation?{rotation:look.rotation}:{}),...(look.invert?{invert:true}:{})};
  const parameters={...base.parameters};
  let amount=base.amount;
  const centerX=(x+width/2)*100,centerY=(y+height/2)*100;
  const steer=['vignette','video-focus-rack','sig_18','atelier_1_8','atelier_4_7','atelier_7_11'].includes(base.kind);
  if(steer){
    if(descriptor.controls.some(control=>control.key==='centerX'))parameters.centerX=look.invert?50:centerX;
    if(descriptor.controls.some(control=>control.key==='centerY'))parameters.centerY=look.invert?50:centerY;
  }
  if(base.kind==='balance'){
    const warm=look.region[1]>=.4||look.shape==='ellipse';
    const weight=look.profile==='fine'?.7:1;
    Object.assign(parameters,warm?{shadowsBlue:-35*weight,midtonesRed:42*weight,highlightsRed:30*weight}
      :{shadowsBlue:45*weight,midtonesRed:-32*weight,highlightsBlue:26*weight});
  }
  if(base.kind==='texture'){
    amount=Math.min(descriptor.max,165);
    parameters.radius=look.id==='center-line'?44:look.profile==='fine'?9:look.profile==='wide'?18:13;
  }
  if(base.kind==='aurora'||base.kind==='sig_10'){
    Object.assign(parameters,{angle:(centerX-50)*2.8+(look.rotation??0)});
    parameters.bands=base.kind==='sig_10'?Math.round(30+centerY*.6):Math.round(4+centerY*.08);
    amount=Math.min(descriptor.max,95);
  }
  if(base.kind==='sig_10'&&look.id==='center-line')Object.assign(parameters,{angle:0,bands:94,opacity:100});
  if(base.kind==='sig_18'){
    parameters.radius=look.id==='top-bottom'?170:look.invert?115:72;
    if(look.invert)parameters.opacity=100;
  }
  if(base.kind==='atelier_0_8')parameters.colorMix=look.invert?look.shape==='ellipse'?90:8:66;
  if(base.kind==='atelier_1_3')Object.assign(parameters,{angle:look.id==='right-focus'?-35:(centerY-50)*3+(centerX-50)*.5,
    frequency:look.profile==='fine'?85:54,colorMix:look.profile==='fine'?92:24});
  if(base.kind==='atelier_4_7')Object.assign(parameters,{
    frequency:look.invert?42:Math.max(14,Math.min(122,width*122)),angle:look.rotation??0,
    ...(look.id==='top-bottom'?{centerY:18}:look.id==='halo'?{centerX:86,centerY:24}:look.invert?{centerX:13}:{}),
  });
  if(base.kind==='atelier_6_4')Object.assign(parameters,{angle:Math.max(-180,Math.min(180,(53-(look.invert?14:centerY))*3.6)),frequency:108});
  if(base.kind==='atelier_7_11')Object.assign(parameters,{angle:centerX<45?168:centerX>55?-10:75,
    frequency:look.profile==='fine'?75:110});
  // Select fine/broad settings where those controls are authored for the
  // renderer. Leave colors, thresholds and neutral controls alone.
  if(look.profile)for(const control of descriptor.controls){
    if(!['radius','radiusY','history','grainSize','softness','diffusion'].includes(control.key))continue;
    const current=parameters[control.key as keyof typeof parameters];
    if(typeof current!=='number'||current===0)continue;
    const tuned=current*(look.profile==='fine'?.75:1.28);
    Object.assign(parameters,{[control.key]:Math.max(control.min,Math.min(control.max,tuned))});
  }
  return {...base,amount,parameters,mask};
}
