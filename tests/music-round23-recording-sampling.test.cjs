const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const root=path.resolve(__dirname,'..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
function load(file,imports={}){
  const compiled=ts.transpileModule(read(file),{fileName:file,reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}});
  assert.equal(compiled.diagnostics?.length??0,0,file);
  const mod={exports:{}};
  new Function('module','exports','require','crypto',compiled.outputText)(mod,mod.exports,name=>{
    if(Object.hasOwn(imports,name))return imports[name];
    throw Error(`Missing ${name} in ${file}`);
  },require('node:crypto').webcrypto);
  return mod.exports;
}
const music=load('src/editor/music/project.ts');
const edit=load('src/editor/music/audio-editing.ts',{'./project':music});
function audioProject(durationSeconds=12){
  const p=music.newMusicProject('Round 23');
  const asset={id:'sample-a',name:'Voice.wav',source:'cache://music-audio',durationSeconds,
    sampleRate:48000,channels:2,bytes:1200,recorded:true,waveform:[0,.4,.8,.2]};
  const track=music.newMusicTrack('Voice','audio',0);
  track.audioClips=[edit.newAudioClip(asset,0)];
  return {...p,audioAssets:[asset],tracks:[track]};
}
function fakeBuffer(seconds=12,rate=48000){
  const length=Math.round(seconds*rate);
  const data=[new Float32Array(length),new Float32Array(length)];
  for(let i=0;i<length;i++){data[0][i]=i%10===0?.4:0;data[1][i]=i%10===0?-.5:0;}
  return {duration:seconds,length,sampleRate:rate,numberOfChannels:2,getChannelData:i=>data[i]};
}

test('audio-only projects validate, save/reopen JSON, and include sample timeline duration',()=>{
  const p=audioProject(25);
  assert.equal(music.isMusicProject(p),true);
  assert.equal(music.isMusicProject(JSON.parse(JSON.stringify(p))),true);
  assert.equal(music.projectLengthBeats(p),50);
  assert.equal(p.audioAssets[0].recorded,true);
  assert.equal(p.tracks[0].instrument,'audio');
});
test('old MIDI-only projects remain valid without audio fields',()=>{
  const p=music.newMusicProject();
  delete p.audioAssets;
  for(const track of p.tracks)delete track.audioClips;
  assert.equal(music.isMusicProject(p),true);
  assert.deepEqual(music.ensureMusicProject(p).audioAssets,[]);
});
test('audio asset references are validated; duplicate IDs, trim overflow and oversized waveforms are rejected',()=>{
  const p=audioProject();
  assert.equal(music.isMusicProject({...p,audioAssets:[p.audioAssets[0],p.audioAssets[0]]}),false);
  assert.equal(music.isMusicProject({...p,audioAssets:[]}),false);
  assert.equal(music.isMusicProject({...p,audioAssets:[{...p.audioAssets[0],waveform:new Array(1025).fill(0)}]}),false);
  const clip=p.tracks[0].audioClips[0];
  assert.equal(music.isMusicProject({...p,tracks:[{...p.tracks[0],audioClips:[{...clip,sourceOutSec:14}]}]}),false);
  assert.equal(music.isMusicProject({...p,tracks:[{...p.tracks[0],audioClips:[clip,clip]}]}),false);
});
test('moving, trimming and splitting clips never duplicates or destructively alters audio media',()=>{
  const p=audioProject();const asset=p.audioAssets[0],clip=p.tracks[0].audioClips[0];
  const moved=edit.moveAudioClip(clip,2.51);
  assert.equal(moved.startBeat,2.5);
  assert.equal(clip.startBeat,0);
  const trimmed=edit.trimAudioClip(clip,asset,'in',4);
  assert.equal(trimmed.sourceInSec,4);
  assert.equal(trimmed.sourceOutSec,12);
  const out=edit.trimAudioClip(trimmed,asset,'out',9);
  assert.equal(out.sourceOutSec,9);
  const faded=edit.fadeAudioClip(out,1,2);
  assert.equal(faded.fadeInSec,1);assert.equal(faded.fadeOutSec,2);
  const [left,right]=edit.splitAudioClip(faded,120,4);
  assert.equal(left.sourceOutSec,6);
  assert.equal(right.sourceInSec,6);
  assert.equal(right.startBeat,4);
  assert.notEqual(left.id,right.id);
  assert.equal(left.assetId,right.assetId);
  assert.equal(asset.durationSeconds,12);
  assert.equal(music.isMusicProject({...p,tracks:[{...p.tracks[0],audioClips:[left,right]}]}),true);
  assert.throws(()=>edit.splitAudioClip(clip,120,0));
  assert.throws(()=>edit.splitAudioClip(clip,120,24));
});
test('fade envelopes stay continuous across a cut even within the original fade interval',()=>{
  const clip=edit.fadeAudioClip(audioProject().tracks[0].audioClips[0],4,3);
  const [first,second]=edit.splitAudioClip(clip,120,4); // source offset 2 sec, in the fade in
  const envelopes=load('src/editor/music/sample-player.ts',{'./project':music,'./audio-assets':{getMusicAudioBuffer:()=>undefined}});
  assert.ok(Math.abs(envelopes.audioClipEnvelope(first,1.9999)-.499975)<.001);
  assert.ok(Math.abs(envelopes.audioClipEnvelope(second,0)-.5)<.001);
  const [lateFirst,lateSecond]=edit.splitAudioClip(clip,120,20); // source offset 10 sec, fading out
  assert.ok(Math.abs(envelopes.audioClipEnvelope(lateFirst,9.9999)-2/3)<.001);
  assert.ok(Math.abs(envelopes.audioClipEnvelope(lateSecond,0)-2/3)<.001);
});
test('waveform peaks are bounded and preserve mono/stereo peaks',()=>{
  const src={length:6,numberOfChannels:2,getChannelData:c=>new Float32Array(c===0?[0,-.5,.2,0,0,.9]:[0,-.8,0,0,0,.1])};
  assert.deepEqual(load('src/editor/music/audio-assets.ts').waveformPeaks(src,3),[.8,.2,.9]);
  assert.equal(edit.waveformPath([0,.5,1],300,30).match(/M/g).length,3);
});
test('imported files are decoded once, asset metadata is small, and desktop relinking retains asset ID',async()=>{
  const api=load('src/editor/music/audio-assets.ts');
  const buffer=fakeBuffer(1,8000);
  const context={decodeAudioData:async bytes=>{assert.ok(bytes.byteLength>=44);return buffer;}};
  const data=new Uint8Array(1024);data[0]=82;
  const first=await api.importMusicAudioFile(new File([data],'Recording.wav'),context,{source:'C:/Huelith/Recording.wav'});
  assert.equal(first.source,'C:/Huelith/Recording.wav');
  assert.equal(first.durationSeconds,1);
  assert.equal(first.waveform.length,192);
  assert.equal(api.getMusicAudioBuffer(first.id),buffer);
  const relink=await api.importMusicAudioFile(new File([data],'Relink.wav'),context,{source:'D:/Huelith/Relink.wav',id:first.id});
  assert.equal(relink.id,first.id);
  assert.notEqual(relink.source,first.source);
  const invalid=new File([new Uint8Array(64)],'Missing.wav');
  await assert.rejects(api.importMusicAudioFile(invalid,context),/IndexedDB|storage/i);
});
test('sample scheduler plays once per clip and resumes trimmed clips at a seek/loop boundary',()=>{
  const p=audioProject(12),track=p.tracks[0];
  const clip=track.audioClips[0];clip.sourceInSec=2;clip.sourceOutSec=10;
  const started=[];
  const nodes=[];
  const audio={duration:12,sampleRate:48000};
  const context={currentTime:0,createBufferSource:()=>{
    const source={connect(){},disconnect(){},onended:null,start(...args){started.push(args);},stop(){},buffer:null};nodes.push(source);return source;
  },createGain:()=>({gain:{setValueAtTime(){},linearRampToValueAtTime(){}},connect(){},disconnect(){}})};
  const sample=load('src/editor/music/sample-player.ts',{'./project':music,'./audio-assets':{getMusicAudioBuffer:()=>audio}});
  const player=new sample.MusicSamplePlayer(context,()=>({}));
  assert.equal(player.scheduleRange(p,0,1,0,false),1);
  assert.equal(started[0][1],2);
  assert.equal(player.scheduleRange(p,1,2,.5,false),0);
  assert.equal(player.scheduleRange(p,4,5,2,true),1);
  assert.equal(started[1][1],4);
  assert.equal(player.scheduleRange({...p,tracks:[{...track,mute:true}]},0,1,0,true),0);
  player.stopAll();
  assert.equal(player.scheduleOffline(p),1);
  player.dispose();
});
test('audio-only offline WAV export accepts samples without requiring SF2 banks',async()=>{
  const wav=load('src/editor/music/wav-export.ts',{
    './project':music,
    './mixer':{MusicMixer:class {constructor(){} scheduleOfflineAutomation(){}inputForTrack(){return {}}dispose(){}}},
    './soundfont-engine':{SoundFontEngine:class{registerBank(){}dispose(){}}},
    './transport':{midiEvents:()=>[]},
    './soundfonts':{getSoundFontBank:()=>undefined},
    './audio-assets':{prepareMusicAudioAssets:async()=>{}},
    './sample-player':{MusicSamplePlayer:class{scheduleOffline(){return 1;}dispose(){}}},
  });
  const original=globalThis.OfflineAudioContext;
  class OfflineAudioContext{
    constructor(channels,frames,rate){this.channels=channels;this.frames=frames;this.sampleRate=rate;}
    async startRendering(){const data=new Float32Array([.25,-.25,0]);
      return{numberOfChannels:2,length:3,sampleRate:this.sampleRate,getChannelData:()=>data};}
  }
  globalThis.OfflineAudioContext=OfflineAudioContext;
  try{const bytes=await wav.renderMusicWav(audioProject(3),{bits:16,sampleRate:44100});
    assert.equal(new TextDecoder().decode(bytes.slice(0,4)),'RIFF');
    assert.equal(new DataView(bytes.buffer).getInt16(44,true),8192);
  }finally{globalThis.OfflineAudioContext=original;}
});
test('recording and UI actions are integrated and microphone input is not monitored',()=>{
  const ui=read('src/components/MusicWorkspace.tsx');
  const rec=read('src/editor/music/recording.ts');
  const wav=read('src/editor/music/wav-export.ts');
  assert.match(ui,/toggleMicrophoneRecording/);
  assert.match(ui,/Split at Playhead/);
  assert.match(ui,/Freeze track to WAV stem/);
  assert.match(ui,/Unfreeze MIDI Track/);
  assert.match(ui,/Audio clip gain/);
  assert.match(ui,/hm23-audio-clip/);
  assert.match(ui,/prepareMusicAudioAssets/);
  assert.match(rec,/createMediaStreamSource\(stream\)/);
  assert.match(rec,/silence\.gain\.value=0/);
  assert.match(rec,/encodeMusicWav\(buffer,16\)/);
  assert.match(wav,/samples\.scheduleOffline\(project\)/);
});

test('recording multiple takes reuses AudioWorklet registration without reusing a mic stream',async()=>{
  const existingNavigator=Object.getOwnPropertyDescriptor(globalThis,'navigator');
  const existingWorklet=Object.getOwnPropertyDescriptor(globalThis,'AudioWorkletNode');
  let moduleLoads=0,streams=0,stopped=0,buffers=0;
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{mediaDevices:{getUserMedia:async()=>{
    streams++;return {getTracks:()=>[{stop(){stopped++;}}]};
  }}}});
  class MockWorklet{
    constructor(context,name,options){
      assert.equal(name,'huelith-pcm-recorder');assert.equal(options.numberOfInputs,1);
      this.port={onmessage:null,close(){},postMessage(value){
        if(value!=='flush')return;
        queueMicrotask(()=>{
          const left=new Float32Array([.25,.5,.75]).buffer;
          const right=new Float32Array([-.25,-.5,-.75]).buffer;
          this.onmessage?.({data:{type:'chunk',left,right}});
          this.onmessage?.({data:{type:'flushed'}});
        });
      }};
    }
    connect(){}disconnect(){}
  }
  Object.defineProperty(globalThis,'AudioWorkletNode',{configurable:true,value:MockWorklet});
  const context={state:'running',sampleRate:48000,audioWorklet:{async addModule(){moduleLoads++;}},
    createMediaStreamSource:()=>({connect(){},disconnect(){}}),
    createGain:()=>({gain:{value:1},connect(){},disconnect(){}}),destination:{},
    createBuffer(channels,frames,rate){buffers++;assert.equal(channels,2);assert.equal(frames,3);assert.equal(rate,48000);
      const data=[new Float32Array(frames),new Float32Array(frames)];
      return {numberOfChannels:2,length:frames,sampleRate:rate,getChannelData:i=>data[i]};
    },
  };
  let encoded=0;
  const record=load('src/editor/music/recording.ts',{'./wav-export':{encodeMusicWav(buffer,bits){
    assert.equal(bits,16);encoded++;assert.equal(buffer.getChannelData(0)[2],.75);
    assert.equal(buffer.getChannelData(1)[0],-.25);
    return new Uint8Array([82,73,70,70]);
  }}});
  try{
    const first=await record.startMicrophoneRecording(context);
    const firstBytes=await first.stop();
    assert.equal(new TextDecoder().decode(firstBytes),'RIFF');
    const second=await record.startMicrophoneRecording(context);
    const secondBytes=await second.stop();
    assert.equal(new TextDecoder().decode(secondBytes),'RIFF');
    assert.equal(moduleLoads,1,'worklet processor must be registered once per context');
    assert.equal(streams,2,'each take needs a new input capture');
    assert.equal(stopped,2,'both streams must release microphone permission');
    assert.equal(encoded,2);assert.equal(buffers,2);
  }finally{
    if(existingNavigator)Object.defineProperty(globalThis,'navigator',existingNavigator);else delete globalThis.navigator;
    if(existingWorklet)Object.defineProperty(globalThis,'AudioWorkletNode',existingWorklet);else delete globalThis.AudioWorkletNode;
  }
});

test('sample track sends correctly timed and faded trimmed audio to its existing mixer input',()=>{
  const project=audioProject(8),clip=project.tracks[0].audioClips[0];
  Object.assign(clip,{sourceInSec:1,sourceOutSec:5,gain:.6,fadeInSec:.5,fadeOutSec:.8});
  const writes=[],plays=[],stops=[],connections=[];
  const gain={setValueAtTime:(value,time)=>writes.push(['set',value,time]),
    linearRampToValueAtTime:(value,time)=>writes.push(['ramp',value,time])};
  const audio={duration:8,sampleRate:44100};
  const context={currentTime:0,createBufferSource:()=>({buffer:null,connect:dest=>connections.push(dest),disconnect(){},
    start(...args){plays.push(args);},stop(time){stops.push(time);}}),
    createGain:()=>({gain,connect:dest=>connections.push(dest),disconnect(){}})};
  const sampler=load('src/editor/music/sample-player.ts',{'./project':music,'./audio-assets':{getMusicAudioBuffer:()=>audio}});
  const player=new sampler.MusicSamplePlayer(context,()=>({id:'mixer-input'}));
  assert.equal(player.scheduleOffline(project),1);
  assert.deepEqual(plays,[[.005,1,4]]);
  assert.equal(stops[0],4.005);
  assert.ok(writes.some(row=>row[0]==='ramp' && Math.abs(row[1]-.6)<1e-6 && Math.abs(row[2]-.505)<1e-6));
  assert.ok(writes.some(row=>row[0]==='ramp' && Math.abs(row[2]-4.005)<1e-6));
  assert.ok(connections.some(node=>node?.id==='mixer-input'));
  player.dispose();
});

test('frozen MIDI stems preserve the source track automation in the resulting audio track',()=>{
  const source=read('src/components/MusicWorkspace.tsx');
  assert.match(source,/audioTrack\.automation=selectedTrack\.automation/);
  for(const lane of ['volume','pan','sendA','sendB'])
    assert.match(source,new RegExp(`${lane}:\\(selectedTrack\\.automation\\.${lane}\\?\\?\\[\\]\\)\\.map`));
});

test('relink rejects audio shorter than edited clips without overwriting the original decoded buffer',async()=>{
  const audio=load('src/editor/music/audio-assets.ts');
  const originalBuffer=fakeBuffer(10,8000);
  const replacementBuffer=fakeBuffer(4,8000);
  const sampleFile=()=>new File([new Uint8Array(100)],'replacement.wav');
  const original=await audio.importMusicAudioFile(sampleFile(),{decodeAudioData:async()=>originalBuffer},
    {source:'D:/recordings/voice-original.wav'});
  await assert.rejects(audio.relinkMusicAudioFile(original,sampleFile(),
    {decodeAudioData:async()=>replacementBuffer},7.5),/too short.*7\.50/);
  assert.equal(audio.getMusicAudioBuffer(original.id),originalBuffer);
  assert.equal(original.source,'D:/recordings/voice-original.wav');
  assert.equal(original.durationSeconds,10);
  const valid=await audio.importMusicAudioFile(sampleFile(),{decodeAudioData:async()=>originalBuffer},
    {source:'D:/recordings/replacement.wav',id:original.id,minDurationSeconds:7.5});
  assert.equal(valid.id,original.id);
  assert.equal(valid.source,'D:/recordings/replacement.wav');
});

test('recording fallback retains a separately downloadable PCM WAV if asset persistence fails',()=>{
  const source=read('src/components/MusicWorkspace.tsx');
  assert.match(source,/let bytes:Uint8Array\|null=null/);
  assert.match(source,/if\(bytes\?\.length\)/);
  assert.match(source,/await saveBytes\(bytes,name,'audio\/wav'/);
});
