const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const root=path.resolve(__dirname,'..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
function load(file,deps={}){
  const result=ts.transpileModule(read(file),{fileName:file,reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}});
  assert.deepEqual((result.diagnostics??[]).filter(d=>d.category===ts.DiagnosticCategory.Error),[],file);
  const module={exports:{}};
  new Function('module','exports','require',result.outputText)(module,module.exports,name=>{
    if(name in deps)return deps[name];throw Error(`Unmocked import ${name} from ${file}`);
  });
  return module.exports;
}
const model=load('src/editor/music/project.ts');
const categories=load('src/editor/music/instrument-browser.ts',{'./project':model});
const library=(id,name,presets)=>({id,name,presets,imported:true,source:`cache://soundfont/${id}`,subtitle:'GM',presetCount:presets.length});
const preset=(bank,program,name,category)=>({bank,preset:program,name,...(category?{category}:{})});
const libraries=[library('a','UNDERTALE Soundfont 2.sf2',[
  preset(0,0,'100 Overworld Grand'),preset(0,48,'Ensemble Strings'),preset(0,80,'Retro Lead'),preset(128,0,'Drum Kit')
]),library('b','Piano World.sf2',[preset(0,1,'Soft Piano','Custom Category'),preset(0,2,'Electric Piano')])];
const all=categories.flattenImportedInstruments(libraries);

test('real SoundFont presets are listed, but missing/fake banks are not invented',()=>{
  const fake={...libraries[0],id:'fake',imported:false,source:'bundled://fake.sf2'};
  assert.equal(categories.flattenImportedInstruments([...libraries,fake]).length,6);
  assert.equal(all.length,6);
  assert.equal(all.every(item=>item.libraryId==='a'||item.libraryId==='b'),true);
  assert.equal(all[0].key,'a:0:0');
  assert.equal(all[0].libraryName,'UNDERTALE Soundfont 2.sf2');
});
test('General MIDI families are derived only where metadata is absent',()=>{
  assert.equal(categories.presetCategory(preset(0,0,'Grand Piano')),'Pianos');
  assert.equal(categories.presetCategory(preset(0,48,'String Ensemble')),'Ensembles');
  assert.equal(categories.presetCategory(preset(0,80,'8-Bit Lead')),'Synth Leads');
  assert.equal(categories.presetCategory(preset(128,0,'Percussion Kit')),'Drum Kits');
  assert.equal(categories.presetCategory(preset(0,1,'Custom piano','User Organization')),'User Organization');
  assert.equal(categories.presetCategory(preset(5,2,'Custom SF2')),'Other Instruments');
});
test('search matches bank, category, program, and filename without case sensitivity',()=>{
  assert.equal(categories.filterInstruments(all,{query:'undertale strings'}).length,1);
  assert.equal(categories.filterInstruments(all,{query:'lead'}).length,1);
  assert.equal(categories.filterInstruments(all,{query:'UNDERTALE 80'}).length,1);
  assert.equal(categories.filterInstruments(all,{libraryId:'b',query:'piano'}).length,2);
  assert.equal(categories.filterInstruments(all,{category:'Drum Kits'}).length,1);
  assert.equal(categories.filterInstruments(all,{query:'this does not exist'}).length,0);
});
test('favorites are stable per bank/program and reject malformed storage',()=>{
  const first=all[0].key;
  const second=all[3].key;
  const favorites=categories.parseInstrumentFavorites([first,second,first,42,null,'x'.repeat(800)]);
  assert.deepEqual([...favorites],[first,second]);
  assert.equal(categories.filterInstruments(all,{favoritesOnly:true,favorites}).length,2);
  assert.equal(categories.filterInstruments(all,{favoritesOnly:true,favorites,libraryId:'b'}).length,0);
  assert.deepEqual([...categories.parseInstrumentFavorites(null)],[]);
});
test('large SoundFont metadata filters and paginates without constructing fake rows',()=>{
  const large=library('large','Full Game SoundFont.sf2',Array.from({length:1000},(_,i)=>preset(i<128?0:1,i%128,`Preset ${i} Bells`)));
  const indexed=categories.flattenImportedInstruments([large]);
  assert.equal(indexed.length,1000);
  assert.equal(categories.filterInstruments(indexed,{query:'bells'}).length,1000);
  assert.equal(categories.filterInstruments(indexed,{query:'preset 999'}).length,1);
  const browser=read('src/components/music/InstrumentBrowser.tsx');
  assert.match(browser,/PAGE_SIZE = 72/);
  assert.match(browser,/results\.slice\(0,visible\)/);
  assert.match(browser,/setVisible\(before=>before\+PAGE_SIZE\)/);
});
test('SF2 import is always accessible even when another library tab is active',()=>{
  const ui=read('src/components/MusicWorkspace.tsx');
  assert.ok(ui.indexOf('ref={fileInputRef}') < ui.indexOf("{browserPane === 'soundfonts'"),
    'Hidden input must not unmount when selecting Instruments or Presets');
  assert.match(ui,/onImport=\{onImportButton\}/);
  assert.match(ui,/onRelink=\{onRelinkBank\}/);
});
test('Round 21 composing workspace opens only Compose + Piano Roll, not permanent Mixer',()=>{
  const ui=read('src/components/MusicWorkspace.tsx');
  assert.match(ui,/tab === 'Arrange' \? 'Compose'/);
  assert.match(ui,/hm21-mode-\$\{mode === 'Arrange'/);
  assert.match(ui,/\(mode === 'Mixer' \|\| Boolean\(dock\.floating\.mixer\)\)/);
  assert.doesNotMatch(ui,/mode === 'Arrange' \|\| mode === 'Mixer'/);
  assert.match(ui,/hm21-composer-toggle-row/);
  assert.match(ui,/showCompositionTools/);
  assert.match(ui,/Create MIDI pattern/);
  assert.match(ui,/switchMode\('Mixer'\)/);
  assert.match(ui,/sizes\.beginStack\('arrange',event\)/);
});
test('instrument browser provides actionable audition, search, favorites and presets',()=>{
  const ui=read('src/components/MusicWorkspace.tsx');
  const browser=read('src/components/music/InstrumentBrowser.tsx');
  for(const token of ['onChoose={chooseInstrumentPreset}','onAudition={auditionInstrumentPreset}','onRelink={onRelinkBank}','onImport={onImportButton}'])assert.ok(ui.includes(token),token);
  for(const token of ['Search imported instruments','Instrument category','Favorites','Audition','parseInstrumentFavorites','setVisible','onClose','onChoose(bank,preset)'])assert.ok(browser.includes(token),token);
  assert.match(browser,/aria-modal="true"/);
  assert.match(browser,/event\.key === 'Escape'/);
  assert.match(browser,/previousFocus\.current\?\.focus/);
  assert.match(browser,/event\.key === 'Tab'/);
});
test('navigation and overlay animate, but users can disable motion',()=>{
  const css=read('src/components/MusicWorkspace.css');
  const popup=read('src/components/music/InstrumentBrowser.css');
  for(const name of ['hm21-panel-top','hm21-panel-bottom','hm21-full-panel-in','hm21-context-appear','hm21-tools-expand'])assert.ok(css.includes(name),name);
  assert.match(css,/prefers-reduced-motion:reduce/);
  assert.match(popup,/prefers-reduced-motion:reduce/);
  assert.match(popup,/@keyframes hm21-dialog-in/);
});
test('inactive sample/loop placeholders cannot masquerade as playable media',()=>{
  const ui=read('src/components/MusicWorkspace.tsx');
  assert.match(ui,/Samples & Recordings/);
  assert.match(ui,/Import audio/);
  assert.match(ui,/Record Microphone/);
  assert.doesNotMatch(ui,/DEMO_LOOP_ASSETS\.filter/);
  assert.doesNotMatch(ui,/INSTRUMENT_PALETTE\.map/);
  assert.match(ui,/Browse imported SoundFonts/);
});
test('panel visibility and floating geometry remain isolated to each music project',()=>{
  const dock=load('src/components/music/useMusicDock.ts',{'react':{}});
  assert.deepEqual(dock.sanitizeHiddenMusicPanels(['browser','browser','inspector','evil']),['browser','inspector']);
  assert.deepEqual(dock.sanitizeHiddenMusicPanels({}),[]);
  assert.match(read('src/components/MusicWorkspace.tsx'),/useMusicPanelVisibility\(rawProject\.id\)/);
  assert.match(read('src/components/music/useMusicDock.ts'),/if \(stored\.id !== projectId\) return;/);
  assert.match(read('src/components/music/useMusicDock.ts'),/huelith-music-hidden-panels/);
  assert.match(read('src/components/music/useMusicDock.ts'),/const floating = stored\.id === projectId/);
});
test('Round 20 resize and float remain usable after navigation, and Music save logic is intact',()=>{
  const ui=read('src/components/MusicWorkspace.tsx');
  const panel=read('src/components/music/useMusicPanelLayout.ts');
  const app=read('src/App.tsx');
  const rust=read('src-tauri/src/projects.rs');
  for(const text of ['dock.startPointerDrag','dock.floatPanel','dock.dockPanel','sizes.beginSide','sizes.beginStack','sizes.reset'])assert.ok(ui.includes(text));
  assert.match(panel,/arrange: 30, piano: 52, mixer: 18/);
  assert.match(app,/if \(!isMusicProject\(updated\)\) throw new Error/);
  assert.match(rust,/huelith-music/);
});
test('all Round 21 files parse with TypeScript',()=>{
  for(const file of ['src/editor/music/instrument-browser.ts','src/components/music/InstrumentBrowser.tsx','src/components/MusicWorkspace.tsx','src/components/music/useMusicPanelLayout.ts']){
    const result=ts.transpileModule(read(file),{fileName:file,reportDiagnostics:true,compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
    assert.deepEqual((result.diagnostics??[]).filter(d=>d.category===ts.DiagnosticCategory.Error).map(d=>ts.flattenDiagnosticMessageText(d.messageText,' ')),[],file);
  }
});
