const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const root=path.resolve(__dirname,'..');
const read=(file)=>fs.readFileSync(path.join(root,file),'utf8');
function load(file,stubs={}){
  const js=ts.transpileModule(read(file),{fileName:file,compilerOptions:{
    target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX
  }}).outputText;
  const m={exports:{}};
  new Function('module','exports','require',js)(m,m.exports,name=>{
    if(name in stubs)return stubs[name];
    throw Error(`Unknown dependency ${name} from ${file}`);
  });
  return m.exports;
}
const emoji=load('src/editor/emoji.ts');
test('emoji graphemes include skin tone, family, rainbow flag, country flag and keycap',()=>{
  const examples=['👨‍👩‍👧‍👦','👩🏽‍🚀','🏳️‍🌈','🇳🇱','1️⃣','🎮'];
  for(const symbol of examples){
    assert.equal(emoji.hasEmoji(symbol),true,symbol);
    assert.equal(emoji.textGraphemes(symbol).length,1,symbol);
    assert.equal(emoji.takeGraphemes(`A${symbol}B`,2),`A${symbol}`);
  }
  assert.equal(emoji.hasEmoji('Minecraft captions'),false);
  assert.deepEqual(emoji.textGraphemes('A🎮B'),['A','🎮','B']);
});
test('normal CSS fonts remain exact; colour emoji fallback is opt-in',()=>{
  const fonts=load('src/editor/fonts.ts');
  assert.equal(fonts.fontCssFamily('Minecraft'),'"Minecraft", sans-serif');
  assert.match(fonts.fontEmojiCssFamily('Minecraft'),/^"Minecraft", "Segoe UI Emoji",/);
  assert.match(fonts.fontEmojiCssFamily('Minecraft'),/"Noto Color Emoji", sans-serif$/);
});
test('Tauri Vec<u8> supports JSON arrays, typed arrays, ArrayBuffers and rejects malformed input',()=>{
  const fonts=load('src/editor/fonts.ts');
  const expected=[0,45,255];
  for(const data of [expected,new Uint8Array(expected),new Uint8Array(expected).buffer]){
    assert.deepEqual(Array.from(fonts.normalizeNativeFontBytes(data)),expected);
  }
  for(const invalid of [null,undefined,{bytes:expected},'invalid',[1,256],[3,-1],[3,1.3],[]]){
    assert.equal(fonts.normalizeNativeFontBytes(invalid),null);
  }
});
test('video reveal never renders the partial components of a family emoji',()=>{
  const renderer=load('src/editor/video/text-renderer.ts',{
    '../fonts':{fontCssFamily:family=>`"${family}", sans-serif`,fontEmojiCssFamily:family=>`"${family}", "Segoe UI Emoji", sans-serif`},
    '../emoji':emoji,
  });
  const rendered=[];
  const ctx={font:'',fillStyle:'',textAlign:'',textBaseline:'',shadowColor:'',shadowBlur:0,
    measureText:t=>({width:emoji.textGraphemes(t).length*22}),
    fillText:t=>rendered.push(t),strokeText:()=>{},
  };
  const clip={title:'A👨‍👩‍👧‍👦B',scale:1,textStyle:{fontFamily:'Minecraft',fontSize:40,width:.85,reveal:1}};
  renderer.drawVideoText(ctx,clip,960,540,960,0.5);
  assert.deepEqual(rendered,['A👨‍👩‍👧‍👦']);
  assert.match(ctx.font,/Segoe UI Emoji/);
  rendered.length=0;
  renderer.drawVideoText(ctx,clip,960,540,960,1);
  assert.deepEqual(rendered,['A👨‍👩‍👧‍👦B']);
});
test('native emoji rendering uses colour shaping and a bounded raster cache',()=>{
  const native=read('src-tauri/src/media/native_timeline.rs');
  const colour=read('src-tauri/src/media/native_timeline/emoji_text.rs');
  const cargo=read('src-tauri/Cargo.toml');
  assert.match(native,/mod emoji_text;/);
  assert.ok(native.indexOf('if emoji_text::has_emoji(&clip.title)')<native.indexOf('let font=system_font(',native.indexOf('if clip.kind=="title"')));
  assert.match(native,/clip\.title\.graphemes\(true\)/);
  assert.match(colour,/Shaping::Advanced/);
  assert.match(colour,/Color::rgb/);
  assert.match(colour,/color\.as_rgba\(\)/);
  assert.match(colour,/CACHE_LIMIT/);
  assert.match(colour,/FontSystem::new\(\)/);
  assert.match(cargo,/cosmic-text = "0\.19\.0"/);
});
test('both reported compiler fixes remain present',()=>{
  const fonts=read('src/editor/fonts.ts');
  const native=read('src-tauri/src/media/native_timeline.rs');
  assert.match(fonts,/const value: unknown = await invoke<unknown>\('load_system_font'/);
  assert.match(fonts,/normalizeNativeFontBytes\(value\)/);
  assert.doesNotMatch(fonts,/value instanceof ArrayBuffer \? value : value instanceof Uint8Array/);
  assert.match(native,/lines\.push\(std::mem::take\(&mut line\)\)/);
});
