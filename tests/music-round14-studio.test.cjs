const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const compile = (file) => {
  const result = ts.transpileModule(read(file), {
    fileName: file,
    reportDiagnostics: true,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  });
  assert.deepEqual((result.diagnostics ?? []).map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')), [], file);
  return result.outputText;
};

const projectOutput = compile('src/editor/music/project.ts');
const projectModule = { exports: {} };
new Function('module', 'exports', 'crypto', projectOutput)(projectModule, projectModule.exports, require('node:crypto').webcrypto);
const music = projectModule.exports;

const catalogOutput = compile('src/editor/music/catalog.ts');
const catalogModule = { exports: {} };
new Function('module', 'exports', 'require', catalogOutput)(catalogModule, catalogModule.exports, (id) => {
  if (id === './project') return music;
  throw new Error(`Unsupported dependency: ${id}`);
});
const catalog = catalogModule.exports;

test('Round 14 backfills legacy music projects with SoundFont libraries and track shaping controls', () => {
  const legacy = {
    format: 'huelith-music',
    version: 1,
    id: 'legacy-project',
    name: 'Legacy',
    createdAt: '2026-11-17T00:00:00.000Z',
    updatedAt: '2026-11-17T00:00:00.000Z',
    bpm: 120,
    timeSignature: { numerator: 4, denominator: 4 },
    loop: { enabled: false, start: 0, end: 16 },
    tracks: [{
      id: 't1', name: 'Grand Piano', color: '#a98bff', instrument: 'soundfont', bank: 0, preset: 0,
      mute: false, solo: false, armed: false, volume: 0.8, pan: 0, patterns: [],
    }],
  };
  assert.equal(music.isMusicProject(legacy), true);
  const normalized = music.ensureMusicProject(legacy);
  assert.ok(Array.isArray(normalized.soundfonts));
  // No invented bundled banks: Round 16 removes the old sample-free catalog.
  assert.equal(normalized.soundfonts.length, 0);
  assert.equal(normalized.tracks[0].soundfont, undefined);
  assert.equal(normalized.tracks[0].effects.length >= 1, true);
  assert.equal(typeof normalized.tracks[0].envelope.attackMs, 'number');
  assert.equal(typeof normalized.tracks[0].filter.cutoffHz, 'number');
  assert.equal(normalized.tracks[0].output, 'master');
});

test('new tracks and projects carry Round 14 routing/effect defaults while remaining valid', () => {
  const project = music.newMusicProject('Round 14 Test');
  assert.equal(music.isMusicProject(project), true);
  const track = music.newMusicTrack('Lead', 'soundfont', 0);
  assert.equal(track.effects.some(effect => effect.type === 'eq'), true);
  assert.equal(track.sendA, -12);
  assert.equal(track.sendB, -18);
  assert.equal(track.output, 'master');
  assert.equal(track.soundfont, undefined);
  assert.equal(project.soundfonts.length, 0);
});

test('music browser catalog exposes SoundFonts, loops, samples and presets', () => {
  assert.ok(catalog.MUSIC_BROWSER_PANES.some(pane => pane.id === 'soundfonts'));
  assert.ok(catalog.DEMO_LOOP_ASSETS.length >= 3);
  assert.ok(catalog.DEMO_SAMPLE_ASSETS.length >= 3);
  assert.ok(catalog.INSERT_EFFECT_TYPES.includes('reverb'));
});

test('Round 14 interface source includes SoundFont browser, ADSR, filter, inserts and routing UI', () => {
  const source = read('src/components/MusicWorkspace.tsx');
  assert.match(source, /Import \.SF2/);
  assert.match(source, /Envelope \(ADSR\)/);
  assert.match(source, /Effects \(Inserts\)/);
  assert.match(source, /Routing/);
  assert.match(source, /Audition/); // Round 21 replaces descriptive synthesis art with a real audition control
  assert.match(source, /SoundFont/);
  assert.match(source, /Aux Reverb/);
});

test('changed source modules transpile without diagnostics', () => {
  for (const file of [
    'src/components/MusicWorkspace.tsx',
    'src/editor/music/project.ts',
    'src/editor/music/catalog.ts',
    'src/editor/music/sf2.ts',
    'src/editor/music/soundfont-engine.ts',
    'src/editor/music/soundfonts.ts',
    'src/editor/music/transport.ts',
  ]) compile(file);
});
