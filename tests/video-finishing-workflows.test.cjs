const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createCanvas}=require('../scripts/video-canvas-runtime.cjs');
const {newVideoProject,isVideoProject}=require('../src/editor/project-hub.ts');
const {addMediaClip,defaultTimeline,makeAsset}=require('../src/editor/video/timeline.ts');
const {addCaptions,captionCues}=require('../src/editor/video/captions.ts');
const {addLinkedVariant,switchSequence}=require('../src/editor/video/sequences.ts');
const {findQuietRanges,rippleTranscriptCuts}=require('../src/editor/video/transcript-edits.ts');
const {parameterAt}=require('../src/editor/video/parameter-keys.ts');
const {timelineAudioSources}=require('../src/editor/video/audio-plan.ts');
const {TrackDynamics,DEFAULT_COMPRESSOR}=require('../src/editor/video/audio-dynamics.ts');
const {bakeTrackedMask,pinOverlay,retimeOnBeats}=require('../src/editor/video/animation-tools.ts');
const {sourceTimeAt,playbackRateAt}=require('../src/editor/video/clip-timing.ts');
const {applyShotFraming,aspectPair,shotFraming}=require('../src/editor/video/aspect-review.ts');
const {createVideoRenderContract}=require('../src/editor/video/preview-render-contract.ts');
const {gpuFrameGraph}=require('../src/editor/video/gpu/render-graph.ts');
const {upcomingVideoWork}=require('../src/editor/video/preview-lookahead.ts');
const {createFilterEffect}=require('../src/editor/video/effects/catalog.ts');
const {renderBrowserPreviewFrame}=require('../src/editor/video/preview-frame-compositor.ts');

const footage=()=>addMediaClip(defaultTimeline(),makeAsset('Footage','C:/footage.mp4','video',8,16,16),'video1',0);

test('transcript ripple preserves surviving words, linked AV, source times, and incoming automation',()=>{
  const {timeline,clip}=footage();
  const audio={...clip,id:'detached',trackId:'audio1',linkId:'linked'};
  const cues=[{id:'speech',start:1,end:6,text:'keep remove again',words:[
    {text:'keep',start:0,end:.6},{text:'remove',start:1.2,end:1.8},{text:'again',start:3,end:3.6},
  ]}];
  const edit=addCaptions({...timeline,clips:[{...clip,linkId:'linked'},audio],
    tracks:timeline.tracks.map(track=>track.id==='audio1'?{...track,gainKeys:[{time:0,value:.2,easing:'ease-in'},{time:6,value:1}]}:track),
    markers:[{id:'tail',time:6,kind:'marker',label:'Next'}]},cues,'speech');
  const map=new Map(),after=rippleTranscriptCuts(edit,[{start:2,end:3.5}],60,map);
  assert.deepEqual(captionCues(after).map(cue=>cue.text),['keep','again']);
  const video=after.clips.filter(item=>item.assetId&&item.trackId==='video1');
  const sound=after.clips.filter(item=>item.assetId&&item.trackId==='audio1');
  assert.deepEqual(video.map(item=>[item.start,item.duration,item.sourceIn,item.linkId]),sound.map(item=>[item.start,item.duration,item.sourceIn,item.linkId]));
  assert.equal(video[1].sourceIn,3.5);
  assert.equal(after.markers[0].time,4.5);
  const beforeKeys=edit.tracks.find(track=>track.id==='audio1').gainKeys,afterKeys=after.tracks.find(track=>track.id==='audio1').gainKeys;
  assert.ok(Math.abs(parameterAt(beforeKeys,1.6,0)-parameterAt(afterKeys,1.6,0))<1e-7);
  assert.ok(Math.abs(parameterAt(beforeKeys,4,0)-parameterAt(afterKeys,2.5,0))<1e-7);
  const persistent=JSON.parse(JSON.stringify({...newVideoProject('After transcript',1920,1080,60),timeline:after}));
  assert.ok(isVideoProject(persistent));
  assert.throws(()=>rippleTranscriptCuts({...edit,tracks:edit.tracks.map(track=>track.id==='audio1'?{...track,locked:true}:track)},[{start:2,end:3.5}],60),/Unlock/);
});

test('quiet analysis carries a real silence across PCM windows and supports cancellation',async()=>{
  const rate=48000,window=48000,signal=new AbortController();
  const reads=[];
  const result=await findQuietRanges({start:0,end:2},rate,window,async start=>{
    reads.push(start);
    return Int16Array.from({length:window*2},(_,index)=>{
      const time=(start+Math.floor(index/2))/rate;return time>=.55&&time<1.45?40:8000;
    });
  },-38,.65,signal.signal,()=>{});
  assert.deepEqual(reads,[0,48000]);assert.equal(result.length,1);
  assert.ok(Math.abs(result[0].start-.67)<.025&&Math.abs(result[0].end-1.33)<.025);
  signal.abort();
  await assert.rejects(findQuietRanges({start:0,end:1},rate,window,async()=>{throw Error('Unexpected read');},-38,.65,signal.signal,()=>{}),{name:'AbortError'});
});

test('audio plan assigns a real nested mix bus and omits bypassed processing',()=>{
  const {timeline,clip}=footage();
  const settings={highPassHz:80,compressor:DEFAULT_COMPRESSOR,limiterDb:-3};
  const outer=timeline.tracks.find(item=>item.id==='video1');
  const child={...outer,id:'child',dynamics:{limiterDb:-6}};
  const scene={...timeline,tracks:[{...outer,dynamics:settings}],clips:[{...clip,assetId:undefined,compound:{tracks:[child],
    clips:[{...clip,id:'first',trackId:child.id},{...clip,id:'second',trackId:child.id}]}}]};
  const plan=timelineAudioSources(scene);
  assert.equal(plan.length,2);assert.deepEqual(plan[0].buses,plan[1].buses);
  assert.deepEqual(plan[0].buses.map(bus=>bus.dynamics),[child.dynamics,settings]);
  const bypass=timelineAudioSources({...scene,tracks:[{...scene.tracks[0],dynamics:{...settings,bypass:true}}]});
  assert.equal(bypass[0].buses.length,1);
  const samples=Float32Array.from({length:18000},(_,index)=>index%2?.21:.84);
  const dsp=new TrackDynamics({limiterDb:-6},48000);dsp.process(samples);
  assert.ok(Math.abs(samples[0]-10**(-.3))<1e-6);
  assert.ok(Math.abs(samples[1]/samples[0]-.25)<1e-6,'Stereo gain stays linked');
  const rumble=Float32Array.from({length:96000},(_,index)=>.6*Math.sin(Math.floor(index/2)*2*Math.PI*10/48000));
  new TrackDynamics(settings,48000).process(rumble);
  assert.ok(rumble.slice(48000).every(sample=>Math.abs(sample)<.09));
});

test('tracking bakes the rendered subject path and beat ramps preserve clip endpoints',async()=>{
  const {timeline,clip}=footage(),asset=timeline.assets[0];
  const points=[{time:0,x:.25,y:.5,confidence:1},{time:2,x:.75,y:.5,confidence:1}];
  const tracked={...clip,smart:{revision:0,track:{box:{x:.1,y:.3,width:.3,height:.4},points}}};
  const mask=bakeTrackedMask(tracked,asset,16,16);
  assert.ok(mask.keys.x[0].value<mask.keys.x[1].value);
  const anchor={...tracked,start:0,smart:undefined,assetId:undefined};
  assert.deepEqual(pinOverlay(anchor,tracked,asset,16,16).filter(key=>key.parameter==='x').map(key=>key.value),[-.25,.25]);
  const scene={...timeline,clips:[{...tracked,mask:{...mask,feather:0}}]};
  const reader={pauseUnused(){},async frame(){
    const canvas=createCanvas(16,16),ctx=canvas.getContext('2d');ctx.fillStyle='#ffffff';ctx.fillRect(0,0,16,16);return canvas;
  }};
  const sample=async(time,x)=>(await renderBrowserPreviewFrame(createVideoRenderContract(scene,16,16,60),time,reader,false))
    .getContext('2d').getImageData(x,8,1,1).data[0];
  assert.equal(await sample(0,3),255);assert.equal(await sample(2,3),0);
  const retimed={...clip,...retimeOnBeats(clip,[{kind:'beat',time:2},{kind:'beat',time:4}],3,60)};
  assert.equal(retimed.duration,clip.duration);
  assert.equal(sourceTimeAt(retimed,retimed.duration),sourceTimeAt(clip,clip.duration));
  assert.ok(playbackRateAt(retimed,2)>playbackRateAt(retimed,1));
});

test('shot reframing leaves the wide version and authored motion intact',()=>{
  const {timeline,clip}=footage();
  const wide={...newVideoProject('Versions',1920,1080,60),timeline:{...timeline,
    clips:[{...clip,keyframes:[{time:0,parameter:'x',value:-.1},{time:4,parameter:'x',value:.1}]}]}};
  const vertical=addLinkedVariant(wide,'portrait');
  const originalShot=vertical.timeline.clips[0],base=shotFraming(originalShot,0);
  const reframed={...vertical,timeline:applyShotFraming(vertical.timeline,originalShot.id,base,{...base,x:.2,fit:'fill'})};
  const pair=aspectPair(reframed);
  assert.ok(Math.abs(pair.portrait.scene.clips[0].keyframes[1].value-.4)<1e-8);
  assert.equal(pair.landscape.scene.clips[0].keyframes[1].value,.1);
  assert.equal(switchSequence(reframed,pair.landscape.id).timeline.clips[0].fit,clip.fit);
  assert.ok(isVideoProject(JSON.parse(JSON.stringify(reframed))));
});

test('lookahead identifies the exact filter at an upcoming fade without changing black',()=>{
  const {timeline,clip}=footage(),look=createFilterEffect('food-plum-pudding');
  const after={...clip,id:'second',start:4,sourceIn:4,duration:4,fadeIn:.3,effects:[look]};
  const plan=createVideoRenderContract({...timeline,clips:[{...clip,duration:4},after]},16,16,60);
  assert.deepEqual(upcomingVideoWork(plan,2).looks,['food-plum-pudding']);
  assert.deepEqual(upcomingVideoWork(plan,0).looks,[]);
  const first=gpuFrameGraph(plan,4);
  assert.deepEqual(first.background,[0,0,0,1]);assert.equal(first.layers[0].opacity,0);assert.equal(first.layers[0].sourceTime,4);
});
