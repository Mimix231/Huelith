const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ts=require('typescript');
const root=path.resolve(__dirname,'..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
function compile(file){
  const transformed=ts.transpileModule(read(file),{fileName:file,reportDiagnostics:true,
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}});
  assert.deepEqual((transformed.diagnostics??[]).filter(item=>item.category===ts.DiagnosticCategory.Error),[]);
  const mod={exports:{}};new Function('module','exports',transformed.outputText)(mod,mod.exports);
  return mod.exports;
}
const encoder=compile('src/editor/video/encoding-options.ts');
const planner=compile('src/editor/video/export-size-planner.ts');
const verify=compile('src/editor/video/export-verification.ts');
const sample={width:1920,height:1080,fps:60,frameCount:1320,codec:'hevc'};
const metadata={width:1920,height:1080,frameRateNumerator:60,frameRateDenominator:1,
  duration100ns:220_000_000,pixelFormat:'Native Media Foundation video',codec:'hevc'};
const result={outputPath:'E:/Videos/out.mp4',framesWritten:1320,width:1920,height:1080,
  fps:60,elapsedMs:20000,backend:'Windows Media Foundation',audioIncluded:true,outputBytes:100_000_000};

test('isMp4VideoCodec is a runtime value, not an erased type-only import',()=>{
  const delivery=read('src/editor/video/delivery.ts');
  assert.match(delivery,/import\s*\{\s*isMp4VideoCodec/);
  assert.equal(encoder.isMp4VideoCodec('hevc'),true);
  assert.equal(encoder.isMp4VideoCodec('h264'),true);
  assert.equal(encoder.isMp4VideoCodec('not-a-codec'),false);
});
test('codec-specific gameplay targets respect resolution and frame rate',()=>{
  assert.equal(encoder.recommendGameplayBitrateMbps('h264',1920,1080,60,'balanced'),12);
  assert.equal(encoder.recommendGameplayBitrateMbps('hevc',1920,1080,60,'balanced'),8);
  assert.equal(encoder.recommendGameplayBitrateMbps('hevc',1920,1080,60,'small'),5);
  assert.ok(encoder.recommendGameplayBitrateMbps('h264',3840,2160,60,'high')>20);
  assert.ok(encoder.recommendGameplayBitrateMbps('hevc',1920,1080,30,'balanced')<8);
});
test('input negotiation choices retain H.264 compatibility and allow opt-in NV12',()=>{
  assert.deepEqual(encoder.MP4_ENCODER_INPUT_OPTIONS.map(item=>item.id),['auto','compatible','nv12']);
  assert.equal(encoder.isMp4EncoderInput('compatible'),true);
  assert.equal(encoder.isMp4EncoderInput('nv12'),true);
  assert.equal(encoder.isMp4EncoderInput('bogus'),false);
  const stream=read('src-tauri/src/media/stream.rs');
  const mf=read('src-tauri/src/media/windows_mf.rs');
  assert.match(stream,/pub enum EncoderInputPreference/);
  assert.match(stream,/pub encoder_input:EncoderInputPreference/);
  assert.match(mf,/encoder_input:EncoderInputPreference/);
  assert.match(mf,/config\.codec,config\.encoder_input/);
  assert.match(mf,/EncoderInputPreference::Auto/);
  assert.match(mf,/EncoderInputPreference::Compatible/);
  assert.match(mf,/VideoCodec::Hevc/);
  assert.match(mf,/MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS/);
  assert.match(mf,/MF_SINK_WRITER_DISABLE_THROTTLING/);
});
test('validated MP4 output rejects wrong actual codec, missing codec and zero-sized output',()=>{
  assert.doesNotThrow(()=>verify.verifyEncodedVideo(sample,result,metadata));
  assert.doesNotThrow(()=>verify.verifyEncodedVideo(sample,result,{...metadata,height:1088,displaySize:[1920,1080]}));
  assert.throws(()=>verify.verifyEncodedVideo(sample,result,{...metadata,height:1088}),/1920 × 1088/);
  assert.throws(()=>verify.verifyEncodedVideo(sample,result,{...metadata,height:1072,displaySize:[1920,1080]}),/dimensions/);
  assert.throws(()=>verify.verifyEncodedVideo(sample,result,{...metadata,codec:'h264'}),/codec/i);
  assert.throws(()=>verify.verifyEncodedVideo(sample,result,{...metadata,codec:undefined}),/codec/i);
  assert.throws(()=>verify.verifyEncodedVideo(sample,{...result,outputBytes:0},metadata),/file size/i);
  assert.throws(()=>verify.verifyEncodedVideo(sample,{...result,framesWritten:1319},metadata),/Incomplete/i);
  assert.throws(()=>verify.verifyEncodedVideo(sample,result,{...metadata,duration100ns:100_000_000}),/duration/i);
});
test('bitrate budget and measured exports are explicitly distinct',()=>{
  const budget=planner.mp4BitrateBudgetBytes(22*60,8_000_000,true);
  assert.equal(budget,Math.ceil(1320*8_192_000/8));
  const empty=planner.forecastMp4Size(1320,'hevc',8_000_000,1920,1080,60,true,[]);
  assert.equal(empty.calibrationCount,0);
  assert.equal(empty.calibratedBytes,undefined);
  const previous=[{requestedCodec:'hevc',requestedBitrate:8_000_000,
    requestedWidth:1920,requestedHeight:1080,requestedFps:60,plannedDurationSeconds:60,
    outputBytes:31_000_000,audioIncluded:true}];
  const estimate=planner.forecastMp4Size(1320,'hevc',8_000_000,1920,1080,60,true,previous);
  assert.equal(estimate.calibrationCount,1);
  assert.ok(estimate.calibratedBytes>0);
  assert.ok(estimate.calibratedBytes<estimate.budgetBytes);
  assert.equal(planner.formattedVideoBytes(1_210_000_000),'1.21 GB');
  assert.equal(planner.observedAverageMbps(1_000_000_000,1000),8);
  assert.equal(planner.observedAverageMbps(0,100),undefined);
});
test('historical estimates ignore unrelated settings and invalid observations',()=>{
  const noise=[{requestedCodec:'h264',requestedBitrate:8_000_000,requestedWidth:1920,requestedHeight:1080,
    requestedFps:60,plannedDurationSeconds:60,outputBytes:4_000_000,audioIncluded:true},
    {requestedCodec:'hevc',requestedBitrate:8_000_000,requestedWidth:1920,requestedHeight:1080,
      requestedFps:30,plannedDurationSeconds:60,outputBytes:5_000_000,audioIncluded:true},
    {requestedCodec:'hevc',requestedBitrate:8_000_000,requestedWidth:1920,requestedHeight:1080,
      requestedFps:60,plannedDurationSeconds:60,outputBytes:0,audioIncluded:true}];
  const estimate=planner.forecastMp4Size(1320,'hevc',8_000_000,1920,1080,60,true,noise);
  assert.equal(estimate.calibrationCount,0);
});
test('history calibration never conflates audio and silent output sizes',()=>{
  const observations=[{requestedCodec:'hevc',requestedBitrate:8_000_000,
    requestedWidth:1920,requestedHeight:1080,requestedFps:60,plannedDurationSeconds:60,
    outputBytes:40_000_000,audioIncluded:false}];
  assert.equal(planner.forecastMp4Size(600,'hevc',8_000_000,1920,1080,60,true,observations).calibrationCount,0);
  assert.equal(planner.forecastMp4Size(600,'hevc',8_000_000,1920,1080,60,false,observations).calibrationCount,1);
});
test('native report tracks actual output file bytes and reads media subtype',()=>{
  const rust=read('src-tauri/src/media/windows_mf.rs');
  assert.match(rust,/GetGUID\(&MF_MT_SUBTYPE\)/);
  assert.match(rust,/MFVideoFormat_HEVC/);
  assert.match(rust,/MFVideoFormat_H264/);
  assert.match(rust,/output_bytes:Some\(output_bytes\)/);
  assert.match(rust,/Cannot inspect finalized MP4/);
  assert.match(read('src-tauri/src/media/mod.rs'),/pub output_bytes: Option<u64>/);
  assert.match(read('src/editor/video/native-media.ts'),/outputBytes\?: number/);
});
test('all Round 19 TS sources parse with no compiler syntax diagnostics',()=>{
  for(const file of ['src/editor/video/encoding-options.ts','src/editor/video/export-size-planner.ts',
    'src/editor/video/export-verification.ts','src/editor/video/working-storage.ts',
    'src/editor/video/delivery.ts','src/editor/video/export-timeline.ts','src/editor/video/native-media.ts',
    'src/editor/video/native-timeline-export.ts','src/components/VideoEditorExportOverlay.tsx',
    'src/components/VideoExportDialog.tsx']){
    const compiled=ts.transpileModule(read(file),{fileName:file,reportDiagnostics:true,
      compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX}});
    assert.deepEqual((compiled.diagnostics??[]).filter(item=>item.category===ts.DiagnosticCategory.Error),[],file);
  }
});
