const {test}=require('node:test');
require('../scripts/video-canvas-runtime.cjs');
const clipLayout=require('../src/editor/video/clip-layout.ts');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const {Canvas}=require('skia-canvas');
const root=path.resolve(__dirname,'..');
function load(file,deps){
  const code=ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{
    fileName:file,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const mod={exports:{}};
  new Function('module','exports','require',code)(mod,mod.exports,id=>{
    if(!(id in deps))throw Error(`Missing test dependency ${id} for ${file}`);
    return deps[id];
  });
  return mod.exports;
}
function poolWithVideo(probeFails=false){
  const created=[];
  const pool=load('src/editor/video/preview-media-sources.ts',{
    '../canvas-surface':{createSurface:()=>{const surface={width:0,height:0,getContext(){return {
      drawImage(){},clearRect(){},getImageData(){if(probeFails)throw Error('tainted');return {data:new Uint8ClampedArray(4)};},putImageData(){},
    };}};created.push(surface);return surface;}},
    './media-assets':{mediaUrl:async asset=>asset.path},
    './raster-media':{loadRasterMedia:async()=>null,GifSource:class GifSource{}},
    './library':{resolvedAssetPath:async asset=>asset.path},
    './native-media':{isNativeMediaDesktop:()=>false},
    './native-frame-renderer':{},
    './playback-transport':load('src/editor/video/playback-transport.ts'),
  }).PreviewMediaSources;
  const reader=new pool(),video={currentTime:0,duration:20,paused:true,seeking:false,
    videoWidth:1920,videoHeight:1080,readyState:4,playbackRate:1,
    play:async function(){this.paused=false;},pause(){this.paused=true;},removeAttribute(){},load(){}};
  reader.initialize=async(_asset,identity)=>({identity,kind:'video',width:1920,height:1080,video});
  const asset={id:'a',kind:'video',name:'A',path:'a.mp4',width:1920,height:1080,duration:20,frameRate:60};
  return {reader,video,asset,created};
}
test('Canvas2D direct decoder returns the live video element with one tiny origin test, not an HD canvas per frame',async()=>{
  const {reader,asset,video,created}=poolWithVideo();
  for(let i=0;i<120;i++){
    const image=await reader.frameDirect(asset,i/60,true,undefined,1,'clip');
    assert.equal(image,video);
  }
  assert.equal(created.length,1,'one tiny origin probe, never a full-video copy');
  assert.equal(created[0].width,1);assert.equal(created[0].height,1);
  reader.close();
});
test('a tainted video fails safely before it can touch the composite target',async()=>{
  const {reader,asset}=poolWithVideo(true);
  await assert.rejects(reader.frameDirect(asset,0,false,undefined,1,'clip'),/tainted/);
  reader.close();
});

const frameSource=new Canvas(320,180);
const pattern=frameSource.getContext('2d');
pattern.fillStyle='#221c42';pattern.fillRect(0,0,320,180);
pattern.fillStyle='#f7a84a';pattern.fillRect(12,22,136,117);
pattern.fillStyle='#6cc9da';pattern.fillRect(111,49,180,84);
pattern.clearRect(131,67,27,33);
const asset={id:'footage',kind:'video',path:'footage.mp4',name:'Footage',width:320,height:180};
const clip={id:'clip',assetId:'footage',trackId:'video',start:0,duration:2,sourceIn:0,opacity:1,
  x:0,y:0,scale:1,rotation:0,fit:'fit',fadeIn:0,fadeOut:0};
const track={id:'video',kind:'video',muted:false};
let createdSurfaces=0;
const compositor=load('src/editor/video/preview-frame-compositor.ts',{
  './timeline':{activeClips:(scene,t)=>scene.clips.filter(c=>c.start<=t&&t<c.start+c.duration),opacityAt:c=>c.opacity??1},
  './preview-render-contract':{createVideoRenderContract:()=>({}),visibleVideoOperations:(c,t)=>c.timeline.clips.filter(x=>x.start<=t&&t<x.start+x.duration).map(clip=>({clip,trackIndex:0}))},
  './clip-layout':clipLayout,
  './clip-timing':{sourceTimeAt:(c,t)=>(c.sourceIn??0)+t,playbackRateAt:()=>1},
  './motion':{transformAt:c=>({x:c.x??0,y:c.y??0,scale:c.scale??1,scaleY:c.scaleY??c.scale??1,rotation:c.rotation??0})},
  './process-effects':{processVideoEffects:async c=>c},
  './graphics':{drawVideoShape:()=>{}},'./text-renderer':{drawVideoText:()=>{}},
  './chroma-key':{keyRgba:()=>{}},'./transition-placement':{authoredTransitions:()=>[]},
  './render-transition':{renderVideoTransition:async a=>a},
  './smart-footage':{matteAt:()=>new Canvas(160,90),motionAt:()=>({x:0,y:0})},
  './export-static-scene':{canReuseStaticProcessedClip:()=>false},
  '../canvas-surface':{createSurface:()=>{createdSurfaces++;return new Canvas(160,90);}},
});
const sources={frame:async()=>frameSource,frameDirect:async()=>frameSource,pauseUnused:()=>{}};
function contract(c,transparent=false){return {version:1,width:160,height:90,designWidth:320,fps:60,transparent,
  timeline:{assets:[asset],tracks:[track],clips:c,background:'#07111d'}};}
function pixels(canvas){return canvas.getContext('2d').getImageData(0,0,160,90).data;}
function samePixels(a,b){const x=pixels(a),y=pixels(b);assert.equal(x.length,y.length);let errors=0;
  for(let i=0;i<x.length;i++)if(Math.abs(x[i]-y[i])>1)errors++;
  assert.equal(errors,0,`${errors} pixel-channel differences`);
}
test('half-resolution direct video matches the full Canvas2D reference for ordinary footage',async()=>{
  const fast=await compositor.renderBrowserPreviewFrame(contract([clip]),.15,sources,true);
  const old=await compositor.renderBrowserPreviewFrame(contract([{...clip,keyframes:[{parameter:'opacity',time:0,value:1}]}]),.15,sources,true);
  samePixels(fast,old);
});
test('retained root buffer survives 120 frames without allocating full-size intermediate video layers',async()=>{
  const reused=new Canvas(160,90),start=createdSurfaces;
  for(let i=0;i<120;i++){
    const rendered=await compositor.renderBrowserPreviewFrame(contract([clip]),i/60,sources,true,undefined,undefined,reused);
    assert.equal(rendered,reused);
  }
  assert.equal(createdSurfaces,start,'direct rendering draws into the retained root buffer without any createSurface() calls');
  await compositor.renderBrowserPreviewFrame(contract([]),2.3,sources,false,undefined,undefined,reused);
  const expected=new Canvas(160,90);
  const ctx=expected.getContext('2d');ctx.fillStyle='#07111d';ctx.fillRect(0,0,160,90);
  samePixels(reused,expected);
});
test('transparent output is cleared on each reused frame (no ghosted previous clip)',async()=>{
  const reused=new Canvas(160,90);
  await compositor.renderBrowserPreviewFrame(contract([clip],true),.1,sources,false,undefined,undefined,reused);
  await compositor.renderBrowserPreviewFrame(contract([],true),2.2,sources,false,undefined,undefined,reused);
  const data=pixels(reused);
  assert.equal(data.every(value=>value===0),true);
});
test('anchor, crop, effects, opacity and transforms cannot accidentally use direct source rendering',()=>{
  assert.equal(compositor.canDirectCompositeClip(clip,asset,'video',160,90,1),true);
  assert.equal(compositor.canDirectCompositeClip({...clip,effects:[{enabled:false}]},asset,'video',160,90,1),true,'disabled effects must not penalize playback');
  for(const change of [{anchorX:0},{crop:{x:0,y:0,width:.5,height:1}},{opacity:.8},
    {effects:[{enabled:true}]},{scale:1.1},{mask:{}},{smart:{}},{rotation:4},
    {chromaKey:{}},{keyframes:[{time:0}]}]){
    assert.equal(compositor.canDirectCompositeClip({...clip,...change},asset,'video',160,90,1),false,JSON.stringify(change));
  }
});

test('live Canvas2D skips duplicate decoder lookahead; standalone previews retain default prewarming',async()=>{
  let warm=0;const reader={...sources,prepareUpcoming(){warm++;}};
  const reused=new Canvas(160,90);
  await compositor.renderBrowserPreviewFrame(contract([clip]),.1,reader,true,undefined,undefined,reused,false);
  assert.equal(warm,0,'VideoPreviewCanvas owns lookahead for active playback');
  await compositor.renderBrowserPreviewFrame(contract([clip]),.2,reader,true);
  assert.equal(warm,1,'other standalone frame readers retain their prewarm behavior');
});

test('plain single-source gameplay remains Canvas2D-first; fades, titles and overlays can start the GPU path',()=>{
  assert.equal(compositor.canvas2dDirectScene(contract([clip]),.5),true);
  assert.equal(compositor.canvas2dDirectScene(contract([{...clip,fadeIn:.2}]),.5),false);
  assert.equal(compositor.canvas2dDirectScene(contract([clip,{...clip,id:'overlay',start:0}]),.5),false);
  assert.equal(compositor.canvas2dDirectScene(contract([clip],true),.5),true);
});

test('compatibility export keeps the original scaled two-stage compositor when not playing',async()=>{
  const ref={frame:async()=>frameSource,frameDirect:async()=>{throw Error('No direct media for compatibility export');},pauseUnused(){} };
  const result=await compositor.renderBrowserPreviewFrame(contract([clip]),.6,ref,false);
  assert.equal(result.width,160);assert.equal(result.height,90);
});
