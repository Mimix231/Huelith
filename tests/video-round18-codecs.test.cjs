const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const root=path.resolve(__dirname,'..');
const read=filename=>fs.readFileSync(path.join(root,filename),'utf8');
const file='src/editor/video/encoding-options.ts';
const compiled=ts.transpileModule(read(file),{fileName:file,reportDiagnostics:true,compilerOptions:{
  target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,
}});
assert.deepEqual((compiled.diagnostics??[]).filter(e=>e.category===ts.DiagnosticCategory.Error),[]);
const compiledModule={exports:{}};
new Function('module','exports',compiled.outputText)(compiledModule,compiledModule.exports);
const encoding=compiledModule.exports;

test('both H.264 and H.265 appear in the shared export codec selector',()=>{
  assert.deepEqual(encoding.MP4_VIDEO_CODECS.map(item=>item.id),['h264','hevc']);
  assert.equal(encoding.isMp4VideoCodec('h264'),true);
  assert.equal(encoding.isMp4VideoCodec('hevc'),true);
  assert.equal(encoding.isMp4VideoCodec('av1'),false);
});

test('bitrate choices include 6, 8, 12, 18 and 35 Mb/s and many more',()=>{
  for(const bitrate of [6,8,12,18,35])assert.ok(encoding.MP4_BITRATE_PRESETS_MBPS.includes(bitrate));
  assert.ok(encoding.MP4_BITRATE_PRESETS_MBPS.length>=15);
  assert.equal(encoding.toEncoderBitsPerSecond(6),6_000_000);
  assert.equal(encoding.toEncoderBitsPerSecond(18),18_000_000);
  assert.equal(encoding.toEncoderBitsPerSecond(35),35_000_000);
  assert.equal(encoding.toEncoderBitsPerSecond(0.5),500_000);
  assert.equal(encoding.toEncoderBitsPerSecond(99.75),99_750_000);
  for(const bad of [0,-1,NaN,Infinity,100.1])assert.throws(()=>encoding.toEncoderBitsPerSecond(bad));
});

test('22-minute export size estimator uses bits, bytes and correct AAC overhead',()=>{
  const full=encoding.estimateMp4Megabytes(22*60,35,true);
  assert.ok(Math.abs(full-(35.192*1320/8))<1e-6);
  assert.equal(encoding.formatEstimatedMp4Size(full),'≈ 5.81 GB');
  assert.equal(encoding.formatEstimatedMp4Size(encoding.estimateMp4Megabytes(22*60,6,false)),'≈ 990 MB');
  assert.equal(encoding.estimateMp4Megabytes(-1,12,true),0);
});

test('both export dialogs offer codec-specific bitrate controls and a custom value',()=>{
  for(const file of ['src/components/VideoEditorExportOverlay.tsx','src/components/VideoExportDialog.tsx']){
    const src=read(file);
    assert.match(src,/MP4_VIDEO_CODECS/);
    assert.match(src,/MP4_BITRATE_PRESETS_MBPS/);
    assert.match(src,/toEncoderBitsPerSecond/);
    assert.match(src,/codec[,}]/);
    assert.match(src,/Custom bitrate/);
  }
});

test('codec flows through delivery, native timeline and streaming encoder with no silent fallback',()=>{
  const delivery=read('src/editor/video/delivery.ts');
  const exportTimeline=read('src/editor/video/export-timeline.ts');
  const nativeTimeline=read('src/editor/video/native-timeline-export.ts');
  const nativeMedia=read('src/editor/video/native-media.ts');
  const rust=read('src-tauri/src/media/stream.rs');
  const windows=read('src-tauri/src/media/windows_mf.rs');
  assert.match(delivery,/codec\?:Mp4VideoCodec/);
  assert.match(exportTimeline,/codec:args\.codec\?\?'h264'/);
  assert.match(nativeTimeline,/codec:args\.codec\?\?'h264'/);
  assert.match(nativeMedia,/codec\?:Mp4VideoCodec/);
  assert.match(rust,/pub enum VideoCodec \{ \#\[default\] H264, Hevc \}/);
  assert.match(rust,/pub codec:VideoCodec/);
  assert.match(windows,/MFVideoFormat_HEVC/);
  assert.match(windows,/MFVideoFormat_H264/);
  assert.match(windows,/MF_MT_AVG_BITRATE/);
  assert.match(windows,/MF_MT_VIDEO_PROFILE/);
  assert.match(windows,/HEVC NV12 input unavailable/);
  assert.match(windows,/config\.bitrate,config\.codec/);
});

test('Round 18 modules parse as valid TypeScript',()=>{
  for(const filename of [file,'src/components/VideoEditorExportOverlay.tsx','src/components/VideoExportDialog.tsx',
    'src/editor/video/delivery.ts','src/editor/video/export-timeline.ts','src/editor/video/native-timeline-export.ts','src/editor/video/native-media.ts']){
    const result=ts.transpileModule(read(filename),{fileName:filename,reportDiagnostics:true,compilerOptions:{
      target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX,
    }});
    assert.deepEqual((result.diagnostics??[]).filter(e=>e.category===ts.DiagnosticCategory.Error).map(e=>ts.flattenDiagnosticMessageText(e.messageText,' ')),[],filename);
  }
});
