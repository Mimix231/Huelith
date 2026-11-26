const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const root=path.resolve(__dirname,'..');
function source(file){return fs.readFileSync(path.join(root,file),'utf8');}
function load(file,deps={}){
  const js=ts.transpileModule(source(file),{fileName:file,reportDiagnostics:true,
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}});
  assert.deepEqual((js.diagnostics??[]).filter(item=>item.category===ts.DiagnosticCategory.Error),[],file);
  const module={exports:{}};
  new Function('module','exports','require',js.outputText)(module,module.exports,name=>{
    if(!(name in deps))throw Error(`Unmocked dependency ${name} in ${file}`);
    return deps[name];
  });
  return module.exports;
}
const nativePlayback=load('src/editor/video/playback-transport.ts');
function makeSourcePool(){
  class Surface{
    width=0;height=0;
    getContext(){return {clearRect(){},drawImage(){},getImageData(){return {data:new Uint8ClampedArray(4)};}};}
  }
  class GifSource{}
  const {PreviewMediaSources}=load('src/editor/video/preview-media-sources.ts',{
    '../canvas-surface':{createSurface:()=>new Surface()},
    './media-assets':{mediaUrl:async asset=>asset.path},
    './raster-media':{loadRasterMedia:async()=>null,GifSource},
    './library':{resolvedAssetPath:async asset=>asset.path},
    './native-media':{isNativeMediaDesktop:()=>false},
    './native-frame-renderer':{},
    './playback-transport':nativePlayback,
  });
  const pool=new PreviewMediaSources(),instances=[];
  pool.initialize=async(asset,identity)=>{
    const video={paused:true,playbackRate:1,duration:60,seeking:false,readyState:4,
      videoWidth:32,videoHeight:18,seekCount:0,playCount:0,pauseCount:0,
      async play(){this.paused=false;this.playCount++;},
      pause(){this.paused=true;this.pauseCount++;},load(){},removeAttribute(){},
    };
    let current=0;
    Object.defineProperty(video,'currentTime',{get(){return current;},set(value){current=value;video.seekCount++;}});
    instances.push({identity,video,asset});pool.videos.add(video);
    return {identity,kind:'video',width:32,height:18,video};
  };
  return {pool,instances,asset:(revision=0,path='game.mp4')=>({id:'original',path,name:path,
    kind:'video',duration:60,width:32,height:18,frameRate:60,revision})};
}

test('splitting footage hands an inactive decoder to the new clip without reopening the MP4',async()=>{
  const {pool,instances,asset}=makeSourcePool();
  pool.pauseUnused(new Set(['left']));
  await pool.frame(asset(),4,true,undefined,1,'left');
  pool.pauseUnused(new Set(['right']));
  await pool.frame(asset(),4.02,true,undefined,1,'right');
  assert.equal(instances.length,1,'the same file should not open a second decoder at a cut');
  assert.equal(pool.stats.decoders,1);
  assert.equal(pool.stats.decoderHandoffs,1);
  assert.equal(instances[0].video.playCount,1,'continuous playback survives a same-source cut');
  assert.equal(instances[0].video.seekCount,1,'the cut does not flush the decoded GOP');
  pool.close();
});

test('two simultaneous layers of the same media retain independent decoders and times',async()=>{
  const {pool,instances,asset}=makeSourcePool();
  pool.pauseUnused(new Set(['lower','upper']));
  await pool.frame(asset(),1,false,undefined,1,'lower');
  await pool.frame(asset(),14,false,undefined,1,'upper');
  assert.equal(instances.length,2);
  assert.equal(instances[0].video.currentTime,1);
  assert.equal(instances[1].video.currentTime,14);
  assert.equal(pool.stats.decoderHandoffs,0);
  pool.close();
});

test('scoped temporal history clip IDs survive decoder-budget eviction',async()=>{
  const {pool,asset}=makeSourcePool();
  const ids=Array.from({length:15},(_,index)=>`scope/title-${index}:history`);
  pool.pauseUnused(new Set(ids));
  for(const id of ids)await pool.frame(asset(),2,false,undefined,1,id);
  assert.equal(pool.stats.decoders,15,'all active temporal sources must survive the 12-decoder idle limit');
  pool.pauseUnused(new Set());
  assert.equal(pool.stats.decoders,12,'inactive decoders may be evicted to the configured budget');
  pool.close();
});

test('changed media path or revision must not share an older decoder',async()=>{
  const {pool,instances,asset}=makeSourcePool();
  await pool.frame(asset(0),3,false,undefined,1,'a');
  pool.pauseUnused(new Set(['b']));
  await pool.frame(asset(1),3,false,undefined,1,'b');
  pool.pauseUnused(new Set(['c']));
  await pool.frame(asset(1,'new-file.mp4'),3,false,undefined,1,'c');
  assert.equal(instances.length,3);
  pool.close();
});

test('upcoming-clip lookup compiles once per immutable timeline, then updates on edits',async()=>{
  const {pool,asset,instances}=makeSourcePool();
  const clips=Array.from({length:500},(_,i)=>({id:`clip-${i}`,trackId:'video',assetId:'original',start:i*2,duration:1.8}));
  const tracks=[{id:'video',kind:'video',muted:false}],assets=[asset()];
  const scene={tracks,assets,clips};
  for(let i=0;i<100;i++)pool.prepareUpcoming(scene,98.2+i*.001,.5);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(pool.stats.lookaheadBuilds,1,'unmodified clip arrays should not be rescanned 100 times');
  assert.ok(instances.length<=1,'only clips within the future window should be warmed');
  pool.prepareUpcoming({...scene},99,.5);
  assert.equal(pool.stats.lookaheadBuilds,1,'a scene wrapper with identical authored arrays reuses the index');
  const changed={...scene,clips:[...clips,{id:'new',trackId:'video',assetId:'original',start:1000,duration:1}]};
  pool.prepareUpcoming(changed,999.2,1);
  assert.equal(pool.stats.lookaheadBuilds,2,'editing clips must invalidate the lookahead index');
  pool.prepareUpcoming({...changed,assets:assets.map(a=>({...a,revision:1}))},999.2,1);
  assert.equal(pool.stats.lookaheadBuilds,3,'relinking footage invalidates the asset index');
  pool.close();
});

test('short edits prewarm only nearby decode needs instead of opening every cut at startup',async()=>{
  const {pool,asset,instances}=makeSourcePool();
  const tracks=[{id:'video',kind:'video',muted:false}],assets=[asset()];
  const clips=Array.from({length:14},(_,i)=>({id:`split-${i}`,assetId:'original',
    trackId:'video',start:.1+i*.08,duration:.08}));
  pool.prepareUpcoming({tracks,assets,clips},0,1.25);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(instances.length,1,'adjacent splits of one source prewarm a single reusable decoder');
  const overlays=[
    {id:'overlay-1',assetId:'original',trackId:'video',start:0.18,duration:.8},
    {id:'overlay-2',assetId:'original',trackId:'video',start:0.22,duration:.8},
  ];
  const parallel={tracks,assets,clips:overlays};
  pool.prepareUpcoming(parallel,0,1.25);
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(instances.length<=3,'overlapping layers can warm separate decoders within the two-slot prewarm budget');
  pool.close();
});

test('continuous playback smooths moderate drift instead of repeatedly seeking through GOPs',async()=>{
  const {pool,instances,asset}=makeSourcePool();
  pool.pauseUnused(new Set(['one']));
  await pool.frame(asset(),2,true,undefined,1,'one');
  assert.equal(instances[0].video.seekCount,1);
  await pool.frame(asset(),2.15,true,undefined,1,'one');
  await pool.frame(asset(),2.27,true,undefined,1,'one');
  assert.equal(instances[0].video.seekCount,1,'small drift should not force repeated hardware decoder seeks');
  await pool.frame(asset(),2.8,true,undefined,1,'one');
  assert.equal(instances[0].video.seekCount,2,'large discontinuities must still seek accurately');
  await pool.frame(asset(),2.9,false,undefined,1,'one');
  assert.equal(instances[0].video.seekCount,3,'paused editing frames require their exact source position');
  pool.close();
});

test('upcoming clip prewarm does not repeatedly open a failed source every animation frame',async()=>{
  const {pool,asset}=makeSourcePool();
  let calls=0;
  pool.initialize=async()=>{calls++;throw Error('Unsupported codec');};
  const scene={tracks:[{id:'video',kind:'video',muted:false}],assets:[asset()],
    clips:[{id:'next',trackId:'video',assetId:'original',start:6,duration:2}]};
  pool.prepareUpcoming(scene,5.2,1.25);
  await new Promise(resolve=>setImmediate(resolve));
  pool.prepareUpcoming(scene,5.3,1.25);
  pool.prepareUpcoming(scene,5.4,1.25);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls,1,'prewarm failures should be backed off while playback continues');
  pool.close();
});

const transitions=load('src/editor/video/transition-placement.ts',{
  './timeline-grid':{frameTime:(time,fps)=>Math.round(time*fps)/fps},
});
test('immutable video timeline compiles authored transition spans once per frame rate',()=>{
  const clip={id:'x',trackId:'video',start:0,duration:8,transitionOut:{placement:'end',duration:1,type:'fade'}};
  const scene={tracks:[{id:'video',kind:'video',muted:false}],assets:[],clips:[clip]};
  const first=transitions.authoredTransitions(scene,30);
  assert.equal(first.length,1);
  assert.strictEqual(transitions.authoredTransitions(scene,30),first,'unchanged scene should reuse its authored span list');
  assert.notStrictEqual(transitions.authoredTransitions(scene,60),first,'fps affects transition geometry');
  const edited={...scene,clips:[{...clip,transitionOut:{...clip.transitionOut,duration:2}}]};
  const refreshed=transitions.authoredTransitions(edited,30);
  assert.notStrictEqual(refreshed,first);
  assert.equal(refreshed[0].start,6);
  assert.equal(first[0].start,7,'previous snapshot must remain untouched');
});

const staticCache=load('src/editor/video/export-static-scene.ts',{
  './timeline':{activeClips:()=>[]},
  './effects/catalog':{VIDEO_TEMPORAL_KINDS:new Set(),VIDEO_TIME_VARYING_KINDS:new Set()},
});
test('processed still/title pixels reuse across a cut, but edits and revisions invalidate',()=>{
  const title={id:'left',trackId:'titles',title:'Gameplay Highlights',start:0,duration:8,sourceIn:0,
    x:0,y:0,scale:1,rotation:0,opacity:1,fadeIn:0,fadeOut:0,effects:[]};
  const right={...title,id:'right',start:3,sourceIn:3,duration:5,fadeIn:0,x:.3};
  const original=staticCache.staticProcessedClipKey(title,undefined,960,540,1920,'title');
  const split=staticCache.staticProcessedClipKey(right,undefined,960,540,1920,'title');
  assert.equal(original,split,'timeline placement and clip identity are outside processed title pixels');
  assert.notEqual(original,staticCache.staticProcessedClipKey({...right,title:'Edited'},undefined,960,540,1920,'title'));
  assert.notEqual(original,staticCache.staticProcessedClipKey(right,undefined,1280,720,1920,'title'));
  const still={...title,title:undefined,assetId:'image',id:'one'};
  const asset={id:'image',path:'still.png',kind:'image',revision:0};
  const stillKey=staticCache.staticProcessedClipKey(still,asset,960,540,1920,'video');
  assert.notEqual(stillKey,staticCache.staticProcessedClipKey(still,{...asset,revision:1},960,540,1920,'video'));
});

test('motion video and animated treatments remain frame-by-frame, never treated as a still cache',()=>{
  const video={id:'a',trackId:'video',assetId:'movie',start:0,duration:6};
  const scene={tracks:[{id:'video',kind:'video',muted:false}],clips:[video],assets:[{id:'movie',kind:'video',animated:false}]};
  assert.equal(staticCache.canReuseStaticProcessedClip(scene,video),false);
  const image={...video,assetId:'image',effects:[{enabled:true,kind:'animated',keyframes:[{time:0}]}]};
  const withEffect={...scene,clips:[image],assets:[{id:'image',kind:'image',animated:false}]};
  assert.equal(staticCache.canReuseStaticProcessedClip(withEffect,image),false);
});

test('playback frame queue is owned by rAF, not duplicated by React playhead publication',()=>{
  const preview=source('src/components/VideoPreviewCanvas.tsx');
  assert.match(preview,/if\(!props\.playing&&lastRefreshEpoch\.current!==renderEpoch\.current\)refresh\(\);/);
  assert.match(preview,/const tick=\(\)=>\{enqueue\(\);id=requestAnimationFrame\(tick\);\};/);
  assert.match(preview,/decoderHandoffs/);
  assert.doesNotMatch(preview,/if\(!props\.playing\)refresh\(\);else enqueue\(\);/);
});

const {mergePreviewAudioSegments}=load('src/editor/video/preview-audio-plan.ts');
const audioPart=(duration,start=0,sourceIn=start,id='clip')=>({
  id,assetId:'game',trackId:'video',path:'C:/video/gameplay.mp4',required:false,
  start,sourceIn,duration,volume:1,fadeIn:0,fadeOut:0,pan:0,
  gainLayers:[{offset:0,duration,volume:.8,busGain:1,pan:0,fadeIn:0,fadeOut:0}],
});
test('ordinary split audio has an identical normalized plan and retains preview mixer windows',()=>{
  const original=audioPart(30);
  const left=audioPart(12),right=audioPart(18,12,12,'right');
  const normalized=mergePreviewAudioSegments([left,right]);
  assert.deepEqual(normalized,[original]);
  assert.equal(JSON.stringify(mergePreviewAudioSegments([original])),JSON.stringify(normalized));
  // The editor may append split replacement clips after another timeline clip.
  const other={...audioPart(4,2,0,'other'),assetId:'music',path:'music.wav',trackId:'audio'};
  assert.deepEqual(mergePreviewAudioSegments([other,left,right]),mergePreviewAudioSegments([original,other]));
});
test('audio preview refuses merging across fades, automation, voice filters, or discontinuity',()=>{
  const left=audioPart(8),right=audioPart(4,8,8,'right');
  const cases=[
    [{...left,fadeOut:.3},right],
    [left,{...right,sourceIn:100}],
    [left,{...right,gainLayers:[{...right.gainLayers[0],volume:1}]}],
    [left,{...right,gainLayers:[{...right.gainLayers[0],keys:[{time:1,value:.5}]}]}],
    [left,{...right,voice:{mode:'radio',mix:1}}],
    [left,{...right,start:9}],
    [left,{...right,sourceMap:[{time:0,source:8},{time:4,source:12}]}],
  ];
  for(const pair of cases){
    assert.equal(mergePreviewAudioSegments(pair).length,2,`Should retain separate audio: ${JSON.stringify(pair[1])}`);
  }
});
test('audio preview keeps normalized plans across project splits',()=>{
  const source=fs.readFileSync(path.join(root,'src/components/VideoAudioPreview.tsx'),'utf8');
  assert.match(source,/mergePreviewAudioSegments\(plan\)/);
  assert.match(source,/const signature=useMemo\(\(\)=>JSON\.stringify\(effectivePlan\)/);
});
