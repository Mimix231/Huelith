const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createCanvas}=require('../scripts/video-canvas-runtime.cjs');
const timeline=require('../src/editor/video/timeline.ts');
const {precisionEdit}=require('../src/editor/video/precision-edit.ts');
const {copySelectedKeys,pasteSelectedKeys}=require('../src/editor/video/keyframe-clipboard.ts');
const {createVideoEffect}=require('../src/editor/video/effects/catalog.ts');
const {transformAt}=require('../src/editor/video/motion.ts');
const {PreviewFrameCache,keepUnchangedPreviewFrames}=require('../src/editor/video/preview-frame-cache.ts');
const {retimeClip,validSourceMap}=require('../src/editor/video/clip-timing.ts');
const {editAudioCrossfade}=require('../src/editor/video/audio-crossfade.ts');
const {audioGainAt,audioPositionAt,timelineAudioSources}=require('../src/editor/video/audio-plan.ts');
const {planDelivery}=require('../src/editor/video/delivery.ts');
const {ProcessedLayerCache}=require('../src/editor/video/export-static-scene.ts');
const {createVideoRenderContract}=require('../src/editor/video/preview-render-contract.ts');
const {renderBrowserPreviewFrame}=require('../src/editor/video/preview-frame-compositor.ts');

function editFixture(){
  const asset=timeline.makeAsset('gameplay.mp4','C:/gameplay.mp4','video',40,320,180);
  const audio=timeline.makeAsset('dialogue.wav','C:/dialogue.wav','audio',40);
  const result=timeline.addMediaClip(timeline.defaultTimeline(),asset);
  result.timeline.assets.push(audio);
  const clips=[];
  for(let index=0;index<3;index++)for(const [prefix,trackId,assetId] of [['v','video1',asset.id],['a','audio1',audio.id]])
    clips.push({...result.clip,id:prefix+index,trackId,assetId,start:index*4,duration:4,sourceIn:4+index*4,linkId:'take'+index});
  return {...result.timeline,clips};
}
test('linked roll, slip and slide preserve audio sync and remain valid after reopening',()=>{
  for(const mode of ['roll','slip','slide']){
    const original=editFixture(),before=JSON.stringify(original);
    const edited=precisionEdit(original,'v1',mode,.5,1/60);
    assert.equal(JSON.stringify(original),before,'Editing must be transactional');
    assert.ok(timeline.isVideoTimeline(JSON.parse(JSON.stringify(edited))),mode);
    for(let index=0;index<3;index++){
      const v=edited.clips.find(c=>c.id==='v'+index),a=edited.clips.find(c=>c.id==='a'+index);
      assert.deepEqual([a.start,a.duration,a.sourceIn,a.linkId],[v.start,v.duration,v.sourceIn,v.linkId],mode);
    }
    const center=edited.clips.find(c=>c.id==='v1');
    if(mode==='slip')assert.deepEqual([center.start,center.duration,center.sourceIn],[4,4,8.5]);
    if(mode==='slide')assert.deepEqual([center.start,center.duration,center.sourceIn],[4.5,4,8]);
    if(mode==='roll')assert.deepEqual([center.start,center.duration,center.sourceIn],[4.5,3.5,8.5]);
  }
});
test('linked precision edits reject locks and insufficient source handles without changing anything',()=>{
  const original=editFixture();original.tracks=original.tracks.map(t=>t.id==='audio1'?{...t,locked:true}:t);
  const snapshot=JSON.stringify(original);
  assert.throws(()=>precisionEdit(original,'v1','roll',.5,1/60),/Unlock/);
  assert.equal(JSON.stringify(original),snapshot);
  original.tracks=original.tracks.map(t=>({...t,locked:false}));
  assert.throws(()=>precisionEdit(original,'v1','slip',-12,1/60),/handles/);
});
test('keyframe paste maps effect instances, preserves Bezier easing, merges collisions and quantizes to frames',()=>{
  const base=editFixture().clips[2],effect=createVideoEffect('blur');
  effect.keyframes=[{parameter:'amount',time:1,value:10,curve:[.2,.1,.8,.9]},{parameter:'amount',time:2,value:30,easing:'ease-in'}];
  const source={...base,effects:[effect],keyframes:[{parameter:'x',time:1,value:.2},{parameter:'x',time:2,value:.6}]};
  assert.equal(copySelectedKeys(source,[{lane:'transform.x',index:0},{lane:'transform.x',index:1},
    {lane:`effect.${effect.id}.amount`,index:0},{lane:`effect.${effect.id}.amount`,index:1}]),4);
  const destinationEffect={...createVideoEffect('blur'),keyframes:[{parameter:'amount',time:0,value:0}]};
  const destination={...base,id:'other',effects:[destinationEffect],keyframes:[{parameter:'x',time:0,value:0}]};
  const patch=pasteSelectedKeys(destination,.507,60);
  assert.equal(patch.effects[0].id,destinationEffect.id);
  assert.deepEqual(patch.effects[0].keyframes.map(k=>k.time),[0,.5,1.5]);
  assert.deepEqual(patch.effects[0].keyframes[1].curve,[.2,.1,.8,.9]);
  assert.deepEqual(patch.keyframes.map(k=>k.value),[0,.2,.6]);
  assert.throws(()=>pasteSelectedKeys(destination,3.5,60),/beyond/);
  assert.throws(()=>pasteSelectedKeys({...destination,effects:[]},0,60),/matching/);
});
test('pivot stays fixed under rotation, nonuniform scale and flips on a widescreen canvas',()=>{
  const clip={...editFixture().clips[0],x:.1,y:-.1,scale:1.8,scaleY:.7,rotation:63,anchorX:.2,anchorY:.8,flipX:true};
  const aspect=16/9,t=transformAt(clip,0,aspect),a=clip.rotation*Math.PI/180;
  const sx=(clip.anchorX-.5)*clip.scale*-1,sy=(clip.anchorY-.5)*clip.scaleY;
  const worldX=t.x+Math.cos(a)*sx-Math.sin(a)*sy/aspect;
  const worldY=t.y+Math.sin(a)*sx*aspect+Math.cos(a)*sy;
  assert.ok(Math.abs(worldX-(clip.x+clip.anchorX-.5))<1e-10);
  assert.ok(Math.abs(worldY-(clip.y+clip.anchorY-.5))<1e-10);
});
test('animated outlined titles retain processed pixels while their final pictures move',async()=>{
  const scene=timeline.defaultTimeline();
  const added=timeline.addTitle(scene,0);const clip=added.clip;
  clip.title='Huelith';clip.effects=[createVideoEffect('outline')];clip.effects[0].amount=4;
  clip.keyframes=[{parameter:'x',time:0,value:-.2},{parameter:'x',time:1,value:.2}];
  const plan=createVideoRenderContract(added.timeline,320,180,60,false,320),cache=new ProcessedLayerCache();
  const sources={pauseUnused(){},frame:async()=>{throw Error('A title has no media decoder');}};
  const first=await renderBrowserPreviewFrame(plan,0,sources,false,undefined,cache);
  const firstPixels=Buffer.from(first.getContext('2d').getImageData(0,0,320,180).data);
  const second=await renderBrowserPreviewFrame(plan,1,sources,false,undefined,cache);
  assert.ok(cache.hits>0,'Transform animation must reuse the expensive title raster');
  assert.notDeepEqual(Buffer.from(second.getContext('2d').getImageData(0,0,320,180).data),firstPixels);
  cache.clear();
});
test('lossless preview cache enforces its byte budget and closes old decoded images on invalidation',async()=>{
  const previous=global.createImageBitmap,closed=[];
  global.createImageBitmap=async()=>({close(){closed.push(this);}});
  try{
    const cache=new PreviewFrameCache(100);
    assert.ok(cache.put(0,new Blob([new Uint8Array(40)])));
    assert.ok(cache.put(1,new Blob([new Uint8Array(40)])));
    assert.equal(cache.put(2,new Blob([new Uint8Array(40)])),false);
    assert.equal(cache.bytes,80);
    await cache.get(0);await cache.get(1);assert.equal(cache.hits,2);
    cache.clear();assert.equal(cache.bytes,0);assert.equal(closed.length,2);assert.equal(await cache.get(0),undefined);
  }finally{global.createImageBitmap=previous;}
});

test('preview frame cache retains only frames whose authored picture survives the edit',()=>{
  const original=editFixture(),cache=new PreviewFrameCache();
  for(const index of [60,300,540])cache.put(index,new Blob([new Uint8Array(4)]));
  const edited={...original,clips:original.clips.map(clip=>clip.id==='v1'?{...clip,x:.25}:clip.id==='v2'?{...clip,maintainPitch:true}:clip)};
  cache.retain(keepUnchangedPreviewFrames(original,edited,60));
  assert.equal(cache.has(60),true);assert.equal(cache.has(300),false);assert.equal(cache.has(540),true);
  assert.equal(cache.bytes,8);
});

test('100x retime stays valid through project reload, split and range audio plans',()=>{
  const original=editFixture(),clip=original.clips[0];
  const fast={...clip,...retimeClip(clip,100),linkId:undefined};
  assert.equal(fast.duration,.04);assert.equal(fast.maintainPitch,true);
  assert.ok(validSourceMap(fast.sourceMap));
  const edited={...original,clips:[fast]};
  assert.ok(timeline.isVideoTimeline(JSON.parse(JSON.stringify(edited))));
  const split=timeline.splitClip(edited,fast.id,.02,1/60);
  assert.ok(split.rightId);
  assert.ok(split.timeline.clips.every(item=>item.maintainPitch));
  const [audio]=timelineAudioSources(split.timeline,{start:.021,end:.04});
  assert.equal(audio.maintainPitch,true);assert.equal(audio.start,0);
  assert.ok(Math.abs(audioPositionAt(audio,.009).sourceTime-7)<1e-6);
  assert.throws(()=>retimeClip(clip,100.1),/100/);
});

test('crossfades overlap original audio handles and retain their timing inside range exports',()=>{
  const original=editFixture();
  const edited=editAudioCrossfade(original,'a1',.8);
  const [from,to]=timelineAudioSources(edited,{start:3.7,end:4.3}).filter(item=>item.trackId==='audio1');
  assert.ok(Math.abs(audioGainAt(from,.3)-.5)<1e-7);
  assert.ok(Math.abs(audioGainAt(to,.3)-.5)<1e-7);
  assert.ok(Math.abs(audioPositionAt(from,.3).sourceTime-audioPositionAt(to,.3).sourceTime)<1e-7);
  assert.equal(edited.clips.find(clip=>clip.id==='a1').start,4);
  assert.ok(timeline.isVideoTimeline(JSON.parse(JSON.stringify(edited))));
  const restored=editAudioCrossfade(edited,'a1',0);
  assert.equal(timelineAudioSources(restored,{start:3.7,end:4.3}).find(item=>item.id==='a0').duration,4-3.7);
});

test('delivery roles use audible tracks and retain their shared export range',()=>{
  const source=editFixture();
  source.tracks=source.tracks.map(track=>track.id==='audio1'?{...track,audioStem:'music'}:track);
  const range={start:1,end:6};
  const request={outputPath:'C:/QA/Film.mp4',directory:'C:/QA',range,width:1280,height:720,fps:60,bitrate:10000000,
    format:'mp4',transparent:false,package:{stems:true,stemGrouping:'roles'}};
  const plan=planDelivery([{request,source,width:1280,name:'Film'}]);
  assert.deepEqual(plan.steps.filter(step=>step.kind==='stem').map(({path,trackIds})=>[path,trackIds]),
    [['C:/QA/Film-game.wav',['video1']],['C:/QA/Film-music.wav',['audio1']]]);
  assert.equal(plan.requests[0].request.range,range);
});
