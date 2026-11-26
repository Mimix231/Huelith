/** Synthetic scheduling benchmark, not a real decoder/GPU FPS measurement.
 * Demonstrates that a new Play generation interrupts a pending paused edit
 * rather than waiting for its long-running decode/seek to finish. */
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const source=fs.readFileSync(path.join(__dirname,'../src/editor/video/preview-render-queue.ts'),'utf8');
const compiled=ts.transpileModule(source,{fileName:'preview-render-queue.ts',compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const mod={exports:{}};
new Function('module','exports',compiled)(mod,mod.exports);
const {PreviewRenderQueue}=mod.exports;
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function run(){
  let firstAborted=false;
  let completedAt=0;
  const queue=new PreviewRenderQueue(async(request,signal)=>{
    if(request.mode==='editing'){
      await Promise.race([wait(220),new Promise(resolve=>signal.addEventListener('abort',()=>{
        firstAborted=true;resolve();
      },{once:true}))]);
    }else await wait(6);
    return request.key;
  },(result)=>{if(result==='play')completedAt=performance.now();},()=>{});
  queue.request({key:'paused',revision:1,generation:1,seconds:0,mode:'editing',payload:null});
  await wait(10);
  const started=performance.now();
  queue.request({key:'play',revision:1,generation:2,seconds:0,mode:'playback',payload:null});
  for(let i=0;i<100&&!completedAt;i++)await wait(5);
  queue.close();
  if(!firstAborted||!completedAt)throw Error('Play failed to supersede the previous editing frame');
  console.log(`Synthetic queued-frame handoff: ${(completedAt-started).toFixed(1)} ms after Play (paused edit would otherwise take up to 220 ms)`);
  console.log('Not a Huelith gameplay startup latency or GPU rendering FPS benchmark.');
}
run().catch(error=>{console.error(error);process.exitCode=1;});
