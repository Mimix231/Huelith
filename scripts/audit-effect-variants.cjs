/* Render each complete family through the authoring compositor; don't count
 * two parameter sets as two looks if their visible results are the same. */
const {createCanvas,loadImage}=require('./video-canvas-runtime.cjs');
const path=require('node:path');
const {VIDEO_EFFECT_CATALOG}=require('../src/editor/video/effects/catalog.ts');
const {VIDEO_EFFECT_VARIANTS}=require('../src/editor/video/effect-variants.ts');
const {createLibraryVideoEffect,VIDEO_EFFECT_DESIGN_WIDTH}=require('../src/editor/video/effect-previews.ts');
const {validVideoEffects}=require('../src/editor/video/effects/types.ts');
const {processVideoEffects}=require('../src/editor/video/process-effects.ts');
const {compositeThroughMask}=require('../src/editor/video/clip-layout.ts');

const w=192,h=108;
function pixels(canvas){
  const c=createCanvas(w,h),ctx=c.getContext('2d');
  ctx.fillStyle='#242530';ctx.fillRect(0,0,w,h);ctx.drawImage(canvas,0,0);
  return ctx.getImageData(0,0,w,h).data;
}
function difference(a,b){
  let total=0,strong=0;
  for(let i=0;i<a.length;i+=4){
    const change=Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2]);
    total+=change;
    if(change>=12)strong++;
  }
  return total/a.length*.333333*4>=.08&&strong>=12;
}

async function main(){
  const root=path.join(__dirname,'..','public','video-library','previews');
  const [footage,matte]=await Promise.all(['night-run.png','night-run-cutout.png'].map(file=>loadImage(path.join(root,file))));
  const sample=(image,brightness,time)=>{
    const c=createCanvas(w,h),ctx=c.getContext('2d');
    ctx.filter=`brightness(${brightness})`;
    const x=Math.sin(time*8)*14;
    ctx.drawImage(image,x-Math.abs(x),0,w+Math.abs(x)*2,h);
    return c;
  };
  const fixture=(image,brightness,historyBrightness=brightness)=>{
    const source=sample(image,brightness,.65);
    return {source,base:pixels(source),context:{timestamp:.65,sourceTime:.65,frameIndex:20,fps:30,
      referenceWidth:VIDEO_EFFECT_DESIGN_WIDTH,previousFrame:async age=>sample(image,historyBrightness,Math.max(0,.65-age))}};
  };
  const fixtures=[fixture(footage,1),fixture(footage,1.9),fixture(matte,1),fixture(footage,.54)];
  const flicker=[fixture(footage,1.5,1),fixture(footage,.72,1)];
  if(new Set(VIDEO_EFFECT_VARIANTS.map(look=>look.id)).size!==VIDEO_EFFECT_VARIANTS.length||VIDEO_EFFECT_VARIANTS.length<22)
    throw Error('Every family must have Default and at least 21 named looks.');
  const requested=new Set(process.argv.slice(2)),issues=[];
  const catalog=VIDEO_EFFECT_CATALOG.filter(effect=>!requested.size||requested.has(effect.kind));
  if(!catalog.length)throw Error('No matching effect families');
  for(const descriptor of catalog){
    const samples=descriptor.kind==='video-deflicker'?flicker:fixtures;
    const rendered=[];
    const treatment=new Map();
    for(const look of VIDEO_EFFECT_VARIANTS){
      const effect=createLibraryVideoEffect(descriptor.kind,look.id);
      if(!validVideoEffects([effect]))throw Error(`Invalid look ${descriptor.kind}:${look.id}`);
      for(const field of descriptor.controls){
        const value=effect.parameters?.[field.key];
        if(value!==undefined&&(!Number.isFinite(value)||value<field.min||value>field.max)&&look.id!=='default'){
          const base=createLibraryVideoEffect(descriptor.kind).parameters?.[field.key];
          if(value!==base)throw Error(`${descriptor.kind}:${look.id} has an invalid ${field.key}`);
        }
      }
      const {mask,...core}=effect;
      const key=JSON.stringify({...core,id:undefined});
      if(!treatment.has(key))treatment.set(key,await Promise.all(samples.map(({source,context})=>
        processVideoEffects(source,[core],context))));
      rendered.push(treatment.get(key).map((output,index)=>pixels(mask?
        compositeThroughMask(samples[index].source,output,mask,samples[index].context.timestamp):output)));
    }
    const issuesBefore=issues.length;
    for(let i=1;i<rendered.length;i++){
      const name=`${descriptor.kind}:${VIDEO_EFFECT_VARIANTS[i].id}`;
      if(!rendered[i].some((frame,k)=>difference(frame,samples[k].base))){issues.push(`${name} has no visible treatment`);continue;}
      const duplicate=rendered.findIndex((previous,j)=>j<i&&!rendered[i].some((frame,k)=>difference(frame,previous[k])));
      if(duplicate>=0)issues.push(`${name} is too close to ${VIDEO_EFFECT_VARIANTS[duplicate].id}`);
    }
    if(issues.length>issuesBefore)console.log(issues.slice(issuesBefore).join('\n'));
  }
  console.log(`Audited ${catalog.length*(VIDEO_EFFECT_VARIANTS.length-1)} non-default variations on four fixtures (${issues.length} findings).`);
  if(issues.length)process.exitCode=1;
}
main().catch(error=>{console.error(error);process.exitCode=1;});
