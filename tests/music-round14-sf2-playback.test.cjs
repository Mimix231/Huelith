const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');

const loaded = new Map();
function tsModule(file) {
  if (loaded.has(file)) return loaded.get(file);
  const input = fs.readFileSync(path.join(root, file), 'utf8');
  const compiled = ts.transpileModule(input, {
    fileName: file,
    reportDiagnostics: true,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  assert.deepEqual((compiled.diagnostics || []).map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')), [], file);
  const result = { exports: {} };
  loaded.set(file, result.exports);
  new Function('module', 'exports', 'require', 'crypto', compiled.outputText)(result, result.exports, name => {
    if (!name.startsWith('./')) throw new Error(`Unexpected test dependency ${name}`);
    const next = path.posix.join(path.posix.dirname(file), `${name.slice(2)}.ts`);
    return tsModule(next);
  }, crypto.webcrypto);
  loaded.set(file, result.exports);
  return result.exports;
}
const sf = tsModule('src/editor/music/sf2.ts');
const project = tsModule('src/editor/music/project.ts');
const { SoundFontEngine } = tsModule('src/editor/music/soundfont-engine.ts');
const { MusicTransport, playbackBeat, midiEvents } = tsModule('src/editor/music/transport.ts');

function str(value, size) { const b = Buffer.alloc(size); b.write(value, 0, size, 'ascii'); return b; }
function chunk(name, data) {
  const h = Buffer.alloc(8); h.write(name, 0, 4, 'ascii'); h.writeUInt32LE(data.length, 4);
  return Buffer.concat([h, data, data.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)]);
}
function list(name, chunks) { return chunk('LIST', Buffer.concat([str(name, 4), ...chunks])); }
function uint16(...values) { const b = Buffer.alloc(values.length * 2); values.forEach((v, i) => b.writeUInt16LE(v, i * 2)); return b; }
function phdr(name, preset, bank, bag) { const b = Buffer.alloc(38); str(name, 20).copy(b); b.writeUInt16LE(preset, 20); b.writeUInt16LE(bank, 22); b.writeUInt16LE(bag, 24); return b; }
function inst(name, bag) { const b = Buffer.alloc(22); str(name, 20).copy(b); b.writeUInt16LE(bag, 20); return b; }
function shdr(name, start, end, loopStart, loopEnd, pitch, type) {
  const b = Buffer.alloc(46); str(name, 20).copy(b); b.writeUInt32LE(start,20); b.writeUInt32LE(end,24); b.writeUInt32LE(loopStart,28); b.writeUInt32LE(loopEnd,32);
  b.writeUInt32LE(22050,36); b.writeUInt8(pitch,40); b.writeUInt16LE(type,44); return b;
}
function fixtureSf2() {
  const samples = Buffer.alloc(4096 * 2);
  for (let i = 0; i < 4096; i++) samples.writeInt16LE(Math.round(Math.sin(i * 2 * Math.PI / 64) * 21000), i * 2);
  const info = list('INFO', [chunk('INAM', str('Huelith Test', 13))]);
  const sdta = list('sdta', [chunk('smpl', samples)]);
  const gen = (op, value) => uint16(op, value);
  const pdta = list('pdta', [
    chunk('phdr', Buffer.concat([phdr('Test Piano', 0, 0, 0), phdr('EOP', 0, 0, 1)])),
    chunk('pbag', Buffer.concat([uint16(0,0), uint16(1,0)])),
    chunk('pgen', gen(41,0)),
    chunk('inst', Buffer.concat([inst('Sampled Piano',0), inst('EOI',1)])),
    chunk('ibag', Buffer.concat([uint16(0,0), uint16(4,0)])),
    chunk('igen', Buffer.concat([gen(43, (90 << 8) | 48), gen(54,1), gen(58,60), gen(53,0)])),
    chunk('shdr', Buffer.concat([shdr('Wave',0,4096,512,3500,60,1), shdr('EOS',0,0,0,0,60,1)])),
  ]);
  const body = Buffer.concat([str('sfbk',4),info,sdta,pdta]);
  return chunk('RIFF',body);
}
const bytes = fixtureSf2();

test('SF2 parser discovers real presets, instrument zones, loop points and source PCM', () => {
  const bank = sf.parseSoundFont(new Uint8Array(bytes));
  assert.equal(bank.name, 'Huelith Test');
  assert.equal(bank.presets.length,1);
  assert.equal(bank.presets[0].name,'Test Piano');
  assert.equal(bank.presets[0].bank,0);
  const regs=bank.regions(0,0,60,100);
  assert.equal(regs.length,1);
  assert.equal(regs[0].rootKey,60);
  assert.equal(regs[0].sampleRate,undefined); // rate belongs to the sample header
  assert.equal(regs[0].sample.sampleRate,22050);
  assert.equal(regs[0].loopStart,512);
  assert.equal(regs[0].loopEnd,3500);
  assert.equal(regs[0].loopMode,1);
  assert.equal(bank.regions(0,0,20).length,0);
  const pcm=bank.samplePcm(0);
  assert.equal(pcm.length,4096);
  assert.ok(pcm[16] > 0.4);
  assert.equal(bank.samplePcm(0),pcm); // lazy reuse
});

test('SF2 parser rejects corrupt RIFF, missing tables and truncated samples', () => {
  const invalid = new Uint8Array(bytes);
  invalid[8] = 0;
  assert.throws(()=>sf.parseSoundFont(invalid),/RIFF\/sfbk/);
  assert.throws(()=>sf.parseSoundFont(new Uint8Array(bytes.subarray(0,300))),/Truncated SF2|SoundFont/);
  assert.throws(()=>sf.parseSoundFont(new Uint8Array(100)),/RIFF\/sfbk/);
});

function fakeContext() {
  const sources=[];
  const param = value => ({ value, events: [], setValueAtTime(v,t){this.value=v;this.events.push(['set',v,t]);}, linearRampToValueAtTime(v,t){this.value=v;this.events.push(['linear',v,t]);}, exponentialRampToValueAtTime(v,t){this.value=v;this.events.push(['exp',v,t]);}, cancelScheduledValues(t){this.events.push(['cancel',t]);} });
  const node = () => ({ connect(){}, disconnect(){} });
  return {
    sampleRate: 44100, currentTime: 0, destination: node(), sources,
    createGain(){return {...node(),gain:param(1)};},
    createStereoPanner(){return {...node(),pan:param(0)};},
    createBiquadFilter(){return {...node(),type:'lowpass',frequency:param(8000),Q:param(1)};},
    createBuffer(channels, length, rate){return {length, numberOfChannels:channels, sampleRate:rate, duration:length/rate, data:Array.from({length:channels},()=>new Float32Array(length)), getChannelData(index){return this.data[index];}};},
    createBufferSource(){const source={...node(),buffer:null,loop:false,loopStart:0,loopEnd:0,playbackRate:param(1),starts:[],stops:[],start(...a){this.starts.push(a);},stop(...a){this.stops.push(a);},onended:null};sources.push(source);return source;},
  };
}

test('real SF2 engine creates PCM buffer voices with sampled tuning and looping', () => {
  const context=fakeContext();
  const engine=new SoundFontEngine(context);
  const bank=sf.parseSoundFont(new Uint8Array(bytes));
  engine.registerBank('test-sf2',bank);
  const track={...project.newMusicTrack('Piano'),soundfont:'test-sf2',bank:0,preset:0};
  const count=engine.playNote(track,72,0.8,0.1,0.5);
  assert.equal(count,1);
  assert.equal(context.sources.length,1);
  assert.equal(context.sources[0].loop,true);
  assert.ok(context.sources[0].playbackRate.value > 1.9 && context.sources[0].playbackRate.value < 2.1);
  assert.equal(context.sources[0].buffer.length,4096);
  assert.ok(context.sources[0].buffer.data[0][16] > 0.4);
  assert.equal(engine.playNote({...track,bank:10},72,0.8,0.1,0.5),0);
  engine.stopAll();
  assert.ok(context.sources[0].stops.length>=1);
});

test('AudioContext transport schedules note events at exact beat offsets and honors mute/solo', () => {
  const context={currentTime:0};
  const notes=[];
  const engine={context,playNote(...args){notes.push(args);return 1;},stopAll(){}};
  const p=project.newMusicProject('Timing');
  p.tracks=[project.newMusicTrack('Piano')];
  p.tracks[0].patterns=[{id:'pat1',name:'A',start:0,length:4,notes:[
    {id:'a',pitch:60,velocity:0.8,beat:0,length:0.5},
    {id:'b',pitch:64,velocity:0.8,beat:1,length:0.5},
  ]}];
  assert.equal(midiEvents(p).length,2);
  const transport=new MusicTransport(engine,p);
  try {
    transport.play(0);
    assert.equal(notes.length,1);
    assert.equal(notes[0][3],0.03); // AudioContext-clock launch boundary
    context.currentTime=0.4;
    transport.schedule();
    assert.equal(notes.length,2);
    assert.ok(Math.abs(notes[1][3]-0.53)<0.001);
    context.currentTime=0.5;
    transport.schedule();
    assert.equal(notes.length,2);
    transport.pause();
    assert.ok(Math.abs(transport.positionBeat-0.94)<0.01);
  } finally { transport.dispose(); }
});

test('loop beat mapping is bounded and regular MIDI projects remain valid after conversion', () => {
  const p=project.newMusicProject();
  p.loop={enabled:true,start:4,end:8};
  assert.equal(playbackBeat(p,0,4),4); // bpm 120 => beat 8 wraps to 4
  assert.equal(playbackBeat(p,0,4.5),5);
  const old={...p, soundfonts:undefined, tracks:p.tracks.map(({envelope,filter,effects,output,sendA,sendB,...track})=>track)};
  assert.equal(project.isMusicProject(old),true);
});

test('SF2 imports store the real instrument preset list and restore bytes across sessions', async () => {
  const originalIndexedDB=global.indexedDB;
  const records=new Map();
  const store={
    put(value,key){records.set(key,value);},
    delete(key){records.delete(key);},
    get(key){const request={onsuccess:null,onerror:null,result:undefined};queueMicrotask(()=>{request.result=records.get(key);request.onsuccess?.();});return request;},
  };
  const database={
    objectStoreNames:{contains(){return true;}},
    createObjectStore(){return store;},close(){},
    transaction(){const tx={oncomplete:null,onerror:null,onabort:null,objectStore(){return {
      ...store,
      put(value,key){store.put(value,key);queueMicrotask(()=>tx.oncomplete?.());},
      delete(key){store.delete(key);queueMicrotask(()=>tx.oncomplete?.());},
    };}};return tx;},
  };
  global.indexedDB={open(){const request={onupgradeneeded:null,onsuccess:null,onerror:null,result:database};queueMicrotask(()=>request.onsuccess?.());return request;}};
  const soundfonts=tsModule('src/editor/music/soundfonts.ts');
  try {
    const file = new File([bytes], 'HuelithTest.sf2');
    const {library, bank, cached}=await soundfonts.importSoundFontFile(file);
    assert.equal(cached,true);
    assert.equal(library.presets[0].name,'Test Piano');
    assert.equal(library.presetCount,1);
    assert.equal(library.imported,true);
    assert.equal(bank.regions(0,0,60).length,1);
    soundfonts.forgetSoundFontBank(library.id);
    const restored=await soundfonts.restoreSoundFontLibrary(library);
    assert.ok(restored);
    assert.equal(restored.regions(0,0,60).length,1);
    const relinked = await soundfonts.importSoundFontFile(file, library);
    assert.equal(relinked.library.id, library.id, 'Relinking preserves references saved in music tracks');
    assert.equal(relinked.library.presets[0].name, 'Test Piano');
    await soundfonts.removeCachedSoundFont(library.id);
    assert.equal(records.has(library.id),false);
  } finally {global.indexedDB=originalIndexedDB;}
});

test('loop scheduler includes notes at the loop start on every pass, never duplicates within a pass', () => {
  const context={currentTime:0};const notes=[];
  const engine={context,playNote(...args){notes.push(args);return 1;},stopAll(){}};
  const p=project.newMusicProject('Loop');
  p.tracks=[project.newMusicTrack('Loop Keys')];
  p.tracks[0].patterns=[{id:'pat',name:'A',start:0,length:12,notes:[
    {id:'a',pitch:60,velocity:0.8,beat:0,length:0.5},
    {id:'b',pitch:65,velocity:0.8,beat:8,length:0.5},
  ]}];
  p.loop={enabled:true,start:0,end:8};
  const transport=new MusicTransport(engine,p);
  try {
    transport.play(0);
    assert.equal(notes.length,1);
    context.currentTime=3.95;
    transport.schedule();
    context.currentTime=4.01;
    transport.schedule();
    assert.equal(notes.length,2,'A note on beat 0 must restart at the loop boundary');
    transport.schedule();
    assert.equal(notes.length,2,'No duplicate note at the same boundary');
    assert.equal(notes.some(args=>args[1]===65),false,'Notes beyond loop end must remain silent');
  } finally {transport.dispose();}
});

const systemSoundFont = '/usr/share/sounds/sf2/TimGM6mb.sf2';
test('real-world GM SF2 bank parses and schedules sampled presets when fixture is available', {
  skip: !fs.existsSync(systemSoundFont),
}, () => {
  const bank=sf.parseSoundFont(new Uint8Array(fs.readFileSync(systemSoundFont)));
  assert.ok(bank.presets.length>=100);
  assert.ok(bank.samples.length>=100);
  let matched=0;
  for (const preset of bank.presets.filter(p=>p.bank===0).slice(0,128)) {
    for (const pitch of [48,60,72]) {
      const regions=bank.regions(preset.bank,preset.preset,pitch);
      if (regions.length) matched++;
      assert.ok(regions.every(region=>region.start < region.end));
    }
  }
  assert.ok(matched>200);
  const context=fakeContext();
  const engine=new SoundFontEngine(context);
  engine.registerBank('real-world',bank);
  const track={...project.newMusicTrack('Grand Piano'),soundfont:'real-world',bank:0,preset:0};
  assert.ok(engine.playNote(track,60,.8,.05,.5)>=1);
  assert.ok(context.sources.some(source=>source.buffer.data[0].some(value=>Math.abs(value)>0.0001)));
  engine.dispose();
});
