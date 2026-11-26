const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const root=path.resolve(__dirname,'..');
const source=file=>fs.readFileSync(path.join(root,file),'utf8');
function load(file,dependencies={}){
  const transpiled=ts.transpileModule(source(file),{fileName:file,reportDiagnostics:true,
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}});
  assert.deepEqual((transpiled.diagnostics??[]).filter(item=>item.category===ts.DiagnosticCategory.Error),[],file);
  const mod={exports:{}};
  new Function('module','exports','require',transpiled.outputText)(mod,mod.exports,name=>{
    if(Object.hasOwn(dependencies,name))return dependencies[name];
    throw Error(`Unexpected dependency ${name} in ${file}`);
  });
  return mod.exports;
}
const model=load('src/editor/music/project.ts');
const audio={};
const banks={};
const health=load('src/editor/music/project-health.ts',{'./project':model,'./audio-assets':audio,'./soundfonts':banks});

function testProject(){
  const project=model.newMusicProject('Project recovery test');
  const track=model.newMusicTrack('Recorded voice','audio',0);
  const asset={id:'record-1',name:'Voice.wav',source:'cache://music-audio',durationSeconds:10,sampleRate:48000,
    channels:2,bytes:1200,recorded:true,waveform:[.1,.8,.4]};
  track.audioClips=[{id:'clip-1',assetId:asset.id,startBeat:0,sourceInSec:0,sourceOutSec:5,
    gain:1,fadeInSec:0,fadeOutSec:0}];
  return {...project,tracks:[track],audioAssets:[asset]};
}

test('project health checks only referenced assets and never deletes shared cached media',async()=>{
  const project=testProject();
  const extra={...project.audioAssets[0],id:'unused',name:'Other song.wav'};
  project.audioAssets.push(extra);
  const checked=[];
  const report=await health.inspectMusicProjectMedia(project,async item=>{checked.push(item.id);return true;},async()=>true);
  assert.equal(report.ready,true);
  assert.equal(report.audioCount,1);
  assert.deepEqual(checked,['record-1']);
  assert.deepEqual(report.unreferencedAudio.map(item=>item.id),['unused']);
  assert.equal(report.missing.length,0);
});

test('project health pinpoints missing audio and SF2 files without hiding source IDs',async()=>{
  const project=testProject();
  const bank={id:'sf2-old',name:'Favorite.sf2',subtitle:'SF2 bank',source:'cache://soundfont',imported:true,presetCount:1,
    presets:[{bank:0,preset:0,name:'Piano'}]};
  project.soundfonts=[bank];
  const midi=model.newMusicTrack('Lead','soundfont',1);
  midi.soundfont=bank.id;
  midi.patterns=[{id:'p1',name:'Pattern',start:0,length:4,
    notes:[{id:'n1',pitch:60,beat:0,length:1,velocity:.8}]}];
  project.tracks.push(midi);
  const report=await health.inspectMusicProjectMedia(project,async()=>false,async()=>false);
  assert.equal(report.ready,false);
  assert.deepEqual(report.missing.map(issue=>`${issue.type}:${issue.id}`),['audio:record-1','soundfont:sf2-old']);
  assert.deepEqual(report.missing.map(issue=>issue.references),[1,1]);
});

test('project health reports malformed references as structural issues, not as successful projects',async()=>{
  const p=testProject();
  p.audioAssets=[];
  const report=await health.inspectMusicProjectMedia(p,async()=>true,async()=>true);
  assert.ok(report.missing.some(issue=>issue.type==='project'));
  assert.ok(report.missing.some(issue=>issue.type==='audio'&&issue.id==='record-1'));
});

/** Minimal asynchronous IndexedDB simulator that also catches invalid delete(range).
 * Transaction completion waits until all follow-up operations enqueued from
 * request success handlers have completed, matching IndexedDB semantics. */
function installIndexedDb(){
  const maps=new Map();
  const bound=(lo,hi)=>({low:lo,high:hi});
  globalThis.IDBKeyRange={bound};
  globalThis.indexedDB={open(name){
    const request={result:null,error:null};
    setImmediate(()=>{
      let memory=maps.get(name),first=false;
      if(!memory){memory=new Map();maps.set(name,memory);first=true;}
      const db={objectStoreNames:{contains:()=>true},createObjectStore(){},close(){},
        transaction(){
          const tx={oncomplete:null,onerror:null,onabort:null,error:null,outstanding:0,finished:false};
          const scheduleComplete=()=>setImmediate(()=>{
            if(!tx.finished&&tx.outstanding===0){tx.finished=true;tx.oncomplete?.();}
          });
          const requestFor=callback=>{
            const req={result:undefined,error:null,onsuccess:null,onerror:null};
            tx.outstanding++;
            setImmediate(()=>{
              try{req.result=callback();req.onsuccess?.();}
              catch(error){req.error=error;req.onerror?.();tx.onerror?.();}
              finally{tx.outstanding--;scheduleComplete();}
            });
            return req;
          };
          const keys=range=>[...memory.keys()].filter(key=>!range||(key>=range.low&&key<=range.high)).sort();
          const store={
            get(key){return requestFor(()=>memory.get(key));},
            getKey(key){return requestFor(()=>memory.has(key)?key:undefined);},
            getAll(){return requestFor(()=>[...memory.values()]);},
            getAllKeys(range){return requestFor(()=>keys(range));},
            put(value,key){return requestFor(()=>{memory.set(key,structuredClone(value));return key;});},
            delete(key){if(typeof key!=='string')throw Error('IDBObjectStore.delete must receive a valid key, not a range');
              return requestFor(()=>{memory.delete(key);});},
          };
          tx.objectStore=()=>store;
          tx.abort=()=>{tx.finished=true;tx.onabort?.();};
          scheduleComplete();
          return tx;
        }};
      request.result=db;
      if(first)request.onupgradeneeded?.();
      request.onsuccess?.();
    });
    return request;
  }};
  return maps;
}

test('music crash recovery stores independently versioned edits and deletes all history on save',async()=>{
  const database=installIndexedDb();
  const recovery=load('src/editor/music/recovery.ts',{'./project':model});
  const oldNow=Date.now;
  let now=1_800_000_000_000;
  Date.now=()=>now;
  try{
    const first=testProject();
    assert.equal(model.isMusicProject(first),true);
    await recovery.storeMusicRecovery(first,'D:\\music\\demo.huelith');
    now+=70_000;
    const edited={...first,name:'After EQ changes'};
    await recovery.storeMusicRecovery(edited,'D:\\music\\demo.huelith');
    const versions=await recovery.readMusicRecovery();
    assert.ok(versions.length>=2);
    assert.equal(versions[0].project.name,'After EQ changes');
    assert.ok(versions.some(v=>v.project.name==='Project recovery test'&&v.version));
    assert.deepEqual(versions[0].project.audioAssets,first.audioAssets);
    assert.equal(versions[0].path,'D:\\music\\demo.huelith');
    await recovery.clearMusicRecovery(first.id);
    assert.deepEqual(await recovery.readMusicRecovery(),[]);
    assert.equal(database.get('huelith-music-recovery-v1').size,0);
  }finally{Date.now=oldNow;}
});

test('music recovery refuses invalid composition and too-large snapshots before persistence',async()=>{
  installIndexedDb();
  const recovery=load('src/editor/music/recovery.ts',{'./project':model});
  await assert.rejects(recovery.storeMusicRecovery({...testProject(),bpm:-100}),/invalid music/);
  await assert.rejects(recovery.storeMusicRecovery(testProject(),'x'.repeat(4097)),/Invalid music recovery path/);
});

test('video crash-recovery cleanup deletes actual IndexedDB keys including versions',async()=>{
  const database=installIndexedDb();
  const video=load('src/editor/video/recovery.ts',{'../project-hub':{isVideoProject:()=>true}});
  const project={id:'video-1',format:'huelith-video',version:1};
  await video.storeVideoRecovery(project,'movie.huelith');
  assert.equal((await video.readVideoRecovery()).length,1);
  await video.clearVideoRecovery(project.id);
  assert.deepEqual(await video.readVideoRecovery(),[]);
  assert.equal(database.get('huelith-video-recovery-v1').size,0);
});

test('Round 24 UI exposes music recovery and project media health with accessible controls',()=>{
  const app=source('src/App.tsx');const ui=source('src/components/MusicWorkspace.tsx');
  for(const item of ['storeMusicRecovery','readMusicRecovery','clearMusicRecovery','Restore music','Music recovery version'])
    assert.ok(app.includes(item),item);
  assert.match(app,/pendingMusicRecovery.current=\{project:musicProject,path:musicPath\}/);
  assert.match(app,/\(!videoProject \|\| videoSaved\) && \(!musicProject \|\| musicSaved\)/);
  for(const item of ['Review audio and SoundFont sources','Refresh music media report','Relink SF2','Relink audio'])
    assert.ok(ui.includes(item),item);
});

test('Music recovery keeps only bounded history and rejects incorrect project type',async()=>{
  const maps=installIndexedDb();
  const recovery=load('src/editor/music/recovery.ts',{'./project':model});
  const original=Date.now;
  let t=1_800_100_000_000;Date.now=()=>t;
  try{
    const p=testProject();
    for(let i=0;i<12;i++){
      await recovery.storeMusicRecovery({...p,name:`Revision ${i}`});
      t+=65_000;
    }
    const stored=maps.get('huelith-music-recovery-v1');
    assert.ok(stored.size<=7,`bounded project recovery exceeded 7 records: ${stored.size}`);
    const read=await recovery.readMusicRecovery();
    assert.equal(read[0].project.name,'Revision 11');
    assert.equal(read.at(-1).version,true);
    await assert.rejects(recovery.storeMusicRecovery({...p,format:'huelith-video'}),/invalid music/);
  }finally{Date.now=original;}
});

test('WAV export planning matches the PCM size limit and detects silence or overlong audio',()=>{
  const wav=load('src/editor/music/wav-export.ts',{
    './project':model,'./mixer':{MusicMixer:class{}},'./transport':{midiEvents:()=>[]},
    './soundfont-engine':{SoundFontEngine:class{}},'./soundfonts':{getSoundFontBank:()=>undefined},
    './audio-assets':{prepareMusicAudioAssets:async()=>{}},'./sample-player':{MusicSamplePlayer:class{}},
  });
  const p=testProject();
  const budget=wav.planMusicWav(p,16,48000);
  assert.equal(budget.supported,true);
  assert.equal(budget.audibleAudioClips,1);
  assert.ok(Math.abs(budget.seconds-8.5)<1e-7);
  assert.equal(budget.estimatedBytes,44+Math.ceil(budget.seconds*48000)*4);
  const highQuality=wav.planMusicWav(p,24,48000);
  assert.equal(highQuality.estimatedBytes,44+Math.ceil(highQuality.seconds*48000)*6);
  const silence=wav.planMusicWav({...p,tracks:[]},16,48000);
  assert.equal(silence.supported,false);
  assert.match(silence.reason,/Add audible MIDI/);
  const long={...p,audioAssets:[{...p.audioAssets[0],durationSeconds:550}],tracks:[{...p.tracks[0],audioClips:[{...p.tracks[0].audioClips[0],sourceOutSec:540}]}]};
  const over=wav.planMusicWav(long,16,48000);
  assert.equal(over.supported,false);
  assert.match(over.reason,/8-minute/);
  assert.ok(over.estimatedBytes>100e6);
});

test('audio and SF2 availability probing works without loading original sample payloads',async()=>{
  installIndexedDb();
  const assetMod=load('src/editor/music/audio-assets.ts');
  const asset=testProject().audioAssets[0];
  assert.equal(await assetMod.probeMusicAudioAsset(asset),false);
  assert.equal(await assetMod.probeMusicAudioAsset({...asset,source:'/missing/audio.wav'}),false);
  const fontMod=load('src/editor/music/soundfonts.ts',{
    './sf2':{parseSoundFont:()=>{throw Error('should not parse while probing');}}
  });
  assert.equal(await fontMod.probeSoundFontLibrary({id:'unloaded',name:'Missing.sf2',subtitle:'Missing file',
    source:'cache://soundfont',imported:true,presetCount:1,presets:[]}),false);
});

test('Round 24 WAV export dialog displays honest size preflight and disables unsupported renders',()=>{
  const ui=source('src/components/MusicWorkspace.tsx');
  assert.match(ui,/const wavBudget=useMemo\(\(\)=>showWavDialog\?planMusicWav/);
  assert.match(ui,/exportingWav\|\|!wavBudget\?\.supported/);
  assert.match(ui,/\{wavBudget\.reason\}/);
  assert.match(ui,/await ensureAudio\(true\)/);
  assert.match(ui,/if\(requireAllMedia\)return null/);
});

test('music audio decode cache shares one in-flight load and skips it on later play',async()=>{
  installIndexedDb();
  const assets=load('src/editor/music/audio-assets.ts');
  const p=testProject();
  let decodeCalls=0;
  const buffer={duration:10,sampleRate:48000,numberOfChannels:2,length:480000,
    getChannelData:()=>new Float32Array(480000)};
  const context={async decodeAudioData(){decodeCalls++;return buffer;}};
  const sample=new File([new Uint8Array(80)],'Voice.wav',{type:'audio/wav'});
  const stored=await assets.importMusicAudioFile(sample,context,{id:'record-1'});
  assert.equal(decodeCalls,1);
  assets.forgetMusicAudioBuffer('record-1');
  await Promise.all([assets.loadMusicAudioAsset(stored,context),assets.loadMusicAudioAsset(stored,context)]);
  assert.equal(decodeCalls,2,'concurrent source opens must share one decoder promise');
  await assets.prepareMusicAudioAssets({...p,audioAssets:[stored]},context);
  await assets.prepareMusicAudioAssets({...p,audioAssets:[stored]},context);
  assert.equal(decodeCalls,2,'cached audio must not be decoded on each playback');
});

test('relinking during a pending decode does not restore the old audio sample',async()=>{
  installIndexedDb();
  const assets=load('src/editor/music/audio-assets.ts');
  const sample=new File([new Uint8Array(80)],'test.wav',{type:'audio/wav'});
  const oldBuffer={duration:4,sampleRate:48000,numberOfChannels:2,length:4,getChannelData:()=>new Float32Array(4)};
  const newBuffer={duration:5,sampleRate:48000,numberOfChannels:2,length:5,getChannelData:()=>new Float32Array(5)};
  const old=await assets.importMusicAudioFile(sample,{decodeAudioData:async()=>oldBuffer},{id:'live-asset'});
  assets.forgetMusicAudioBuffer(old.id);
  let unblock;
  const waitOld=new Promise(resolve=>{unblock=resolve;});
  let signal;
  const decodeStarted=new Promise(resolve=>{signal=resolve;});
  const stale=assets.loadMusicAudioAsset(old,{decodeAudioData:async()=>{signal();return waitOld;}});
  await decodeStarted;
  const updated=await assets.relinkMusicAudioFile(old,sample,{decodeAudioData:async()=>newBuffer},0);
  assert.equal(updated.id,old.id);
  unblock(oldBuffer);
  await stale;
  assert.equal(assets.getMusicAudioBuffer(old.id),newBuffer);
});

test('Save As is consistent across the four editor command paths',()=>{
  const app=source('src/App.tsx');
  assert.match(app,/saveProject\(event\.shiftKey\)/);
  assert.match(app,/saveMusicProject\(event\.shiftKey\)/);
  assert.match(app,/saveVideoProject\(event\.shiftKey\)/);
  assert.match(app,/async function saveVideoProject\(saveAs = false\)/);
  assert.match(app,/async function saveMusicProject\(saveAs = false\)/);
  assert.match(app,/let path = saveAs \? undefined : videoPath/);
  assert.match(app,/let path = saveAs \? undefined : musicPath/);
  assert.match(app,/setMusicPath\(path\);/);
  const menuOptions=app.match(/Save project as… \(Ctrl\+Shift\+S\)/g)??[];
  assert.equal(menuOptions.length,2);
  assert.match(source('src/components/MusicWorkspace.tsx'),/Save composition as… \(Ctrl\+Shift\+S\)/);
});

test('failed older source load resolves to the newly relinked recording rather than aborting playback',async()=>{
  installIndexedDb();
  const assets=load('src/editor/music/audio-assets.ts');
  const file=new File([new Uint8Array(80)],'new.wav',{type:'audio/wav'});
  const oldBuffer={duration:5,sampleRate:48000,numberOfChannels:2,length:5,getChannelData:()=>new Float32Array(5)};
  const newBuffer={duration:5,sampleRate:48000,numberOfChannels:2,length:5,getChannelData:()=>new Float32Array(5)};
  const stored=await assets.importMusicAudioFile(file,{decodeAudioData:async()=>oldBuffer},{id:'relinked-on-error'});
  assets.forgetMusicAudioBuffer(stored.id);
  let signal;const decoding=new Promise(resolve=>{signal=resolve;});
  let rejectDecoder;const pendingDecode=new Promise((resolve,reject)=>{rejectDecoder=reject;});
  const oldRequest=assets.loadMusicAudioAsset(stored,{decodeAudioData:async()=>{signal();return pendingDecode;}});
  await decoding;
  await assets.relinkMusicAudioFile(stored,file,{decodeAudioData:async()=>newBuffer});
  rejectDecoder(new Error('Original source was moved'));
  assert.equal(await oldRequest,newBuffer);
  assert.equal(assets.getMusicAudioBuffer(stored.id),newBuffer);
});
