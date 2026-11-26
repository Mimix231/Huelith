const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
function loadTs(file, deps = {}) {
  const src = fs.readFileSync(path.join(root, file), 'utf8');
  const out = ts.transpileModule(src, {fileName:file,reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}});
  assert.equal(out.diagnostics?.length ?? 0, 0);
  const module = { exports: {} };
  new Function('module','exports','require','crypto',out.outputText)(module,module.exports,name=>{if(name in deps) return deps[name]; throw Error(`Missing ${name}`)},require('crypto').webcrypto);
  return module.exports;
}
const model = loadTs('src/editor/music/project.ts');
const edit = loadTs('src/editor/music/editing.ts');
const midi = loadTs('src/editor/music/midi.ts', {'./project': model});

test('note move/resize snaps beats and stays within pattern boundaries', () => {
  const note={id:'one',pitch:60,beat:2,length:1,velocity:.8};
  const snapshot={...note};
  assert.deepEqual(edit.editMusicNote(note,'move',snapshot,1.34,3.1,0,8,.25),{...note,beat:3.25,pitch:63});
  assert.equal(edit.editMusicNote(note,'move',snapshot,-20,-100,0,8,.25).beat,0);
  assert.equal(edit.editMusicNote(note,'move',snapshot,30,0,0,8,.25).beat,7);
  assert.equal(edit.editMusicNote(note,'resize-end',snapshot,1.24,0,0,8,.25).length,2.25);
  assert.equal(edit.editMusicNote(note,'resize-end',snapshot,-20,0,0,8,.25).length,.25);
  assert.equal(edit.editMusicNote(note,'resize-start',snapshot,-.75,0,0,8,.25).beat,1.25);
  assert.equal(note.beat,2,'editing functions must not mutate the original note');
});

test('velocity, deletion, duplication and drum steps are immutable',()=>{
  const pattern={id:'pat',name:'Pattern',start:0,length:4,notes:[]};
  const step=edit.toggleDrumStep(pattern,36,.23,.25,()=> 'drum-one');
  assert.equal(step.notes.length,1);
  assert.equal(step.notes[0].beat,.25);
  assert.equal(pattern.notes.length,0);
  assert.equal(edit.toggleDrumStep(step,36,.25,.25,()=> 'x').notes.length,0);
  const other=edit.duplicateNote(step,'drum-one',()=> 'drum-two',.25);
  assert.equal(other.notes.length,2);
  assert.notEqual(other.notes[0].id,other.notes[1].id);
  assert.equal(edit.deleteNote(other,'drum-one').notes.length,1);
  const loud=edit.editMusicNote(step.notes[0],'velocity',step.notes[0],0,0,.5,4,.25);
  assert.ok(loud.velocity<=1&&loud.velocity>.9);
});

test('MIDI type-1 export and import retain notes, pitch, program and project timing',()=>{
  const p=model.newMusicProject('A custom composition');
  p.bpm=132;p.timeSignature={numerator:3,denominator:4};
  const track=p.tracks[0];track.preset=12;track.bank=0;
  track.patterns=[{id:'test',name:'Melody',start:3,length:12,notes:[
    {id:'n1',pitch:60,beat:0,length:1,velocity:0.6},
    {id:'n2',pitch:64,beat:1.5,length:0.75,velocity:0.8},
    {id:'n3',pitch:67,beat:1.5,length:0.75,velocity:0.9},
  ]}];
  const bytes=midi.exportMidi(p);
  assert.equal(new TextDecoder().decode(bytes.subarray(0,4)),'MThd');
  const loaded=midi.importMidi(bytes,'Reimport');
  assert.equal(model.isMusicProject(loaded),true);
  assert.equal(loaded.bpm,132);
  assert.equal(loaded.timeSignature.numerator,3);
  const imported=loaded.tracks.find(t=>t.patterns.length>0&&t.preset===12);
  assert.ok(imported);
  const sorted=imported.patterns[0].notes.slice().sort((a,b)=>a.beat-b.beat||a.pitch-b.pitch);
  assert.deepEqual(sorted.map(n=>n.pitch),[60,64,67]);
  assert.deepEqual(sorted.map(n=>n.beat),[3,4.5,4.5]);
  assert.ok(Math.abs(sorted[1].velocity-.8)<.01);
});

test('MIDI import rejects malformed or unsupported files',()=>{
  assert.throws(()=>midi.importMidi(new Uint8Array(3)),/invalid size/);
  assert.throws(()=>midi.importMidi(new Uint8Array(30)),/Not a Standard MIDI/);
  const good=midi.exportMidi(model.newMusicProject());
  const bad=new Uint8Array(good);bad[12]=0x80;bad[13]=0;
  assert.throws(()=>midi.importMidi(bad),/SMPTE/);
});

test('Round 15 UI includes drag scrubbing, panel floating, note handles and step editor',()=>{
  const src=fs.readFileSync(path.join(root,'src/components/MusicWorkspace.tsx'),'utf8');
  for (const feature of ['onPointerDown={beginScrub}','onPointerMove={continueScrub}','onPointerUp={finishScrub}','hm15-transport-scrub','dock.startPointerDrag','hm15-note-resize','beginNoteGesture','hm15-drum-grid','Import MIDI','Export MIDI']) {
    assert.ok(src.includes(feature), `Missing ${feature}`);
  }
  const style=fs.readFileSync(path.join(root,'src/components/MusicWorkspace.css'),'utf8');
  assert.match(style,/\.hm15-workspace \{[\s\S]*?overflow: hidden/);
  assert.match(style,/\.hm15-floating-panel/);
});

test('all new Round 15 source files parse as TypeScript',()=>{
  for(const file of ['src/components/MusicWorkspace.tsx','src/components/music/useMusicDock.ts','src/editor/music/editing.ts','src/editor/music/midi.ts']) {
    const src=fs.readFileSync(path.join(root,file),'utf8');
    const result=ts.transpileModule(src,{fileName:file,reportDiagnostics:true,compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
    assert.equal(result.diagnostics?.length??0,0,file);
  }
});

test('MIDI channel allocation never overlaps channel ten or exports corrupt 16th instruments', () => {
  const p = model.newMusicProject('Channels');
  p.tracks = Array.from({ length: 15 }, (_, i) => {
    const track = model.newMusicTrack(`Lead ${i}`, 'soundfont', i);
    track.preset = i;
    track.patterns = [{ id:`p${i}`, name:'Pattern', start:0,length:4,notes:[{ id:`n${i}`, pitch:60+i,beat:0,length:1,velocity:.8 }] }];
    return track;
  });
  p.tracks.splice(4,0,model.newMusicTrack('Drums','drums',0));
  const out = midi.importMidi(midi.exportMidi(p));
  assert.equal(out.tracks.filter(t=>t.instrument !== 'drums').length,15);
  p.tracks.push(model.newMusicTrack('Too many','soundfont',16));
  assert.throws(()=>midi.exportMidi(p),/at most 15 pitched/);
});

test('saved floating panel layouts reject malformed or oversized positions',()=>{
  const dock=loadTs('src/components/music/useMusicDock.ts', {'react':{}});
  const safe=dock.sanitizeFloatWindows({piano:{left:-30,top:123456,width:55,height:77,z:3},mixer:{left:'evil',top:0,width:500,height:300,z:1}});
  assert.deepEqual(Object.keys(safe),['piano']);
  assert.equal(safe.piano.left,0);
  assert.equal(safe.piano.width,290);
  assert.equal(safe.piano.height,190);
});
