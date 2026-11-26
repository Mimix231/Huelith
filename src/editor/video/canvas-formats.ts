import type {VideoProject} from '../project-hub';
import {MAIN_SEQUENCE} from './sequences';
import {frameFootageForCanvas} from './clip-layout';

export type CanvasSize={width:number;height:number};
export const CANVAS_FORMATS = [
  {label:'16:9',width:1920,height:1080,hint:'Widescreen'},
  {label:'4:3',width:1440,height:1080,hint:'Classic'},
  {label:'2.35:1',width:1880,height:800,hint:'Cinema'},
  {label:'2:1',width:1920,height:960,hint:'Wide'},
  {label:'1.85:1',width:1998,height:1080,hint:'Cinema flat'},
  {label:'9:16',width:1080,height:1920,hint:'Shorts, TikTok and Reels'},
  {label:'3:4',width:1080,height:1440,hint:'Portrait'},
  {label:'19.5:9 phone',width:972,height:2106,hint:'Tall phone'},
  {label:'1:1',width:1080,height:1080,hint:'Square'},
] as const;

export function validDeliverySize({width,height}:CanvasSize){
  return Number.isInteger(width)&&Number.isInteger(height)&&width%2===0&&height%2===0&&
    width>=16&&width<=3840&&height>=16&&height<=2160;
}

export function changeCanvasFormat(project:VideoProject,format:CanvasSize|'original'):VideoProject{
  const sequence=project.sequence??MAIN_SEQUENCE;
  const original=sequence.formatOrigin??{width:project.width,height:project.height};
  const size=format==='original'?original:format;
  if(format!=='original'&&!validDeliverySize(size))throw Error('Use even dimensions between 16 × 16 and 3840 × 2160.');
  if(size.width===project.width&&size.height===project.height)return project;
  const aspectChanged=size.width*project.height!==size.height*project.width;
  const originalAspect=size.width*original.height===size.height*original.width;
  const timeline=project.timeline&&aspectChanged
    ?frameFootageForCanvas(project.timeline,originalAspect?'restore':'fill'):project.timeline;
  return {...project,width:size.width,height:size.height,timeline,sequence:{...sequence,formatOrigin:original}};
}
