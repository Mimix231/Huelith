const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const ts=require('typescript');
const root=path.resolve(__dirname,'..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
function load(file,mocks={},environment={}){
  const js=ts.transpileModule(read(file),{fileName:file,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const module={exports:{}};
  const context={module,exports:module.exports,require:key=>{
    if(key in mocks)return mocks[key];
    throw Error(`Unmocked import ${key} from ${file}`);
  },...environment};
  vm.runInNewContext(js,context,{filename:file});
  return module.exports;
}
function fontHarness(){
  const requests=[];const emitted=[];const faces=[];
  const atlas={Minecraft:new Uint8Array([0,1,2,3]).buffer,Arial:new Uint8Array([1,2,3]).buffer};
  const listeners=new Map();
  const window={__TAURI_INTERNALS__:{},dispatchEvent:event=>{emitted.push(event.type);for(const fn of listeners.get(event.type)||[])fn(event);},
    addEventListener:(event,fn)=>listeners.set(event,[...(listeners.get(event)||[]),fn])};
  const document={fonts:{add:face=>faces.push(face)}};
  class FontFace{constructor(family,bytes,options){this.family=family;this.bytes=bytes;this.options=options;}
    load(){return Promise.resolve(this);}}
  const invoke=async(command,args)=>{requests.push({command,args});
    if(command==='list_system_fonts'||command==='refresh_system_fonts')return Object.keys(atlas);
    if(command==='load_system_font'&&atlas[args.family])return atlas[args.family];
    throw Error(`Font '${args?.family}' is missing`);
  };
  const api=load('src/editor/fonts.ts',{'@tauri-apps/api/core':{invoke}},{window,document,FontFace,ArrayBuffer,Uint8Array,TextEncoder,Event,Promise,Map,Set,console});
  return {api,requests,faces,emitted,atlas};
}
test('installed Minecraft font loads its real binary face and is used in CSS/canvas',async()=>{
  const {api,requests,faces,emitted}=fontHarness();
  assert.equal(api.fontCssFamily('Minecraft'),'"Minecraft", sans-serif');
  assert.equal(await api.ensureSystemFont('Minecraft',700,false),true);
  assert.equal(faces.length,1);
  assert.match(faces[0].family,/^HuelithFont_/);
  assert.equal(faces[0].options.weight,'700');
  assert.match(api.fontCssFamily('Minecraft'),/^"HuelithFont_[a-f0-9]+", "Minecraft", sans-serif$/);
  assert.ok(emitted.includes('huelith-fonts-updated'));
  await api.ensureSystemFont('Minecraft',700,false);
  assert.equal(requests.filter(x=>x.command==='load_system_font').length,1,'one binary transfer per face');
});
test('font style (400/bold and italic) resolves separate installed face requests',async()=>{
  const {api,requests}=fontHarness();
  assert.equal(await api.ensureFontStyle('Minecraft',400,false),true);
  assert.equal(await api.ensureFontStyle('Minecraft','700',true),true);
  const loads=requests.filter(x=>x.command==='load_system_font');
  assert.equal(loads.length,2);
  assert.deepEqual(loads.map(x=>[x.args.weight,x.args.italic]),[[400,false],[700,true]]);
});
test('missing installed fonts are visible as errors; generic fonts cannot masquerade as them',async()=>{
  const {api,requests}=fontHarness();
  assert.equal(await api.ensureSystemFont('Missing Pixel Font',700,false),false);
  assert.match(api.fontLoadError('Missing Pixel Font',700,false),/missing/);
  assert.equal(api.fontCssFamily('Missing Pixel Font'),'"Missing Pixel Font", sans-serif');
  assert.equal(await api.ensureSystemFont('Missing Pixel Font',700,false),false);
  assert.equal(requests.filter(x=>x.command==='load_system_font').length,1,'do not retry failed face on each frame');
  await api.systemFonts(true);
  assert.equal(api.fontLoadError('Missing Pixel Font',700,false),undefined);
  assert.equal(requests.at(-1).command,'refresh_system_fonts');
});
test('font names are safely quoted and duplicate family names are deduplicated case-insensitively',()=>{
  const {api}=fontHarness();
  assert.deepEqual([...api.normalizeFontFamilies([' Minecraft ','minecraft','Arial','',' ARIAL '])],['Arial','Minecraft']);
  assert.equal(api.fontCssFamily('Some "Font"'),'"Some Font", sans-serif');
  assert.equal(api.fontCssFamily('Impact, Arial Black, sans-serif'),'"Impact", "Arial Black", "sans-serif", sans-serif');
});
test('video title fonts are collected from top-level and nested compound timelines exactly once',async()=>{
  const requests=[];
  const fonts=load('src/editor/video/text-fonts.ts',{'../fonts':{
    ensureFontStyle:async(...args)=>{requests.push(args);return true;},fontLoadError:()=>undefined
  }});
  const timeline={clips:[
    {title:'Hello',textStyle:{fontFamily:'Minecraft',fontWeight:700}},
    {title:'World',textStyle:{fontFamily:'Minecraft',fontWeight:700}},
    {id:'compound',compound:{clips:[{title:'Subtitles',textStyle:{fontFamily:'Georgia',italic:true,fontWeight:400}}]}}
  ]};
  const faces=fonts.collectVideoFontFaces(timeline);
  assert.equal(faces.length,2);
  await fonts.preloadVideoFonts(timeline,true);
  assert.deepEqual(requests.map(x=>x[0]),['Minecraft','Georgia']);
});
test('browser-frame export awaits exact fonts before invoking the Rust encoder',()=>{
  const source=read('src/editor/video/hybrid-timeline-export.ts');
  assert.ok(source.indexOf('await preloadVideoFonts(timeline,true)')<source.indexOf('const sources=new PreviewMediaSources()'));
  assert.match(source,/await preloadVideoFonts\(timeline,true\)/);
});
test('native Rust title font selection never silently uses the generic SansSerif face',()=>{
  const native=read('src-tauri/src/media/native_timeline.rs');
  const catalog=read('src-tauri/src/font_catalog.rs');
  assert.doesNotMatch(native,/fontdb::Family::SansSerif/);
  assert.match(native,/crate::font_catalog::font_bytes\(family,weight,italic\)/);
  assert.match(catalog,/eq_ignore_ascii_case\(name\)/);
  assert.match(catalog,/Font '\{family\}' is not installed/);
  assert.match(read('src-tauri/src/lib.rs'),/load_system_font,/);
});
test('loaded faces invalidate GPU title cache and Canvas2D preview once',()=>{
  assert.match(read('src/components/VideoPreviewCanvas.tsx'),/huelith-fonts-updated/);
  assert.match(read('src/components/Canvas.tsx'),/huelith-fonts-updated/);
  assert.match(read('src/editor/video/text-renderer.ts'),/fontCssFamily\(/);
  assert.match(read('src/editor/render.ts'),/fontCssFamily\(/);
});
test('changed typography modules parse without TypeScript syntax errors',()=>{
  for(const file of [
    'src/editor/fonts.ts','src/editor/video/text-fonts.ts','src/editor/video/hybrid-timeline-export.ts',
    'src/editor/video/text-renderer.ts','src/editor/typography.ts','src/editor/render.ts',
    'src/components/FontPicker.tsx','src/components/FocusTextEditor.tsx',
    'src/components/VideoFocusTextEditor.tsx','src/components/VideoClipControls.tsx',
    'src/components/VideoPreviewCanvas.tsx','src/components/VideoWorkspace.tsx',
    'src/editor/video/gpu/overlay-raster.ts',
  ]){
    const result=ts.transpileModule(read(file),{fileName:file,reportDiagnostics:true,compilerOptions:{
      target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX
    }});
    assert.equal(result.diagnostics?.filter(x=>x.category===ts.DiagnosticCategory.Error).length??0,0,file);
  }
});
