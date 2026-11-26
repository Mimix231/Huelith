/** Exercise the shipped processors, including every scalar control boundary.
 * Does not replace artistic review with a pixel-change count. Retains the
 * exact operation/settings/fixture for any inert or failed control. */
const {createCanvas,loadImage}=require('./video-canvas-runtime.cjs');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {VIDEO_EFFECT_CATALOG}=require('../src/editor/video/effects/catalog.ts');
const {createLibraryVideoEffect}=require('../src/editor/video/effect-previews.ts');
const {processVideoEffects}=require('../src/editor/video/process-effects.ts');
const {markImmutableEffectSource}=require('../src/editor/immutable-effect-sources.ts');
const folder=process.env.HUELITH_VIDEO_AUDIT_DIR||path.join(os.tmpdir(),'Huelith-v03-20261120-before');
const bytes=canvas=>canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
const same=(a,b)=>a.length===b.length&&a.every((value,index)=>value===b[index]);
async function main(){
  const opaque=await loadImage(path.resolve('public/video-library/previews/night-run.png'));
  const alpha=await loadImage(path.resolve('public/video-library/previews/night-run-cutout.png'));
  const fixtures=[];
  for(const [name,image] of [['artwork',opaque],['alpha',alpha]]){
    const canvas=createCanvas(192,108);canvas.getContext('2d').drawImage(image,0,0,192,108);
    markImmutableEffectSource(canvas);fixtures.push({name,canvas});
  }
  const title=createCanvas(192,108),ctx=title.getContext('2d');
  ctx.fillStyle='#d4b6ff';ctx.font='bold 26px sans-serif';ctx.textAlign='center';ctx.fillText('Huelith',96,64);
  markImmutableEffectSource(title);fixtures.push({name:'title',canvas:title});
  if(fs.existsSync(path.join(folder,'gameplay.png'))){
    const image=await loadImage(path.join(folder,'gameplay.png')),canvas=createCanvas(192,108);
    canvas.getContext('2d').drawImage(image,0,0,192,108);markImmutableEffectSource(canvas);fixtures.push({name:'gameplay',canvas});
  }
  let calls=0;const failures=[],inert=[],results=[];
  const context={timestamp:1,sourceTime:1,frameIndex:60,fps:60,referenceWidth:960,
    previousFrame:async age=>{
      const c=createCanvas(192,108),ctx=c.getContext('2d');ctx.drawImage(opaque,-age*45,0,192,108);return c;
    }};
  for(const descriptor of VIDEO_EFFECT_CATALOG){
    const effect=createLibraryVideoEffect(descriptor.kind);
    if(effect.kind==='backdrop')effect.parameters={...effect.parameters,backdropMode:'gradient',stops:[
      {position:0,color:'#301247',opacity:1},{position:1,color:'#cdb7ff',opacity:1}]};
    // An interior, non-quadrant probe distinguishes periodic angles/phases
    // whose minimum, midpoint and maximum intentionally render identically.
    const probe=(min,max)=>min+(max-min)*.37;
    const variations=[{name:'amount',low:{...effect,amount:descriptor.min},high:{...effect,amount:descriptor.max},mid:{...effect,amount:probe(descriptor.min,descriptor.max)}},
      ...descriptor.controls.filter(c=>Number.isFinite(c.min)&&Number.isFinite(c.max)&&c.min!==c.max)
        .map(c=>({name:c.key,low:{...effect,parameters:{...effect.parameters,[c.key]:c.min}},high:{...effect,parameters:{...effect.parameters,[c.key]:c.max}},mid:{...effect,parameters:{...effect.parameters,[c.key]:probe(c.min,c.max)}}}))];
    for(const variant of variations){
      let changed=false;
      for(const fixture of fixtures){
        try{
          const low=await processVideoEffects(fixture.canvas,[variant.low],context);calls++;
          const lowBytes=Buffer.from(bytes(low));
          const high=await processVideoEffects(fixture.canvas,[variant.high],context);calls++;
          if(low.width!==192||low.height!==108||high.width!==192||high.height!==108)throw Error('Processor changed frame dimensions');
          if(!same(lowBytes,bytes(high)))changed=true;
          else{const middle=await processVideoEffects(fixture.canvas,[variant.mid],context);calls++;
            if(!same(lowBytes,bytes(middle)))changed=true;}
        }catch(error){failures.push({effect:effect.kind,control:variant.name,fixture:fixture.name,error:String(error)});}
      }
      const result={effect:effect.kind,label:descriptor.label,control:variant.name,changed};results.push(result);
      if(!changed)inert.push(result);
    }
  }
  fs.mkdirSync(folder,{recursive:true});
  const report={generated:new Date().toISOString(),effects:VIDEO_EFFECT_CATALOG.length,fixtures:fixtures.map(f=>f.name),calls,failures,inert,results};
  fs.writeFileSync(path.join(folder,'scalar-catalog-audit.json'),JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify({effects:report.effects,fixtures:report.fixtures,calls,failures,inert},null,2));
  if(failures.length)process.exitCode=1;
}
main().catch(error=>{console.error(error);process.exitCode=1;});
