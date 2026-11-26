const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const read = p => fs.readFileSync(path.join(root,p),'utf8');
const compile = (file) => {
  const result = ts.transpileModule(read(file), {fileName:file,reportDiagnostics:true,compilerOptions:{
    module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022,
    jsx:ts.JsxEmit.ReactJSX,
  }});
  assert.deepEqual((result.diagnostics??[]).map(d=>ts.flattenDiagnosticMessageText(d.messageText,' ')),[],file);
  return result.outputText;
};
const c = compile('src/editor/music/project.ts');
const m = {exports:{}};
new Function('module','exports','crypto',c)(m,m.exports,require('node:crypto').webcrypto);
const music = m.exports;

test('Music Studio has a distinct versioned project that survives JSON roundtrips',()=>{
  const project=music.newMusicProject('Night Theme');
  assert.equal(project.format,'huelith-music');
  assert.equal(project.version,1);
  assert.equal(project.tracks.length,3);
  assert.equal(music.isMusicProject(project),true);
  assert.equal(music.isMusicProject(JSON.parse(JSON.stringify(project))),true);
  assert.equal(music.beatsPerBar(project),4);
  assert.equal(music.projectLengthBeats(project),32);
});

test('validated music data rejects corrupted structure and out-of-range values',()=>{
  const p=music.newMusicProject('Sketch');
  for (const bad of [
    {...p,format:'huelith-video'}, {...p,version:2}, {...p,bpm:0}, {...p,bpm:301},
    {...p,timeSignature:{numerator:0,denominator:4}},
    {...p,timeSignature:{numerator:4,denominator:3}},
    {...p,loop:{enabled:true,start:4,end:4}},
    {...p,tracks:[p.tracks[0],p.tracks[0]]},
    {...p,tracks:[{...p.tracks[0],preset:999}]},
    {...p,tracks:[{...p.tracks[0],color:'javascript:evil'}]},
  ]) assert.equal(music.isMusicProject(bad),false,JSON.stringify(bad).slice(0,50));
});

test('adding patterns and notes preserves beat timing independently of 60 FPS video',()=>{
  const p=music.newMusicProject();
  const id=p.tracks[0].id;
  const changed=music.addMusicPattern(p,id,7.4);
  assert.equal(p.tracks[0].patterns.length,0);
  const clip=changed.tracks[0].patterns[0];
  assert.equal(clip.start,4);
  assert.equal(clip.length,16);
  const notes=[{id:'n1',pitch:60,beat:0,length:1,velocity:.8},{id:'n2',pitch:67,beat:2,length:.5,velocity:.7}];
  const added=music.setMusicNotes(changed,id,clip.id,notes);
  assert.equal(music.isMusicProject(added),true);
  assert.equal(added.tracks[0].patterns[0].notes.length,2);
  const moved=music.moveMusicPattern(added,id,clip.id,12.25);
  assert.equal(moved.tracks[0].patterns[0].start,12.25);
  assert.equal(music.projectLengthBeats(moved),Math.max(32,12.25+clip.length));
  assert.equal(music.isMusicProject({...added,tracks:[{...added.tracks[0],patterns:[{...clip,notes:[{...notes[0],pitch:128}]}]}]}),false);
});

test('Music project is integrated with save, recents and the Home music card',()=>{
  const app=read('src/App.tsx');const files=read('src/editor/files.ts');const hub=read('src/components/CreativeHub.tsx');const metadata=read('src/editor/project-hub.ts');
  assert.match(app,/musicProject \? <MusicWorkspace/);
  assert.match(app,/saveMusicProject\(\)/);
  assert.match(app,/setMusicSaved\(false\)/);
  assert.match(app,/WindowControls extraDirty=\{!musicSaved\}/);
  assert.match(files,/if \(isMusicProject\(value\)\)/);
  assert.match(hub,/kind: 'music', title: 'Music'/);
  assert.match(metadata,/r.kind === 'music'/);
  assert.match(metadata,/isMusicProject\(value\)/);
});

test('Round 12 type errors fixed without discarding safe emoji behavior',()=>{
  const fonts=read('src/editor/fonts.ts'),render=read('src/editor/render.ts');
  assert.match(fonts,/const fontBuffer = new ArrayBuffer\(bytes.byteLength\)/);
  assert.match(fonts,/new Uint8Array\(fontBuffer\)\.set\(bytes\)/);
  assert.match(fonts,/new FontFace\(alias, fontBuffer,/);
  assert.match(render,/import \{ hasEmoji \} from '\.\/emoji';/);
  assert.match(render,/hasEmoji\(shape.text \?\? ''\)/);
});

test('all changed React/TSX modules parse without diagnostics',()=>{
  for (const f of ['src/components/MusicWorkspace.tsx','src/components/CreativeHub.tsx','src/App.tsx','src/editor/files.ts','src/editor/project-hub.ts','src/editor/music/project.ts']) compile(f);
});
