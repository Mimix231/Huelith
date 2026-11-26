const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const compile = (file, mocks = {}) => {
  const output = ts.transpileModule(read(file), { fileName: file, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }, reportDiagnostics: true });
  assert.deepEqual(output.diagnostics ?? [], [], `Unexpected transpilation diagnostic for ${file}`);
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', 'crypto', output.outputText)(mod, mod.exports, name => {
    if (mocks[name]) return mocks[name];
    throw new Error(`Unexpected import ${name} in ${file}`);
  }, require('node:crypto').webcrypto);
  return mod.exports;
};
const project = compile('src/editor/music/project.ts');
const mixer = compile('src/editor/music/mixer.ts');
const wav = compile('src/editor/music/wav-export.ts', {
  './project': project,
  './mixer': mixer,
  './transport': { midiEvents: () => [] },
  './soundfont-engine': { SoundFontEngine: class {} },
  './soundfonts': { getSoundFontBank: () => undefined },
  './audio-assets': {prepareMusicAudioAssets:async()=>{}},
  './sample-player': {MusicSamplePlayer:class{}},
});
function makeParam(value = 0) {
  return { value, calls: [], setTargetAtTime(v, when) { this.value = v; this.calls.push(['target',v,when]); },
    cancelScheduledValues() { this.calls.push(['cancel']); }, setValueAtTime(v, when) { this.value = v; this.calls.push(['set',v,when]); },
    linearRampToValueAtTime(v, when) { this.value = v; this.calls.push(['ramp',v,when]); } };
}
function fakeContext() {
  const nodes = [];
  const make = () => { const node = { connections: [], connect(other) { this.connections.push(other); return other; }, disconnect() { this.connections = []; }, gain: makeParam(1), knee:makeParam(), threshold: makeParam(), ratio: makeParam(), attack: makeParam(), release: makeParam(), frequency: makeParam(), Q: makeParam(), pan: makeParam(), delayTime: makeParam(), normalize: false, fftSize: 512, start() {}, getByteTimeDomainData(buffer) { buffer.fill(128); } }; nodes.push(node); return node; };
  return { currentTime:0, sampleRate:48000, destination:make(), nodes,
    createGain:make, createStereoPanner:make, createBiquadFilter:make,
    createDynamicsCompressor:make, createConvolver:make, createDelay:make,
    createOscillator:make, createAnalyser:make,
    createBuffer(channels, length, sampleRate) { const data = Array.from({length:channels},()=>new Float32Array(length)); return { numberOfChannels:channels, length, sampleRate, getChannelData(c) { return data[c]; } }; },
  };
}
test('Round 16 removes unplayable placeholder SoundFonts from new and legacy projects', () => {
  const next = project.newMusicProject();
  assert.deepEqual(next.soundfonts, []);
  assert.equal(next.tracks[0].soundfont, undefined);
  const legacy = {...next, soundfonts:[{ id:'legacy', name:'Fake.sf2', subtitle:'GM', source:'bundled://fake.sf2', imported:false, presetCount:1, presets:[{bank:0,preset:0,name:'Fake'}]}], tracks: [{...next.tracks[0], soundfont:'legacy', presetName:'Fake'}]};
  const cleaned = project.ensureMusicProject(legacy);
  assert.deepEqual(cleaned.soundfonts, []);
  assert.equal(cleaned.tracks[0].soundfont, undefined);
});
test('automation interpolation handles before, between and after keyframes', () => {
  const keys=[{id:'a',beat:0,value:0.2},{id:'b',beat:4,value:1.8}];
  assert.equal(mixer.automationValue(keys, -1, 1),0.2);
  assert.ok(Math.abs(mixer.automationValue(keys, 2, 1)-1)<1e-8);
  assert.equal(mixer.automationValue(keys, 6, 1),1.8);
  assert.equal(mixer.automationValue([], 2, 0.6),0.6);
});
test('mixer uses track inputs, real auxiliary sends and stable channels on volume moves', () => {
  const p = project.newMusicProject();
  const context=fakeContext();
  const graph=new mixer.MusicMixer(context,p);
  const id=p.tracks[0].id;
  const input=graph.inputForTrack(id);
  assert.ok(input);
  const levels = p.tracks.map(t=>({...t, volume:t.id===id?0.28:t.volume,pan:t.id===id?0.6:t.pan}));
  graph.sync({...p,tracks:levels},3);
  assert.equal(graph.inputForTrack(id), input, 'volume/pan edits must retain the live audio input');
  const eventsBefore = context.nodes.reduce((sum,node) => sum + node.gain.calls.length + node.pan.calls.length,0);
  graph.sync({...p,tracks:levels},3);
  const eventsAfter = context.nodes.reduce((sum,node) => sum + node.gain.calls.length + node.pan.calls.length,0);
  assert.equal(eventsAfter, eventsBefore, 'unchanged parameters must not schedule thousands of redundant audio ramps');
  const changedEffects = levels.map(track => track.id === id ? {...track,effects:[{id:'fx-1',type:'chorus',enabled:true}]} : track);
  graph.sync({...p,tracks:changedEffects},3);
  assert.equal(graph.inputForTrack(id),input,'effect changes must retain the SF2 voice input');
  assert.equal(graph.meterLevel(id),0);
  graph.dispose();
});
test('WAV encoder outputs valid 16-bit and 24-bit stereo little-endian PCM', () => {
  const channels=[new Float32Array([0,1,-1]),new Float32Array([0.5,-0.5,0])];
  const audio={numberOfChannels:2,length:3,sampleRate:48000,getChannelData:c=>channels[c]};
  for(const bits of [16,24]){
    const bytes=wav.encodeMusicWav(audio,bits);
    const view=new DataView(bytes.buffer);
    assert.equal(Buffer.from(bytes.subarray(0,4)).toString(),'RIFF');
    assert.equal(Buffer.from(bytes.subarray(8,12)).toString(),'WAVE');
    assert.equal(view.getUint16(22,true),2);
    assert.equal(view.getUint32(24,true),48000);
    assert.equal(view.getUint16(34,true),bits);
    assert.equal(view.getUint32(40,true),3*2*(bits/8));
    assert.equal(bytes.length,44+3*2*(bits/8));
  }
  const out=wav.encodeMusicWav(audio,16);
  const view=new DataView(out.buffer);
  assert.equal(view.getInt16(44,true),0);
  assert.equal(view.getInt16(46,true),16384);
  assert.equal(view.getInt16(48,true),32767);
  assert.equal(view.getInt16(52,true),-32768);
});
test('WAV rejects malformed values and projects with no audible MIDI', async () => {
  const audio={numberOfChannels:1,length:1,sampleRate:44100,getChannelData:()=>new Float32Array([NaN])};
  assert.equal(new DataView(wav.encodeMusicWav(audio,16).buffer).getInt16(44,true),0);
  assert.throws(()=>wav.encodeMusicWav(audio,32));
  await assert.rejects(wav.renderMusicWav(project.newMusicProject(),{bits:16,sampleRate:48000}),/Add audible MIDI notes or audio clips/);
});
test('Round 16 UI wires drag-only transport commit, imported bank chooser, automation and WAV', () => {
  const source=read('src/components/MusicWorkspace.tsx');
  for(const phrase of ['startSliderScrub','finishSliderScrub','showSoundFontChooser','InstrumentBrowser','showWavDialog','renderMusicWav','Key at playhead','mixerRef.current?.sync']) assert.ok(source.includes(phrase),phrase);
  assert.ok(!source.includes('Audio exporting is planned for Round 16'));
});
