const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createCanvas}=require('../scripts/video-canvas-runtime.cjs');
const {newVideoProject,isVideoProject}=require('../src/editor/project-hub.ts');
const {newTrack,defaultTimeline,addMediaClip,addTitle,makeAsset,activeClips}=require('../src/editor/video/timeline.ts');
const {moveVideoTrack,duplicateVideoTrack,deleteVideoTrack,updateVideoTrack}=require('../src/editor/video/track-editing.ts');
const {groupVideoClips,linkedSelection,moveSelectedClips,splitLinkedClips,trimLinkedBoundary,deleteClips}=require('../src/editor/video/timeline-edits.ts');
const {addCaptions,captionCues,serializeCaptions,parseCaptions,correctedCaption,splitCaption,mergeCaptions}=require('../src/editor/video/captions.ts');
const {timelineAudioSources,audioGainAt,audioPanAt}=require('../src/editor/video/audio-plan.ts');
const {selectionExportRange,countExportFrames}=require('../src/editor/video/export-ranges.ts');
const {publishingEvidence,suggestPublishing,publishingChecks,publishingPackage}=require('../src/editor/video/publishing.ts');
const {motionKeys}=require('../src/editor/video/motion.ts');
const {changeCanvasFormat}=require('../src/editor/video/canvas-formats.ts');
const {addLinkedVariant,addSequence,switchSequence}=require('../src/editor/video/sequences.ts');
const {VIDEO_EFFECT_VARIANTS}=require('../src/editor/video/effect-variants.ts');
const {createLibraryVideoEffect}=require('../src/editor/video/effect-previews.ts');
const {applyLibraryClipCard}=require('../src/editor/video/library-drop.ts');
const {PreviewGameplayAccents}=require('../src/editor/video/time-stretch.ts');
const {createVideoRenderContract}=require('../src/editor/video/preview-render-contract.ts');
const {renderBrowserPreviewFrame}=require('../src/editor/video/preview-frame-compositor.ts');
const {gpuFrameGraph,gpuLayerGeometry}=require('../src/editor/video/gpu/render-graph.ts');
const {prepareNativeVisualPlan}=require('../src/editor/video/native-timeline-export.ts');
const {GpuOverlayRasterCache}=require('../src/editor/video/gpu/overlay-raster.ts');
const fs=require('node:fs');
const ts=require('typescript');

const reopened=timeline=>{
  const document=JSON.parse(JSON.stringify({...newVideoProject('Gameplay edit',1920,1080,60),timeline}));
  assert.ok(isVideoProject(document),'A saved .huelith project should reopen');
  return document.timeline;
};

test('101 empty tracks leave active composition unchanged and persisted visual track order changes the pixels',async()=>{
  const original=defaultTimeline();
  const blue=makeAsset('Blue','C:/blue.png','image',0,8,8);
  const red=makeAsset('Red','C:/red.png','image',0,8,8);
  const base=addMediaClip(original,blue,'video1',0);
  const overlay=addMediaClip(base.timeline,red,'video2',0);
  let timeline=overlay.timeline;
  for(let i=0;i<101;i++)timeline=newTrack(timeline,i%2?'audio':'video');
  timeline=reopened(timeline);
  assert.equal(timeline.tracks.length,105);
  assert.deepEqual(activeClips(timeline,2).map(clip=>clip.id),activeClips(overlay.timeline,2).map(clip=>clip.id));
  const render=async scene=>{
    const frame=await renderBrowserPreviewFrame(createVideoRenderContract(scene,8,8,60),2,{
      pauseUnused(){},async frame(asset){
        const canvas=createCanvas(8,8),context=canvas.getContext('2d');
        context.fillStyle=asset.id===red.id?'#ff0000':'#0000ff';context.fillRect(0,0,8,8);
        return canvas;
      },
    },false);
    return [...frame.getContext('2d').getImageData(4,4,1,1).data];
  };
  assert.deepEqual(await render(timeline),[255,0,0,255]);
  const order=moveVideoTrack(timeline,'video1',0);
  assert.deepEqual(await render(reopened(order)),[0,0,255,255]);
  const renamed=updateVideoTrack(order,'video1',{name:'Gameplay',height:98,collapsed:true});
  const copied=duplicateVideoTrack(renamed,'video1');
  const row=copied.tracks.find(track=>track.name==='Gameplay copy');
  assert.equal(row.height,98);
  assert.equal(copied.clips.find(clip=>clip.trackId===row.id).assetId,blue.id);
  const removed=deleteVideoTrack(copied,row.id);
  assert.deepEqual(removed,renamed);
});

test('linked and grouped edits preserve timing and reject partial changes on locked tracks',()=>{
  const picture=makeAsset('Capture','C:/capture.mp4','video',20,1920,1080);
  const recording=makeAsset('Narration','C:/voice.wav','audio',20);
  const base=addMediaClip(defaultTimeline(),picture,'video1',2);
  const audio=addMediaClip(base.timeline,recording,'audio1',2);
  const pictureClip={...base.clip,sourceIn:2,duration:4,linkId:'take'};
  const audioClip={...audio.clip,sourceIn:2,duration:4,linkId:'take'};
  const title=addTitle({...audio.timeline,clips:[pictureClip,audioClip]},2,'Chapter',undefined,4);
  const extended=trimLinkedBoundary(title.timeline,audioClip.id,'audio','left',1.5,60);
  const take=extended.clips.find(clip=>clip.id===audioClip.id);
  assert.deepEqual([take.start,take.sourceIn,take.duration,take.linkId],[1.5,1.5,4.5,'take']);
  assert.equal(extended.clips.find(clip=>clip.id===pictureClip.id).start,2);
  const group=groupVideoClips(extended,[pictureClip.id,title.clip.id]);
  assert.deepEqual(new Set(linkedSelection(group,[title.clip.id])),new Set([title.clip.id,pictureClip.id,audioClip.id]));
  const moved=moveSelectedClips(group,[title.clip.id],title.clip.id,1,title.clip.trackId);
  assert.deepEqual(reopened(moved).clips.map(clip=>clip.start),[3,2.5,3]);
  const locked={...moved,tracks:moved.tracks.map(track=>track.id===audioClip.trackId?{...track,locked:true}:track)};
  assert.equal(deleteClips(locked,[title.clip.id]),locked);
  assert.equal(splitLinkedClips(locked,[pictureClip.id],4,1/60).timeline,locked);
});

test('corrected speech retains timing through caption split, merge, subtitle export, and project reopen',()=>{
  const spoken={id:'spoken',start:13,end:16,text:'storm fort night',needsReview:true,words:[
    {text:'storm',start:.2,end:.5},{text:'fort',start:1.2,end:1.5},{text:'night',start:2.1,end:2.5},
  ]};
  let timeline=addCaptions(defaultTimeline(),[spoken],'speech');
  const clip=timeline.clips[0];
  const corrected=correctedCaption(clip,'Storm Fort Night');
  assert.equal(corrected.caption.needsReview,false);
  assert.equal(corrected.caption.words[1].start,1.2);
  timeline=splitCaption({...timeline,clips:[corrected]},clip.id,14,60);
  assert.deepEqual(captionCues(timeline).map(cue=>[cue.text,cue.start,cue.end]),[['Storm',13,14],['Fort Night',14,16]]);
  assert.ok(Math.abs(captionCues(timeline)[1].words[0].start-.2)<1e-8);
  const merged=reopened(mergeCaptions(timeline,timeline.clips.map(item=>item.id)));
  assert.ok(Math.abs(captionCues(merged)[0].words[1].start-1.2)<1/48000);
  const vtt=parseCaptions(serializeCaptions(captionCues(merged),'vtt'));
  assert.deepEqual(vtt.cues.map(cue=>[cue.text,cue.start,cue.end]),[['Storm Fort Night',13,16]]);
});

test('highlighted captions reuse the GPU overlay until the spoken word changes',()=>{
  const scene=addCaptions(defaultTimeline(),[{id:'cue',start:1,end:3,text:'Storm circle',words:[
    {text:'Storm',start:0,end:1},{text:'circle',start:1,end:2},
  ]}],'speech');
  const contract=createVideoRenderContract(scene,320,180,60,false,320);
  const cache=new GpuOverlayRasterCache();
  const frame=time=>{
    const graph=gpuFrameGraph(contract,time);
    assert.ok(graph,'A timed caption should keep the live GPU path');
    return cache.get(graph.layers[0],graph,320);
  };
  const first=frame(1.2);
  assert.equal(frame(1.8),first);
  const next=frame(2.4);
  assert.notEqual(next,first);
  assert.notDeepEqual(first.getContext('2d').getImageData(0,0,320,180).data,
    next.getContext('2d').getImageData(0,0,320,180).data);
  cache.clear();
});

test('track transcription sends only the chosen sound and restores its exact timeline offset',async()=>{
  const sound=makeAsset('Narration','C:/narration.wav','audio',4);
  const other=makeAsset('Music','C:/unused.wav','audio',45);
  const music=addMediaClip(defaultTimeline(),other,'audio1',0);
  const scene=newTrack(music.timeline,'audio','dialogue');
  const track=scene.tracks.at(-1);
  const edited=addMediaClip(scene,sound,track.id,20).timeline;
  const file=require.resolve('../src/editor/video/speech-captions.ts');
  const output=ts.transpileModule(fs.readFileSync(file,'utf8'),{fileName:file,compilerOptions:{
    target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,
  }}).outputText;
  const module={exports:{}};
  const deps={
    './timeline':require('../src/editor/video/timeline.ts'),
    './audio-plan':require('../src/editor/video/audio-plan.ts'),
    './library':{resolvedAssetPath:async asset=>{assert.equal(asset.id,sound.id);return asset.path;}},
    '@tauri-apps/api/event':{listen:async()=>()=>{}},
    '@tauri-apps/api/core':{invoke:async(name,args)=>{
      assert.equal(name,'video_transcribe');
      assert.equal(args.duration,4);
      assert.equal(args.audio.length,1);
      assert.equal(args.audio[0].assetId,sound.id);
      assert.equal(args.audio[0].start,0);
      return [{id:'first',text:'Storm circle',start:.1,end:1.2,words:[{text:'Storm',start:0,end:.4}]}];
    }},
  };
  new Function('module','exports','require',output)(module,module.exports,name=>deps[name]);
  const cues=await module.exports.transcribeVideoTimeline(edited,'en',new AbortController().signal,()=>{}, {trackId:track.id});
  assert.deepEqual([cues[0].start,cues[0].end,cues[0].words[0].start],[20.1,21.2,0]);
});

test('ranged audio automation ducks on measured speech, preserves silence, and uses source-relative mix times',()=>{
  const voice={...makeAsset('Voice','C:/voice.wav','audio',5),waveform:[0,.8,.8,0,0]};
  const music=makeAsset('Music','C:/music.wav','audio',8);
  const base=addMediaClip(defaultTimeline(),music,'audio1',0);
  const added=newTrack(base.timeline,'audio','dialogue');
  const voiceTrack=added.tracks.find(track=>track.purpose==='dialogue');
  const take=addMediaClip(added,voice,voiceTrack.id,0);
  const mixed={...take.timeline,tracks:take.timeline.tracks.map(track=>track.id!=='audio1'?track:{...track,
    panKeys:[{time:0,value:0},{time:4,value:.8}],gainKeys:[{time:0,value:1},{time:4,value:.6}],
    ducking:{triggerTrackId:voiceTrack.id,amount:.8,sensitivity:.3,minimumGain:.25,attack:.1,release:.2},
  })};
  const [ranged]=timelineAudioSources(reopened(mixed),{start:.5,end:4}).filter(source=>source.assetId===music.id);
  assert.equal(ranged.start,0);
  assert.equal(ranged.sourceIn,.5);
  assert.equal(ranged.duration,3.5);
  assert.ok(Math.abs(audioGainAt(ranged,.1)-.94)<1e-6);
  assert.ok(Math.abs(audioGainAt(ranged,1)-.2125)<1e-6);
  assert.ok(Math.abs(audioGainAt(ranged,3)-.65)<1e-6);
  assert.ok(Math.abs(audioPanAt(ranged,1)-.3)<1e-6);
});

test('selection export has a half-open span and publishing uses only real timed evidence in the selected range',()=>{
  const footage=makeAsset('Fortnite recording','C:/capture.mp4','video',62,1920,1080);
  const base=addMediaClip(defaultTimeline(),footage,'video1',0);
  const split=splitLinkedClips(base.timeline,[base.clip.id],1/60,1/60);
  const selected=selectionExportRange(split.timeline,split.ids,60);
  assert.equal(selected.start,1/60);
  assert.equal(countExportFrames(selected.start,selected.end,60),3719);
  assert.equal(countExportFrames(selected.start,selected.end,30),1860);
  const cues=[{id:'a',start:0,end:1,text:'Hidden intro'},
    {id:'b',start:10,end:11,text:'Fortnite storm circle'},
    {id:'c',start:24,end:25,text:'Rotation through the storm'},
    {id:'d',start:42,end:43,text:'Final Fortnite fight'}];
  const withCaptions=addCaptions(split.timeline,cues,'speech');
  const evidence=publishingEvidence(withCaptions,{start:10,end:60});
  const brief={topic:'Fortnite storm rotation',audience:'beginnende spelers',language:'nl',notes:'',keywords:'Fortnite, Fortnite, celebrity gossip'};
  const fields=suggestPublishing('Gameplay',brief,evidence);
  assert.match(fields.titles,/voor beginnende spelers/);
  assert.match(fields.chapters,/^00:00 Fortnite storm circle\n00:14 Rotation through the storm\n00:32 Final Fortnite fight$/);
  assert.doesNotMatch(fields.tags,/gossip|hidden/);
  const draft={brief,fields:{...fields,titles:'My manually edited Fortnite title'},range:{start:10,end:60}};
  const saved={...newVideoProject('Gameplay',1920,1080,60),timeline:withCaptions,publishing:{main:draft}};
  assert.ok(isVideoProject(JSON.parse(JSON.stringify(saved))));
  assert.equal(JSON.parse(publishingPackage('Gameplay',draft,'json')).fields.titles,'My manually edited Fortnite title');
  assert.match(publishingPackage('Gameplay',draft,'txt'),/00:14 Rotation/);
  assert.ok(!publishingChecks(draft,'Gameplay',evidence).some(check=>check.blocking));
  const repeated={...draft,fields:{...fields,tags:'Fortnite, fortnite'}};
  assert.ok(publishingChecks(repeated,'Gameplay',evidence).some(check=>check.label==='Repetition'&&check.blocking));
  const moving=addTitle(withCaptions,15,'Storm rotation');
  const animated={...moving.clip,keyframes:motionKeys(moving.clip,'slide-left',.5)};
  assert.ok(reopened({...moving.timeline,clips:moving.timeline.clips.map(clip=>clip.id===animated.id?animated:clip)}).clips.at(-1).keyframes.length>3);
});

test('a vertical copy retains the original layout and restores its starting size after reopening',()=>{
  const project=newVideoProject('Original',1920,1080,60);
  const {timeline}=addTitle(defaultTimeline(),0,'Build reveal');
  const portrait=changeCanvasFormat(addSequence({...project,timeline},'Short',true),{width:1080,height:1920});
  const saved=JSON.parse(JSON.stringify(portrait));
  assert.ok(isVideoProject(saved));
  assert.equal(saved.timeline.clips[0].title,'Build reveal');
  assert.equal(switchSequence(saved,'main').width,1920);
  assert.equal(switchSequence(saved,'main').height,1080);
  assert.equal(changeCanvasFormat(saved,'original').width,1920);
  assert.throws(()=>changeCanvasFormat(saved,{width:1081,height:1920}),/even dimensions/);
});

test('switching a landscape clip to 9:16 actually fills the portrait frame without stretching',async()=>{
  const asset=makeAsset('Widescreen source','C:\\capture.mp4','video',6,160,90);
  const {timeline}=addMediaClip(defaultTimeline(),asset,'video1',0);
  const project={...newVideoProject('Wide',160,90,60),timeline};
  const portrait=changeCanvasFormat(project,{width:90,height:160});
  const frame=createCanvas(160,90),ctx=frame.getContext('2d');
  ctx.fillStyle='#ff0000';ctx.fillRect(0,0,160,90);
  ctx.fillStyle='#0080ff';ctx.fillRect(40,0,80,90);
  const reader={pauseUnused(){},async frame(){return frame;}};
  const contract=source=>createVideoRenderContract(source,90,160,60);
  const pixel=(canvas,x,y)=>Array.from(canvas.getContext('2d').getImageData(x,y,1,1).data);
  const before=await renderBrowserPreviewFrame(contract(timeline),1,reader);
  assert.deepEqual(pixel(before,1,1),[0,0,0,255]);
  const after=await renderBrowserPreviewFrame(contract(portrait.timeline),1,reader);
  // The colored sides must be cropped out, not squeezed into the portrait.
  for(const [x,y] of [[1,1],[88,1],[45,80],[1,158],[88,158]])assert.deepEqual(pixel(after,x,y),[0,128,255,255]);
  const [layer]=gpuFrameGraph(contract(portrait.timeline),1).layers;
  const geometry=gpuLayerGeometry(layer,90,160,160,90);
  assert.equal(geometry.positionScale[3],1);
  assert.ok(Math.abs((geometry.positionScale[2]*90)/160-16/9)<1e-8);
  const plan=await prepareNativeVisualPlan({timeline:portrait.timeline,range:{start:0,end:6},width:90,height:160,fps:60});
  assert.equal(plan.clips[0].fit,'fill');
});

test('aspect changes preserve deliberate framing and Original removes only the generated fill after reopen',()=>{
  const {timeline,clip}=addMediaClip(defaultTimeline(),makeAsset('Footage','C:\\capture.mp4','video',4,1920,1080),'video1',0);
  const {timeline:withTitle,clip:title}=addTitle(timeline,0,'Overlay');
  const pip={...clip,id:'pip',trackId:'video2',scale:.36,x:.22};
  const manual={...clip,id:'manual',start:4,fit:'fit'};
  const locked={...clip,id:'locked',trackId:'locked-track'};
  const next={...withTitle,tracks:[...withTitle.tracks,{id:'locked-track',name:'Locked',kind:'video',muted:false,locked:true}],
    clips:[clip,pip,manual,locked,title]};
  const project={...newVideoProject('Wide',1920,1080,60),timeline:next};
  const portrait=changeCanvasFormat(project,{width:1080,height:1920});
  assert.equal(portrait.timeline.clips[0].fit,'fill');
  assert.deepEqual(portrait.timeline.clips.slice(1),[pip,manual,locked,title]);
  assert.strictEqual(changeCanvasFormat(project,{width:1280,height:720}).timeline,next);
  const saved=JSON.parse(JSON.stringify(portrait));
  assert.ok(isVideoProject(saved));
  assert.deepEqual(changeCanvasFormat(saved,'original').timeline.clips,next.clips);
  const linked=addLinkedVariant(project,'portrait');
  assert.equal(linked.timeline.clips[0].fit,'fill');
  assert.deepEqual(switchSequence(linked,'main').timeline.clips,next.clips);
});

test('SEO ranks real in-range title overlays as keyword evidence and keeps private text out',()=>{
  let {timeline}=addTitle(defaultTimeline(),0,'Off-range intro',undefined,2);
  timeline=addTitle(timeline,4,'Minecraft Lava Bridge',undefined,2).timeline;
  const hidden=addTitle(timeline,4,'Private draft title',undefined,2).clip;
  timeline={...timeline,tracks:[...timeline.tracks,{kind:'title',name:'Hidden overlays',id:'hidden',muted:true,locked:false}],
    clips:[...timeline.clips,{...hidden,trackId:'hidden'}]};
  const evidence=publishingEvidence(timeline,{start:3,end:6});
  assert.deepEqual(evidence.overlays,[{time:1,text:'Minecraft Lava Bridge'}]);
  const draft={language:'en',topic:'',audience:'',notes:'',keywords:'unrelated giveaway'};
  const copy=suggestPublishing('Project file',draft,evidence);
  assert.match(copy.tags,/Minecraft Lava Bridge/);
  assert.match(copy.keywords,/Lava Bridge/);
  assert.match(copy.tiktokCaption,/Minecraft Lava Bridge/);
  assert.doesNotMatch(copy.keywords,/giveaway|Private|intro/);
});

test('variation preview settings and timeline application are identical and persist as editable snapshots',()=>{
  const {timeline,clip}=addTitle(defaultTimeline(),0,'Title');
  const [look]=VIDEO_EFFECT_VARIANTS.filter(look=>look.id==='edge-frame');
  const expected=createLibraryVideoEffect('vignette',look.id);
  const card={kind:'effect',id:'vignette',variation:look.id};
  const applied=applyLibraryClipCard(timeline,card,clip.id).clip.effects[0];
  assert.deepEqual({...applied,id:expected.id},expected);
  assert.equal(timeline.clips[0].effects,undefined);
  assert.equal(applyLibraryClipCard(timeline,{...card,variation:'missing'},clip.id),undefined);
  assert.equal(reopened({...timeline,clips:[{...clip,effects:[applied]}]}).clips[0].effects[0].mask.invert,true);
});

test('Gameplay Accents map recorded stereo hits, not a resampled pitch or synthetic clicks',()=>{
  const dsp=new PreviewGameplayAccents(),sourceLength=96000;
  const left=new Float32Array(sourceLength).fill(.02),right=new Float32Array(sourceLength).fill(.02);
  const hits=[13440,36000,70080,92016];
  for(const at of hits){left.fill(.8,at,at+192);right.fill(-.4,at,at+192);}
  const out=Array.from({length:24000},(_,i)=>dsp.sample(i,0,sourceLength,at=>at*4,[left,right]));
  for(const at of hits){
    const peak=out.slice(at/4-100,at/4+180).find(([l])=>l>.7);
    assert.ok(peak);
    assert.ok(Math.abs(peak[1]+peak[0]*.5)<.0001);
  }
  assert.ok(out.slice(10500,16000).every(([l,r])=>!l&&!r));
});
