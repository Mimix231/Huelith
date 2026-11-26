const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const crypto = require('node:crypto').webcrypto;
const source = file => fs.readFileSync(path.join(root,file),'utf8');
function compile(file, mocks = {}) {
  const compiled = ts.transpileModule(source(file), { fileName:file, reportDiagnostics:true, compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX} });
  assert.deepEqual((compiled.diagnostics||[]).map(d=>ts.flattenDiagnosticMessageText(d.messageText, ' ')),[],file);
  const mod={exports:{}};
  new Function('module','exports','require','crypto',compiled.outputText)(mod,mod.exports,name=>{
    if(Object.hasOwn(mocks,name))return mocks[name];
    throw new Error(`Missing mock ${name} (${file})`);
  },crypto);
  return mod.exports;
}
const music=compile('src/editor/music/project.ts');
const fakeTimeline={
  MAX_TIMELINE:21600,
  isVideoTimeline:(timeline)=>timeline.clips.every(clip=>{const asset=timeline.assets.find(a=>a.id===clip.assetId);return asset&&clip.sourceIn+clip.duration<=asset.duration+0.02;}),
  defaultTimeline:()=>({assets:[],tracks:[{id:'audio1',name:'Audio',kind:'audio',muted:false,locked:false}],clips:[]}),
  makeAsset:(name,path,kind,duration)=>({id:crypto.randomUUID(),name,path,kind,duration}),
  addMediaClip:(timeline,asset,_,at)=>({timeline:{...timeline,assets:[...timeline.assets,asset],clips:[...timeline.clips,{
    id:crypto.randomUUID(),trackId:timeline.tracks.find(t=>t.kind==='audio'&&!t.locked).id,
    assetId:asset.id,start:at,sourceIn:0,duration:asset.duration,volume:1,opacity:1,fadeIn:0,fadeOut:0,
    x:0,y:0,scale:1,rotation:0,
  }]}}),
};
const handoff=compile('src/editor/music/video-handoff.ts',{'./project':music,'../video/timeline':fakeTimeline});
const hub=compile('src/editor/project-hub.ts',{'./music/project':music,'./types':{isDocument:()=>false},'./video/timeline':{isVideoTimeline:()=>true},
  './video/publishing':require('./helpers/load-typescript.cjs').loadTypeScript(path.join(root,'src/editor/video/publishing.ts'))});
const fresh=()=>({format:'huelith-video',version:1,id:crypto.randomUUID(),name:'My Movie',width:1920,height:1080,fps:60,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});

test('Round 17 connects a WAV soundtrack to an editable Music Studio snapshot',()=>{
  const song=music.newMusicProject('Theme');
  const result=handoff.composeMusicSoundtrack(fresh(),song,'C:/Audio/Theme.wav',45,16,48000);
  assert.equal(result.created,true);
  assert.equal(result.project.timeline.assets[0].kind,'audio');
  assert.equal(result.project.timeline.clips[0].duration,45);
  assert.equal(result.project.musicSources.length,1);
  assert.equal(result.project.musicSources[0].assetId,result.assetId);
  assert.equal(result.project.musicSources[0].project.id,song.id);
  assert.equal(hub.isVideoProject(result.project),true);
  assert.equal(handoff.linkedMusicForAsset(result.project,result.assetId).project.name,'Theme');
  assert.equal(handoff.linkedMusicForAsset(result.project,'not-a-real-asset'),undefined);
  assert.equal(music.isMusicProject(JSON.parse(JSON.stringify(result.project.musicSources[0].project))),true);
});

test('re-rendering a linked composition updates its media rather than duplicating clips',()=>{
  const song=music.newMusicProject('Theme');
  const first=handoff.composeMusicSoundtrack(fresh(),song,'C:/Audio/V1.wav',45);
  const moved={...first.project,timeline:{...first.project.timeline,clips:first.project.timeline.clips.map(c=>({...c,start:11,volume:0.4,duration:15}))}};
  const edited={...song,name:'Theme Revised',bpm:150};
  const updated=handoff.composeMusicSoundtrack(moved,edited,'C:/Audio/V2.wav',8);
  assert.equal(updated.created,false);
  assert.equal(updated.assetId,first.assetId);
  assert.equal(updated.project.timeline.assets.length,1);
  assert.equal(updated.project.timeline.clips.length,1);
  assert.equal(updated.project.timeline.assets[0].revision,1);
  assert.equal(updated.project.timeline.assets[0].path,'C:/Audio/V2.wav');
  assert.equal(updated.project.timeline.clips[0].start,11);
  assert.equal(updated.project.timeline.clips[0].volume,0.4);
  assert.equal(updated.project.timeline.clips[0].duration,8);
  assert.equal(updated.project.musicSources[0].project.bpm,150);
});

test('shorter re-renders preserve audio clip position and clamp source trims',()=>{
  const song=music.newMusicProject('Theme');
  const first=handoff.composeMusicSoundtrack(fresh(),song,'C:/Audio/V1.wav',30);
  const clip=first.project.timeline.clips[0];
  const edited={...first.project,timeline:{...first.project.timeline,clips:[{...clip,sourceIn:12,start:18,duration:10}]}};
  const refreshed=handoff.composeMusicSoundtrack(edited,song,'C:/Audio/V2.wav',3);
  assert.equal(refreshed.project.timeline.clips[0].start,18);
  assert.equal(refreshed.project.timeline.clips[0].sourceIn,3-1/240);
  assert.ok(refreshed.project.timeline.clips[0].duration<=1/240+0.001);
});

test('removing a linked soundtrack asset removes stale music link metadata',()=>{
  const first=handoff.composeMusicSoundtrack(fresh(),music.newMusicProject(),'browser:123/theme.wav',20);
  const deleted={...first.project,timeline:{...first.project.timeline,assets:[],clips:[]}};
  const pruned=handoff.pruneLinkedMusicSources(deleted);
  assert.deepEqual(pruned.musicSources,[]);
  assert.equal(hub.isVideoProject(deleted),false);
});

test('invalid music snapshots and invalid export path do not create tracks',()=>{
  assert.throws(()=>handoff.composeMusicSoundtrack(fresh(),{...music.newMusicProject(),bpm:500},'C:/Audio/broken.wav',2),/invalid music/i);
  assert.throws(()=>handoff.composeMusicSoundtrack(fresh(),music.newMusicProject(),'',2),/invalid path|invalid path or duration/i);
});

test('importer accepts a SoundFont reported as larger than 256 MB without preflight rejection',async()=>{
  const loader=compile('src/editor/music/soundfonts.ts',{'./sf2':{parseSoundFont:()=>({presets:[{bank:0,preset:0,name:'Imported Instrument'}],name:'Large SF2'})}});
  const simulatedLargeFile={name:'large-library.sf2',size:320*1024*1024,arrayBuffer:async()=>new Uint8Array(128).buffer};
  const imported=await loader.importSoundFontFile(simulatedLargeFile);
  assert.equal(imported.library.name,'large-library.sf2');
  assert.equal(imported.library.presetCount,1);
  assert.equal(imported.bank.name,'Large SF2');
  assert.equal(imported.cached,false); // IndexedDB is absent in this test runtime
});

test('SoundFont no longer checks hardcoded 256 MB limits in parsing or importing',()=>{
  const parser=source('src/editor/music/sf2.ts');
  const loader=source('src/editor/music/soundfonts.ts');
  assert.doesNotMatch(parser,/SF2_MAX_FILE|smaller than 256 MB/);
  assert.doesNotMatch(loader,/MAX_SF2_BYTES|exceeds the 256 MB|over 256 MB/);
  assert.match(loader,/file\s*\?\?\s*bytes|file\s*\?\?\s*bytes/); // large browser files stored as File objects
  assert.match(loader,/value instanceof Blob/);
});

test('Round 17 app connects both editors and preserves browser audio on restart',()=>{
  const app=source('src/App.tsx');
  const video=source('src/components/VideoWorkspace.tsx');
  const musicUi=source('src/components/MusicWorkspace.tsx');
  const assets=source('src/editor/video/media-assets.ts');
  const meta=source('src/editor/project-hub.ts');
  assert.match(app,/renderMusicWav\(authoring/);
  assert.match(app,/composeMusicSoundtrack\(target/);
  assert.match(app,/persistLinkedSoundtrack\(/);
  assert.match(app,/onEditLinkedMusic=\{editLinkedMusic\}/);
  assert.match(musicUi,/Send to Video Editor/);
  assert.match(video,/Edit in Music Studio/);
  assert.match(assets,/cachedLinkedSoundtrack\(asset.id\)/);
  assert.match(meta,/musicSources\?: LinkedMusicSource\[\]/);
});

test('new or edited TypeScript modules all transpile without syntax errors',()=>{
  for(const f of ['src/editor/music/video-handoff.ts','src/editor/music/soundfonts.ts','src/editor/music/sf2.ts','src/editor/project-hub.ts',
    'src/editor/video/media-assets.ts','src/App.tsx','src/components/MusicWorkspace.tsx','src/components/VideoWorkspace.tsx']){
    const compiled=ts.transpileModule(source(f),{fileName:f,reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}});
    assert.equal(compiled.diagnostics?.length??0,0,f);
  }
});
