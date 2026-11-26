const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const root=path.resolve(__dirname,'..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
function load(file,deps={}){
  const js=ts.transpileModule(read(file),{fileName:file,reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}});
  assert.deepEqual(js.diagnostics??[],[],file);
  const output={exports:{}};
  new Function('module','exports','require','crypto',js.outputText)(output,output.exports,name=>{
    if(name in deps)return deps[name];throw Error(`Unknown import: ${name} in ${file}`);
  },require('node:crypto').webcrypto);
  return output.exports;
}
const model=load('src/editor/music/project.ts');
const compose=load('src/editor/music/composition.ts',{'./project':model});
const layout=load('src/components/music/useMusicPanelLayout.ts',{'react':{}});
const pattern=(notes=[])=>({id:'pattern',name:'Verse',start:0,length:16,notes});
const n=(id,beat,pitch=60,length=1,velocity=.8)=>({id,beat,pitch,length,velocity});
const ids=()=>{let counter=0;return ()=>`new${++counter}`;};
function validateNotes(p){
  const song=model.newMusicProject('Round 20');
  const loaded={...song,tracks:[{...song.tracks[0],patterns:[p]}]};
  assert.equal(model.isMusicProject(loaded),true,JSON.stringify(p).slice(0,450));
  assert.equal(model.isMusicProject(JSON.parse(JSON.stringify(loaded))),true);
}

test('saving a music project now passes Rust atomic writer format whitelist',()=>{
  const rust=read('src-tauri/src/projects.rs');
  assert.match(rust,/Some\("huelith"\|"spectrum"\|"huelith-video"\|"huelith-music"\)/);
  assert.match(rust,/fn music_project_saves_atomically_and_reopens_without_format_rejection/);
  assert.match(rust,/write_atomic\(&path,edited\)\.unwrap\(\)/);
  assert.match(read('src/App.tsx'),/if \(!isMusicProject\(updated\)\) throw new Error/);
  const song=model.newMusicProject('Saved song');
  assert.equal(model.isMusicProject(JSON.parse(JSON.stringify(song))),true);
});

test('Home screen card is simply Music, not Fourth Workspace',()=>{
  const hub=read('src/components/CreativeHub.tsx');
  assert.match(hub,/kind: 'music', title: 'Music'/);
  assert.match(hub,/tag: 'MUSIC'/);
  assert.doesNotMatch(hub,/FOURTH WORKSPACE/);
});

test('scale snapping supports major/minor and pentatonic modes, including octave boundaries',()=>{
  assert.equal(compose.snapPitchToScale(61,0,'major'),60);
  assert.equal(compose.snapPitchToScale(61,0,'natural-minor'),60);
  assert.equal(compose.snapPitchToScale(63,0,'natural-minor'),63);
  assert.equal(compose.snapPitchToScale(65,0,'major-pentatonic'),64);
  assert.equal(compose.snapPitchToScale(127,0,'chromatic'),127);
  assert.equal(compose.snapPitchToScale(-40,0,'major'),0);
  assert.throws(()=>compose.snapPitchToScale(60,0,'not-a-scale'));
});

test('quantization supports fractional strength and note-length processing',()=>{
  const p=pattern([n('a',.13,61,.63),n('b',8.84,74,.5)]);
  const full=compose.quantizeSelectedNotes(p,['a'],.25,1);
  assert.equal(full.notes[0].beat,.25);
  assert.equal(full.notes[0].length,.63,'length remains unchanged until length quantization is requested');
  const half=compose.quantizeSelectedNotes(p,['a'],.25,.5);
  assert.ok(Math.abs(half.notes[0].beat-.1875)<.001);
  const lengths=compose.quantizeSelectedNotes(p,['a'],.25,1,true);
  assert.equal(lengths.notes[0].length,.75);
  assert.equal(p.notes[0].beat,.13,'original pattern must remain untouched');
  validateNotes(full);validateNotes(half);validateNotes(lengths);
});

test('transposition handles 12 semitones, clamping and partial selections',()=>{
  const p=pattern([n('a',0,119),n('b',2,62)]);
  const up=compose.transposeSelectedNotes(p,['a'],12);
  assert.deepEqual(up.notes.map(note=>note.pitch),[127,62]);
  const down=compose.transposeSelectedNotes(up,['b'],-12);
  assert.deepEqual(down.notes.map(note=>note.pitch),[127,50]);
  const musical=compose.scaleSelectedNotes(p,['b'],0,'major');
  assert.equal(musical.notes[1].pitch,62);
  validateNotes(down);
});

test('multi-note copy/paste preserves relative chords, timing and velocities',()=>{
  const p=pattern([n('a',4,60,.5,.75),n('b',4,64,1,.4),n('c',12,72,.5)]);
  const clip=compose.copySelectedNotes(p,['a','b']);
  assert.deepEqual(clip.notes.map(note=>note.beat),[0,0]);
  assert.equal(clip.span,1);
  const pasted=compose.pasteSelectedNotes(p,clip,10,ids());
  assert.equal(pasted.ids.length,2);
  assert.deepEqual(pasted.pattern.notes.slice(3).map(note=>note.beat),[10,10]);
  assert.deepEqual(pasted.pattern.notes.slice(3).map(note=>note.velocity),[.75,.4]);
  assert.equal(new Set(pasted.pattern.notes.map(note=>note.id)).size,5);
  assert.equal(p.notes.length,3);
  validateNotes(pasted.pattern);
});

test('pasting chords beyond pattern boundary safely fits the final beat',()=>{
  const p=pattern([n('a',15,60,.5)]);
  const clip={notes:[n('x',0,64,1),n('y',.5,67,.5)],span:1};
  const pasted=compose.pasteSelectedNotes(p,clip,15.9,ids());
  assert.equal(pasted.pattern.notes.slice(1).every(note=>note.beat>=0&&note.beat+note.length<=16.001),true);
  validateNotes(pasted.pattern);
});

test('duplicate/delete multi-selections preserve unrelated notes',()=>{
  const p=pattern([n('a',0,60,.5),n('b',0,64,1),n('c',12,72,.5)]);
  const duplicate=compose.duplicateSelectedNotes(p,['a','b'],.25,ids());
  assert.deepEqual(duplicate.pattern.notes.slice(3).map(note=>note.beat),[1,1]);
  const deleted=compose.deleteSelectedNotes(duplicate.pattern,['a','b']);
  assert.deepEqual(deleted.notes.map(note=>note.id),['c',...duplicate.ids]);
  validateNotes(deleted);
});

test('chord builder supports major/minor/seventh, respects velocity and end-of-pattern',()=>{
  const p=pattern();
  const major=compose.insertChordNotes(p,60,'major',3,1,.9,ids());
  assert.deepEqual(major.pattern.notes.map(note=>note.pitch),[60,64,67]);
  assert.deepEqual(major.pattern.notes.map(note=>note.beat),[3,3,3]);
  const minor=compose.insertChordNotes(p,60,'minor',14,4,.6,ids());
  assert.deepEqual(minor.pattern.notes.map(note=>note.pitch),[60,63,67]);
  assert.equal(minor.pattern.notes[0].length,2);
  const seventh=compose.insertChordNotes(p,60,'major7',15.75,1,.7,ids());
  assert.deepEqual(seventh.pattern.notes.map(note=>note.pitch),[60,64,67,71]);
  validateNotes(major.pattern);validateNotes(minor.pattern);validateNotes(seventh.pattern);
});

test('arpeggiator generates timed, bounded notes and multiple directions',()=>{
  const chord=pattern([n('a',4,60),n('b',4,64),n('c',4,67)]);
  const up=compose.arpeggiateSelectedNotes(chord,['a','b','c'],.25,.8,2,'up',ids());
  assert.deepEqual(up.pattern.notes.slice(3).map(note=>note.pitch),[60,64,67,60,64,67]);
  assert.deepEqual(up.pattern.notes.slice(3).map(note=>note.beat),[4,4.25,4.5,4.75,5,5.25]);
  const down=compose.arpeggiateSelectedNotes(chord,['a','b','c'],.5,.5,1,'down',ids());
  assert.deepEqual(down.pattern.notes.slice(3).map(note=>note.pitch),[67,64,60]);
  const bounce=compose.arpeggiateSelectedNotes(chord,['a','b','c'],.25,.8,1,'up-down',ids());
  assert.deepEqual(bounce.pattern.notes.slice(3).map(note=>note.pitch),[60,64,67,64]);
  assert.equal(up.pattern.notes[3].length,.2);
  validateNotes(up.pattern);validateNotes(down.pattern);validateNotes(bounce.pattern);
});

test('group movement preserves pitch intervals and timing relative to the origin',()=>{
  const p=pattern([n('a',3,60),n('b',4,67),n('c',10,45)]);
  const origins=new Map(p.notes.map(note=>[note.id,{...note}]));
  const moved=compose.moveSelectedNotes(p,['a','b'],origins,1.25,-3,.25);
  assert.deepEqual(moved.notes.map(note=>note.beat),[4.25,5.25,10]);
  assert.deepEqual(moved.notes.map(note=>note.pitch),[57,64,45]);
  const clamped=compose.moveSelectedNotes(p,['a','b'],origins,-50,-200,.25);
  assert.deepEqual(clamped.notes.slice(0,2).map(note=>note.beat),[0,1]);
  assert.equal(clamped.notes[0].pitch,0);
  validateNotes(moved);validateNotes(clamped);
});

test('velocity multipliers never exceed MIDI normalized 0..1 range',()=>{
  const p=pattern([n('a',2,60,.5,.9),n('b',4,67,.5,.1)]);
  const raised=compose.velocitySelectedNotes(p,['a'],1.4);
  assert.equal(raised.notes[0].velocity,1);
  assert.equal(raised.notes[1].velocity,.1);
  const reduced=compose.velocitySelectedNotes(p,['a','b'],.8);
  assert.ok(reduced.notes.every(note=>note.velocity>=0&&note.velocity<=1));
  validateNotes(raised);validateNotes(reduced);
});

test('panel layout rejects corrupted sizes and normalizes vertical shares',()=>{
  const preset=layout.sanitizeMusicPanelLayout(null);
  assert.equal(preset.browser,240);
  assert.equal(preset.inspector,275);
  assert.ok(Math.abs(preset.arrange+preset.piano+preset.mixer-100)<.001);
  const sanitized=layout.sanitizeMusicPanelLayout({browser:-999,inspector:10_000,arrange:70,piano:1,mixer:50});
  assert.equal(sanitized.browser,175);
  assert.equal(sanitized.inspector,540);
  assert.ok(sanitized.arrange>=18);
  assert.ok(sanitized.piano>=18);
  assert.ok(sanitized.mixer>=18);
  assert.ok(Math.abs(sanitized.arrange+sanitized.piano+sanitized.mixer-100)<.001);
});

test('Round 20 compositor UI contains functional tools, resizing, dock support and no outer scrolling',()=>{
  const ui=read('src/components/MusicWorkspace.tsx');const css=read('src/components/MusicWorkspace.css');
  for(const source of ['hm20-composer-toolbar','quantizeSelectedNotes','scaleSelectedNotes','insertChordNotes',
    'arpeggiateSelectedNotes','copySelectedNotes','pasteSelectedNotes','moveSelectedNotes',
    'hm20-left-splitter','hm20-right-splitter','hm20-stack-splitter','sizes.beginSide','sizes.beginStack','sizes.reset']){
    assert.ok(ui.includes(source),`Missing actual Round 20 editor integration ${source}`);
  }
  assert.match(css,/\.hm15-workspace\s*\{[\s\S]*?overflow: hidden/);
  assert.match(css,/\.hm20-composer-toolbar/);
  assert.match(css,/\.hm20-side-splitter/);
  assert.match(css,/grid-template-columns:minmax\(175px,var\(--hm20-browser-width/);
  assert.match(ui,/dock\.startPointerDrag/,'existing floating panel system must remain intact');
});

test('all new modules transpile with TypeScript and no diagnostics',()=>{
  for(const f of ['src/editor/music/composition.ts','src/components/music/useMusicPanelLayout.ts',
    'src/components/MusicWorkspace.tsx','src/components/CreativeHub.tsx','src/App.tsx']){
    const result=ts.transpileModule(read(f),{fileName:f,reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}});
    assert.deepEqual((result.diagnostics??[]).map(d=>ts.flattenDiagnosticMessageText(d.messageText,' ')),[],f);
  }
});

test('Round 21 keeps the Round 20 splitter for Compose but moves Mixer into a full workspace',()=>{
  const ui=read('src/components/MusicWorkspace.tsx');
  const hook=read('src/components/music/useMusicPanelLayout.ts');
  const css=read('src/components/MusicWorkspace.css');
  assert.match(ui,/Resize arrangement and piano roll/);
  assert.match(ui,/sizes\.beginStack\('arrange',event\)/);
  assert.match(ui,/mode === 'Mixer' \|\| Boolean\(dock\.floating\.mixer\)/);
  assert.doesNotMatch(ui,/Resize arrangement and mixer/);
  assert.match(hook,/const first=d\.which==='piano'\?'piano':'arrange'/);
  assert.match(hook,/\},\[setLayout\]\)/);
  assert.match(css,/hm20-resizing-vertical/);
});

test('Music shortcuts are isolated from the global image clipboard handlers',()=>{
  const app=read('src/App.tsx');
  const start=app.indexOf('const receivePaste = (event: ClipboardEvent): void => {');
  const end=app.indexOf('function handleKey(event: KeyboardEvent): void {',start);
  const handlers=app.slice(start,end);
  assert.equal((handlers.match(/if \(homeOpen \|\| visibleVideo \|\| musicProject \|\| cutoutLayer\) return;/g)||[]).length,4);
  assert.match(handlers,/\[homeOpen, visibleVideo, musicProject, cutoutLayer\]/);
  assert.match(read('src/components/MusicWorkspace.tsx'),/if \(mod && key === 'z'\)/);
});
