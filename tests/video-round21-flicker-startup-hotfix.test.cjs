const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const root=path.resolve(__dirname,'..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
function moduleFrom(file,deps={}){
  const output=ts.transpileModule(read(file),{fileName:file,reportDiagnostics:true,compilerOptions:{
    target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,
  }});
  assert.equal((output.diagnostics??[]).filter(d=>d.category===ts.DiagnosticCategory.Error).length,0,file);
  const mod={exports:{}};
  new Function('module','exports','require',output.outputText)(mod,mod.exports,name=>{
    if(Object.hasOwn(deps,name))return deps[name];
    throw Error(`Unexpected ${name} in ${file}`);
  });
  return mod.exports;
}
const presentation=moduleFrom('src/editor/video/preview-presentation.ts');
const {VideoPlaybackTransport}=moduleFrom('src/editor/video/playback-transport.ts');
const flush=()=>new Promise(resolve=>setImmediate(resolve));

test('Auto quality keeps preview pixel dimensions stable across play and text gestures',()=>{
  assert.equal(presentation.previewScale(0),.5);
  assert.equal(presentation.previewScale(1),1);
  assert.equal(presentation.previewScale(.25),.25);
  assert.equal(presentation.previewScale(undefined),1);
  const ui=read('src/components/VideoPreviewCanvas.tsx');
  assert.match(ui,/width=\{initialCanvasSize\.current\.width\}/);
  assert.match(ui,/height=\{initialCanvasSize\.current\.height\}/);
  assert.doesNotMatch(ui,/width=\{pixelWidth\}/);
  assert.doesNotMatch(ui,/height=\{pixelHeight\}/);
});

test('a completed paused frame can release startup barrier only when it still matches',()=>{
  const completed={revision:8,frameIndex:60,width:960,height:540};
  assert.equal(presentation.reusableStartupFrame(completed,8,2,30,960,540),true);
  for(const args of [[9,2,30,960,540],[8,2.5,30,960,540],
      [8,2,30,1920,1080],[8,2,60,960,540]]){
    assert.equal(presentation.reusableStartupFrame(completed,...args),false,JSON.stringify(args));
  }
  assert.equal(presentation.reusableStartupFrame(null,8,2,30,960,540),false);
});

test('startup diagnostics measure first frame and audio clock without changing playback time',async()=>{
  let now=1500;
  const transport=new VideoPlaybackTransport(()=>now);
  transport.start(4,100,1,()=>undefined,true,true);
  const generation=transport.generation;
  assert.equal(transport.firstFrameStartupMs,undefined);
  const pending=transport.awaitFirstFrame(generation);
  now+=68;
  transport.firstFrameReady(generation);
  assert.equal(await pending,true);
  assert.equal(transport.firstFrameStartupMs,68);
  const audioClock=()=>2.0;
  now+=35;
  transport.useAudioClock(generation,4,2.01,audioClock);
  assert.equal(transport.audioStartupMs,103);
  assert.equal(transport.generation,generation);
  transport.pause();
});

test('WebGPU renderer allows direct Canvas2D fallback into the SAME GPU swapchain',async()=>{
  const calls={configs:[],copy:[],submitted:0};
  const fakeTexture=()=>({createView:()=>({}),destroy:()=>{}});
  const device={
    createBindGroupLayout:()=>({}),createPipelineLayout:()=>({}),
    pushErrorScope:()=>{},popErrorScope:async()=>null,
    createShaderModule:()=>({}),createRenderPipeline:()=>({getBindGroupLayout:()=>({})}),
    createSampler:()=>({}),createTexture:fakeTexture,createBuffer:()=>({destroy:()=>{}}),
    createBindGroup:()=>({}),createCommandEncoder:()=>({beginRenderPass:()=>({setPipeline:()=>{},setBindGroup:()=>{},draw:()=>{},end:()=>{}}),finish:()=>({})}),
    queue:{writeTexture:()=>{},copyExternalImageToTexture:(...args)=>calls.copy.push(args),
      writeBuffer:()=>{},submit:()=>{calls.submitted++},onSubmittedWorkDone:async()=>{}},destroy:()=>{},
  };
  const context={configure:config=>calls.configs.push(config),getCurrentTexture:fakeTexture,unconfigure:()=>{}};
  const canvas={width:960,height:540,getContext:()=>context};
  const old=global.navigator;
  Object.defineProperty(global,'navigator',{value:{gpu:{requestAdapter:async()=>({requestDevice:async()=>device}),getPreferredCanvasFormat:()=> 'bgra8unorm'}},configurable:true});
  try{
    const web=moduleFrom('src/editor/video/gpu/webgpu-scene.ts',{
      './composite.wgsl?raw':{default:read('src/editor/video/gpu/composite.wgsl')},
      './color-filter.wgsl?raw':{default:read('src/editor/video/gpu/color-filter.wgsl')},
      '../filters/render':{filterLut:()=>null},'../effects/types':{evaluateVideoEffect:()=>({amount:100})},
      './render-graph':{gpuColorFilter:()=>undefined,gpuUniformBytes:()=>new Float32Array(20)},
      './overlay-raster':{GpuOverlayRasterCache:class{}},
    });
    const renderer=await web.WebGpuVideoScene.create(canvas);
    assert.ok(renderer);
    assert.equal(calls.configs.length,1);
    assert.equal(calls.configs[0].usage,0x12,'WebGPU swapchain must be render-attachment AND copy-destination');
    renderer.renderFallbackFrame({width:960,height:540});
    renderer.render({graph:{width:960,height:540,background:[0,0,0,1]},layers:[]});
    renderer.renderFallbackFrame({width:1280,height:720});
    assert.equal(calls.copy.length,2,'two reference frames upload to the same GPU presentation surface');
    assert.equal(calls.submitted,1,'GPU path still performs its normal draw pass');
    assert.equal(canvas.width,1280);
    assert.equal(canvas.height,720);
    assert.equal(calls.copy[0][1].premultipliedAlpha,true);
    await renderer.firstSubmissionReady();
    renderer.close();
  }finally{Object.defineProperty(global,'navigator',{value:old,configurable:true});}
});

test('audio playback does not batch-decode multiple seconds in the startup turn',()=>{
  const source=read('src/components/VideoAudioPreview.tsx');
  assert.doesNotMatch(source,/while\(!cancelled&&nextAudioTime-audio\.currentTime<2\.25\)/);
  assert.match(source,/if\(!cancelled&&nextAudioTime-audio\.currentTime<1\.5/);
  assert.match(source,/timer=setTimeout\(\(\)=>\{void refill\(\)\.catch\(fail\);\},35\)/);
  assert.match(source,/new AudioContext\(\{latencyHint:'interactive'\}\)/);
});

test('editor request cancellation never clears the visible preview before rendering its replacement',()=>{
  const source=read('src/components/VideoPreviewCanvas.tsx');
  assert.match(source,/presentedSurface=useRef<'cpu'\|'gpu'>\('cpu'\)/);
  assert.match(source,/firstSubmissionReady\(\)\.then/);
  assert.match(source,/takeoverPending\.current/);
  assert.match(source,/else renderer\.renderFallbackFrame\(frame\)/);
  assert.match(source,/lastComplete\.current=/);
  const setup=source.slice(source.indexOf('useEffect(()=>{\n    sources.current=new PreviewMediaSources()'),source.indexOf('useEffect(()=>{refresh();},[props.timeline'));
  assert.doesNotMatch(setup,/\n    enqueue\(\);\n    return/,'initial mount must not submit then instantly abort a first frame');
});

function previewHarness(){
  const calls={draw:[],gpu:[],requests:[],firstReady:[],visibility:[]};
  const previous={window:global.window,requestAnimationFrame:global.requestAnimationFrame,
    cancelAnimationFrame:global.cancelAnimationFrame,CustomEvent:global.CustomEvent};
  const effects=[];const hooks=[];let cursor=0;
  const changed=(a,b)=>!a||!b||a.length!==b.length||a.some((v,i)=>v!==b[i]);
  const react={
    useRef(value){const index=cursor++;return hooks[index]??(hooks[index]={current:value});},
    useState(value){const index=cursor++; const state=hooks[index]??(hooks[index]={value});
      return [state.value,next=>{state.value=typeof next==='function'?next(state.value):next;}];},
    useEffect(effect,deps){const index=cursor++;if(changed(hooks[index]?.deps,deps)){
      effects.push(()=>{hooks[index]?.cleanup?.();hooks[index]={deps,cleanup:effect()};});
    }},
  };
  const runtime={jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props}),Fragment:'Fragment'};
  const gpu={render:()=>calls.gpu.push('scene'),renderFallbackFrame:()=>calls.gpu.push('reference'),
    firstSubmissionReady:async()=>{},close:()=>{}};
  let latestQueue;
  let gpuLoss;
  let gpuCreates=0;
  class Queue{
    constructor(render,present,failed){this.render=render;this.present=present;this.failed=failed;latestQueue=this;}
    request(req){this.last=req;calls.requests.push(req);}
    invalidate(){}
    close(){}
    deliver(frame){this.present(frame,{request:this.last,elapsedMs:2});}
  }
  const Component=moduleFrom('src/components/VideoPreviewCanvas.tsx',{
    react,'react/jsx-runtime':runtime,
    '../editor/video/timeline':{activeClips:()=>[]},
    '../editor/video/effects/types':{evaluateVideoEffect:()=>({amount:0})},
    '../editor/video/preview-media-sources':{PreviewMediaSources:class{stats={decoders:0,decoderHandoffs:0};close(){}prepareUpcoming(){}retainAssets(){}}},
    '../editor/video/preview-render-contract':{createVideoRenderContract:()=>({}),previewFrameTime:(t,f)=>Math.floor((t+1e-7)*f)/f},
    '../editor/video/preview-frame-compositor':{canvas2dDirectScene:()=>false,renderBrowserPreviewFrame:async()=>({})},
    '../editor/video/preview-render-queue':{PreviewRenderQueue:Queue},
    '../editor/video/gpu/render-graph':{gpuFrameGraph:()=>null},
    '../editor/video/gpu/webgpu-scene':{WebGpuVideoScene:{create:async(canvas,onLost)=>{gpuCreates++;gpuLoss=onLost;return gpu;}}},
    '../editor/video/gpu/overlay-raster':{GpuOverlayRasterCache:class{clear(){}prepareUpcoming(){}}},
    '../editor/video/playback-transport':{},
    '../editor/video/export-static-scene':{ProcessedLayerCache:class{clear(){}}},
    '../editor/video/preview-presentation':presentation,
    '../editor/video/preview-frame-cache':moduleFrom('src/editor/video/preview-frame-cache.ts',{
      './preview-render-contract':{},'./transition-placement':{},
    }),
    '../editor/video/preview-lookahead':{upcomingVideoWork:()=>({looks:[],spatial:false})},
  }).default;
  const windowsListeners=new Map();
  global.window={addEventListener:(name,callback)=>windowsListeners.set(name,callback),
    removeEventListener:name=>windowsListeners.delete(name),dispatchEvent:()=>{}};
  global.requestAnimationFrame=()=>42;
  global.cancelAnimationFrame=()=>{};
  global.CustomEvent=class{constructor(type,detail){this.type=type;this.detail=detail;}};
  let canvases;
  function attach(surface){
    if(surface.type==='canvas'){
      const props=surface.props;
      let visibility=props.style?.visibility??'visible';
      const style={};Object.defineProperty(style,'visibility',{get:()=>visibility,set(value){
        visibility=value;calls.visibility.push([props['aria-label']??'GPU',value]);
      }});
      const element={width:props.width,height:props.height,style,dataset:{},getContext:()=>({
        clearRect:()=>{},drawImage:()=>calls.draw.push(props['aria-label']??'CPU'),
      })};
      props.ref.current=element;canvases??=[];canvases.push(element);
    }
    for(const child of [surface.props?.children].flat(Infinity).filter(Boolean))
      if(child?.props)attach(child);
  }
  const transport={generation:1,firstFrameStartupMs:undefined,time:()=>0,
    playbackDirection:1,firstFrameReady:gen=>calls.firstReady.push(gen)};
  const base={timeline:{clips:[],assets:[],tracks:[]},width:1920,height:1080,fps:30,
    time:0,playing:false,quality:0,transport,synchronizeStart:true,onError:()=>{}};
  function render(patch={}){
    cursor=0;
    const view=Component({...base,...patch});
    if(!canvases)attach(view);
    for(const callback of effects.splice(0))callback();
    return view;
  }
  function close(){for(const hook of hooks)hook?.cleanup?.();
    for(const [name,value] of Object.entries(previous))global[name]=value;
  }
  return {calls,render,close,transport,base,gpu,queue:()=>latestQueue,canvases:()=>canvases,
    triggerGpuLoss:()=>gpuLoss?.(),gpuCreateCount:()=>gpuCreates};
}

test('moving text and splitting clips never toggles the visible GPU/CPU canvas each frame',async()=>{
  const h=previewHarness();
  try{
    h.render();
    h.queue().deliver({width:960,height:540});
    await flush();
    h.queue().deliver({graph:{},layers:[]});
    await flush();
    assert.equal(h.canvases()[1].style.visibility,'visible');
    const visibilityCount=h.calls.visibility.length;
    const cpuInitial=h.calls.draw.length;
    for(let i=0;i<12;i++){
      h.render({timeline:{clips:[{id:`title-${i}`}],assets:[],tracks:[]}});
      h.queue().deliver(i%2?{graph:{},layers:[]}:{width:960,height:540});
    }
    assert.equal(h.calls.visibility.length,visibilityCount,'no Canvas2D/WebGPU visibility flapping after initial takeover');
    assert.equal(h.canvases()[1].style.visibility,'visible');
    assert.equal(h.calls.draw.length,cpuInitial,'CPU reference frames upload to GPU, not a second visible canvas');
    assert.equal(h.calls.gpu.filter(item=>item==='reference').length,6);
  }finally{h.close();}
});

test('Play can reuse a matching already-painted frame without waiting for a duplicate decode',async()=>{
  const h=previewHarness();
  try{
    h.render();h.queue().deliver({width:960,height:540});await flush();
    h.queue().deliver({graph:{},layers:[]});await flush();
    const before=h.calls.requests.length;
    h.render({playing:true});
    assert.deepEqual(h.calls.firstReady,[1],'start barrier must be released using a still-valid paused frame');
    assert.equal(h.calls.requests.length,before,'pressing play does not trigger another identical frame in React effects');
  }finally{h.close();}
});

test('text dragging does not preload the same installed fonts on every pointer move',()=>{
  const source=read('src/components/VideoWorkspace.tsx');
  assert.match(source,/collectVideoFontFaces\(timeline\)/);
  assert.match(source,/\[previewFontSignature\]/);
  assert.doesNotMatch(source,/preloadVideoFonts\(timeline\)\.catch\(\(\)=>\{\}\);\},\[timeline\]/);
});

test('CPU-only effects stay on Canvas2D without unnecessary GPU texture uploads',async()=>{
  const h=previewHarness();
  try{
    h.render();h.queue().deliver({width:960,height:540});await flush();
    for(let i=0;i<5;i++){
      h.render({timeline:{clips:[{id:`unsupported-${i}`}],assets:[],tracks:[]}});
      h.queue().deliver({width:960,height:540});
    }
    assert.deepEqual(h.calls.gpu,[],'never copy a CPU-only scene onto an unused GPU canvas');
    assert.equal(h.canvases()[0].style.visibility,'visible');
    assert.equal(h.canvases()[1].style.visibility,'hidden');
    assert.equal(h.calls.draw.length,6);
  }finally{h.close();}
});

test('initial GPU takeover waits for submission once while more edit frames arrive',async()=>{
  const h=previewHarness();
  let release;
  h.gpu.firstSubmissionReady=()=>new Promise(resolve=>{release=resolve;});
  try{
    h.render();h.queue().deliver({width:960,height:540});await flush();
    h.queue().deliver({graph:{},layers:[]});
    for(let i=0;i<8;i++){
      h.render({timeline:{clips:[{id:`cut-${i}`}],assets:[],tracks:[]}});
      h.queue().deliver(i%2===0?{width:960,height:540}:{graph:{},layers:[]});
    }
    assert.equal(h.canvases()[0].style.visibility,'visible','the previous complete frame remains visible');
    assert.equal(h.canvases()[1].style.visibility,'hidden','GPU must not show an unfinished frame');
    release();await flush();
    assert.equal(h.canvases()[1].style.visibility,'visible');
    const switches=h.calls.visibility.length;
    h.queue().deliver({width:960,height:540});
    assert.equal(h.calls.visibility.length,switches,'CPU fallback after takeover must not toggle canvases');
  }finally{h.close();}
});

test('GPU copy failure falls back to Canvas2D after a completed frame is drawn',async()=>{
  const h=previewHarness();
  try{
    h.render();h.queue().deliver({width:960,height:540});await flush();
    h.queue().deliver({graph:{},layers:[]});await flush();
    assert.equal(h.canvases()[1].style.visibility,'visible');
    const drawn=h.calls.draw.length;
    h.gpu.renderFallbackFrame=()=>{throw Error('GPU texture copy unavailable');};
    h.queue().deliver({width:960,height:540});
    assert.equal(h.calls.draw.length,drawn+1,'CPU reference frame must be drawn on fallback');
    assert.equal(h.canvases()[0].style.visibility,'visible');
    assert.equal(h.canvases()[1].style.visibility,'hidden');
  }finally{h.close();}
});

test('changing explicit preview quality does not clear the live canvas until its new frame arrives',()=>{
  const h=previewHarness();
  try{
    h.render();h.queue().deliver({width:960,height:540});
    const display=h.canvases()[0];
    assert.equal(display.width,960);
    const view=h.render({quality:1});
    const props=[view.props.children].flat(Infinity).find(item=>item?.props?.['aria-label']==='Live composited video frame').props;
    assert.equal(props.width,960,'React never changes the backing dimensions mid-render');
    assert.equal(display.width,960,'old frame remains painted during resize');
    h.queue().deliver({width:1920,height:1080});
    assert.equal(display.width,1920,'new dimensions commit together with the new pixels');
  }finally{h.close();}
});

test('preview reports real decoder-open and seek timings alongside playback-start latency',()=>{
  const media=read('src/editor/video/preview-media-sources.ts');
  const canvas=read('src/components/VideoPreviewCanvas.tsx');
  assert.match(media,/lastDecoderOpenMs=performance\.now\(\)-openedAt/);
  assert.match(media,/lastDecoderSeekMs=performance\.now\(\)-seekStartedAt/);
  assert.match(canvas,/firstFrameStartupMs\.toFixed\(0\)/);
  assert.match(canvas,/audioStartupMs\.toFixed\(0\)/);
  assert.match(canvas,/pool\.lastDecoderOpenMs\.toFixed\(0\)/);
  assert.match(canvas,/pool\.lastDecoderSeekMs\.toFixed\(0\)/);
});

test('a failed first video frame can retry at the same playback time without busy looping',async()=>{
  const {PreviewRenderQueue}=moduleFrom('src/editor/video/preview-render-queue.ts');
  const jobs=[],errors=[],presentations=[];
  let now=1000;
  const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {resolve,reject,promise};};
  const queue=new PreviewRenderQueue(request=>{
    const task=deferred();jobs.push({request,...task});return task.promise;
  },(frame)=>presentations.push(frame),(err)=>errors.push(String(err)),()=>now);
  const frame={key:'first:1:0',revision:1,generation:1,seconds:0,mode:'playback',payload:{}};
  queue.request(frame);
  jobs[0].reject(Error('temporarily no decoded image'));
  await flush();
  assert.equal(errors.length,1);
  queue.request(frame);
  assert.equal(jobs.length,1,'same-tick retries must not spin the decoder');
  now+=160;
  queue.request(frame);
  assert.equal(jobs.length,2,'a transient failure must not permanently freeze playback at frame zero');
  jobs[1].resolve('recovered footage');
  await flush();
  assert.deepEqual(presentations,['recovered footage']);
  queue.close();
});

test('Play supersedes an unfinished paused edit rather than waiting behind its decoder',async()=>{
  const {PreviewRenderQueue}=moduleFrom('src/editor/video/preview-render-queue.ts');
  const controllers=[];const presented=[];const failures=[];
  const queue=new PreviewRenderQueue(async(req,signal)=>{
    controllers.push({key:req.key,signal});
    if(req.key==='paused')await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
    return req.key;
  },(frame)=>presented.push(frame),(error)=>failures.push(error));
  queue.request({key:'paused',revision:1,generation:1,seconds:0,mode:'editing',payload:null});
  await flush();
  queue.request({key:'playing',revision:1,generation:2,seconds:0,mode:'playback',payload:null});
  assert.equal(controllers[0].signal.aborted,true,'a new Play must cancel the old paused decode');
  await flush();await flush();
  assert.deepEqual(presented,['playing']);
  assert.deepEqual(failures,[]);
  queue.close();
});

test('splitting while playing interrupts stale revision, but ordinary playback coalesces',async()=>{
  const {PreviewRenderQueue}=moduleFrom('src/editor/video/preview-render-queue.ts');
  const controllers=[];const presented=[];
  const queue=new PreviewRenderQueue(async(req,signal)=>{
    controllers.push({key:req.key,signal});
    if(req.key!=='split')await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
    return req.key;
  },(frame)=>presented.push(frame),()=>{});
  const req=(key,revision,seconds)=>({key,revision,generation:3,seconds,mode:'playback',payload:null});
  queue.request(req('movie-1',1,1));await flush();
  queue.request(req('movie-2',1,1.04));
  assert.equal(controllers[0].signal.aborted,false,'normal playback must not abort a frame every RAF');
  queue.request(req('split',2,1.07));
  assert.equal(controllers[0].signal.aborted,true,'a split edits the scene revision');
  await flush();await flush();
  assert.deepEqual(presented,['split']);
  queue.close();
});


test('GPU device loss reveals retained Canvas2D before destroying visible swapchain',async()=>{
  const h=previewHarness();
  try{
    h.render();h.queue().deliver({width:960,height:540});await flush();
    h.queue().deliver({graph:{},layers:[]});await flush();
    assert.equal(h.canvases()[0].style.visibility,'hidden');
    let visibleBeforeDestroy=false;
    h.gpu.close=()=>{visibleBeforeDestroy=h.canvases()[0].style.visibility==='visible';};
    h.triggerGpuLoss();
    assert.equal(visibleBeforeDestroy,true,'Canvas2D must be exposed before WebGPU unconfigures');
    assert.equal(h.canvases()[0].style.visibility,'visible');
    assert.equal(h.canvases()[1].style.visibility,'hidden');
    assert.equal(h.canvases()[1].dataset.active,'false');
    h.queue().deliver({width:960,height:540});
    assert.equal(h.canvases()[0].style.visibility,'visible');
  }finally{h.close();}
});

test('first-frame audio barrier waits until the first GPU frame is presentation-ready',async()=>{
  const h=previewHarness();let releaseGpu;
  h.gpu.firstSubmissionReady=()=>new Promise(resolve=>{releaseGpu=resolve;});
  try{
    h.render();h.queue().deliver({width:960,height:540});await flush();
    h.transport.time=()=>1;
    h.render({playing:true,time:1});
    h.queue().deliver({graph:{},layers:[]});
    assert.deepEqual(h.calls.firstReady,[],'GPU submission must not start audio before takeover');
    assert.equal(h.canvases()[1].style.visibility,'hidden');
    releaseGpu();await flush();
    assert.equal(h.canvases()[1].style.visibility,'visible');
    assert.deepEqual(h.calls.firstReady,[1],'audio starts when GPU has presented its first frame');
  }finally{h.close();}
});


test('first paused mount submits only one render request, not one per setup effect',()=>{
  const h=previewHarness();
  try{
    h.render();
    assert.equal(h.calls.requests.length,1,'both initial effects must share their first frame request');
    const before=h.calls.requests.length;
    h.render({time:1});
    assert.equal(h.calls.requests.length,before+1,'a separate paused seek still requests its new frame');
  }finally{h.close();}
});

test('timeline update plus playhead change in one React commit makes a single new request',()=>{
  const h=previewHarness();
  try{
    h.render();
    const before=h.calls.requests.length;
    h.render({time:3,timeline:{clips:[{id:'new-cut'}],assets:[],tracks:[]}});
    assert.equal(h.calls.requests.length,before+1);
  }finally{h.close();}
});


test('initial decoder frame is prioritized before lookahead video and overlay preparation',()=>{
  const source=read('src/components/VideoPreviewCanvas.tsx');
  assert.match(source,/if\(running&&last&&last\.revision===request\.revision&&/);
  assert.match(source,/Math\.abs\(last\.frameIndex-Math\.floor/);
  assert.match(source,/sources\.current!\.prepareUpcoming\(scene\.timeline,request\.seconds\)/);
});

test('GPU adapter initialization waits until after the first CPU preview frame is visible',async()=>{
  const h=previewHarness();
  try{
    h.render();await flush();
    assert.equal(h.gpuCreateCount(),0,'initial decoder frame should not compete with GPU shader compilation');
    h.queue().deliver({width:960,height:540});
    assert.equal(h.calls.draw.length,1,'CPU first frame is painted immediately');
    assert.equal(h.gpuCreateCount(),1,'GPU starts only after the first image is painted');
    h.queue().deliver({width:960,height:540});await flush();
    assert.equal(h.gpuCreateCount(),1,'adapter setup starts at most once per preview mount');
  }finally{h.close();}
});
