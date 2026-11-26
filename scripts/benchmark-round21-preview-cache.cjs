#!/usr/bin/env node
/** Synthetic transition-index benchmark only. Does not claim GPU/playback FPS. */
const fs=require('node:fs');
const path=require('node:path');
const {performance}=require('node:perf_hooks');
const ts=require('typescript');
const root=path.join(__dirname,'..');
function importTs(file,deps={}){
  const source=fs.readFileSync(path.join(root,file),'utf8');
  const js=ts.transpileModule(source,{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const module={exports:{}};
  new Function('module','exports','require',js)(module,module.exports,name=>{
    if(!(name in deps))throw Error(`Unexpected dependency: ${name}`);
    return deps[name];
  });
  return module.exports;
}
const {authoredTransitions}=importTs('src/editor/video/transition-placement.ts',{
  './timeline-grid':{frameTime:(s,fps)=>Math.round(s*fps)/fps},
});
function timeline(){
  const tracks=[{id:'main',kind:'video',muted:false}];
  const clips=Array.from({length:800},(_,i)=>({id:`scene-${i}`,trackId:'main',start:i*2,duration:2,
    ...(i%8===0?{transitionOut:{placement:'end',duration:.25}}:{}),
  }));
  return {tracks,clips,assets:[]};
}
const scene=timeline();
const frames=600;
const first=performance.now();
for(let i=0;i<frames;i++)authoredTransitions({...scene},60); // new identity forces rebuild
const rebuilt=performance.now()-first;
const next=performance.now();
for(let i=0;i<frames;i++)authoredTransitions(scene,60); // immutable playback snapshot
const reused=performance.now()-next;
const spans=authoredTransitions(scene,60).length;
console.log(`Huelith synthetic preview compilation benchmark: ${scene.clips.length} clips, ${spans} authored transitions, ${frames} frame requests.`);
console.log(`Uncached/new-scene recomputation: ${rebuilt.toFixed(1)} ms total`);
console.log(`Stable-scene transition reuse:  ${reused.toFixed(1)} ms total`);
console.log('These numbers measure transition span compilation only, NOT video decoding, rendering, video FPS, or MP4 export speed.');
