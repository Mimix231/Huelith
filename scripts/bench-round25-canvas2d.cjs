/** Synthetic Canvas2D raster-copy benchmark. This does not decode an MP4 or
 * simulate WebView2/Windows driver latency: it isolates redundant blits and
 * temporary full-resolution allocations removed by Round 25. */
const {Canvas}=require('skia-canvas');
const {performance}=require('node:perf_hooks');
const iterations=Math.max(10,Math.min(600,Number(process.argv[2])||120));
const source=new Canvas(1920,1080),ctx=source.getContext('2d');
ctx.fillStyle='#314c74';ctx.fillRect(0,0,1920,1080);
ctx.fillStyle='#f1b254';ctx.fillRect(200,190,1100,650);
const width=960,height=540;
function legacy(){
  const original=new Canvas(1920,1080);original.getContext('2d').drawImage(source,0,0);
  const layer=new Canvas(width,height);layer.getContext('2d').drawImage(original,0,0,width,height);
  const scene=new Canvas(width,height),sc=scene.getContext('2d');
  sc.fillStyle='#000000';sc.fillRect(0,0,width,height);sc.drawImage(layer,0,0);
  visible.getContext('2d').drawImage(scene,0,0);
}
const visible=new Canvas(width,height),retained=new Canvas(width,height),rctx=retained.getContext('2d');
function optimized(){
  rctx.clearRect(0,0,width,height);rctx.fillStyle='#000000';rctx.fillRect(0,0,width,height);
  rctx.drawImage(source,0,0,1920,1080,0,0,width,height);
  visible.getContext('2d').drawImage(retained,0,0);
}
function run(fn){for(let i=0;i<5;i++)fn();const start=performance.now();
  for(let i=0;i<iterations;i++)fn();return performance.now()-start;}
// Alternate order to reduce benchmark bias; print both trials so results can
// be compared without asserting any GPU/real-time performance guarantee.
const a=run(legacy),b=run(optimized),c=run(optimized),d=run(legacy);
const originalMs=(a+d)/(2*iterations),optimizedMs=(b+c)/(2*iterations);
console.log(JSON.stringify({kind:'synthetic-skia-canvas-copy-only',resolution:'960x540',source:'1920x1080',frames:iterations,
  referenceMsPerFrame:Number(originalMs.toFixed(3)),optimizedMsPerFrame:Number(optimizedMs.toFixed(3)),
  ratio:Number((originalMs/optimizedMs).toFixed(2)),
  note:'No video decoding, time-dependent effects, audio, display vsync, GPU contention, or WebView2; not actual Huelith FPS.'},null,2));
