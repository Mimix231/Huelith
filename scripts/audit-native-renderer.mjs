#!/usr/bin/env node
/** Native video effect inventory. Native Rust is authoritative; this script does
 * not mark generic placeholders or unimplemented shader names as supported.
 * Usage: node scripts/audit-native-renderer.mjs [--check]
 */
import {readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname,resolve} from 'node:path';
import {createRequire} from 'node:module';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const read=p=>readFileSync(resolve(root,p),'utf8');
const registry=read('src-tauri/src/media/native_timeline/effect_registry.rs');
const list=registry.match(/pub const IMPLEMENTED:\s*&\[&str\]\s*=\s*&\[([\s\S]*?)\];/)?.[1];
if(!list)throw Error('Rust native-effect registry not found');
const supported=[...list.matchAll(/"([^"\n]+)"/g)].map(m=>m[1]);
if(new Set(supported).size!==supported.length)throw Error('Duplicate Rust native effect ID');
const rust=read('src-tauri/src/media/native_timeline.rs');
for(const id of supported){
  const branch=id==='video-filter'?/effect\.kind=="video-filter"/.test(rust)
    :['outline','pixelate','boxblur','posterize','solarize','sig_0','vignette'].includes(id)?new RegExp('effect\\.kind=="'+id+'"').test(rust)
    :new RegExp('"'+id+'"\\s*(?:\\||=>)').test(rust);
  if(!branch)throw Error(`Native processor branch missing for ${id}`);
}
// Source registry includes the original 101 effects, the 120 named Creativity
// expansions, plus the native Video & Temporal entries and legacy cutout.
// Read the actual exported catalogs; source-text counting included a retired
// cutout and aliases that users cannot select, and missed conditional entries.
const require=createRequire(import.meta.url);
const compiled=require('esbuild').buildSync({stdin:{contents:`
  export {VIDEO_EFFECT_CATALOG as effects} from './src/editor/video/effects/catalog';
  export {VIDEO_FILTERS as filters} from './src/editor/video/filters';
`,resolveDir:root},bundle:true,platform:'node',format:'cjs',write:false,logLevel:'error'}).outputFiles[0].text;
const module={exports:{}};new Function('module','exports',compiled)(module,module.exports);
const {effects,filters}=module.exports;
const offered=[...new Set([...effects.map(effect=>effect.kind),'video-filter'])].sort();
const missing=offered.filter(name=>!supported.includes(name));
const advertised=supported.filter(name=>offered.includes(name));
const gpuComposition=/retained_gpu::Renderer::new/.test(rust)&&/render_worker::Worker::new/.test(rust);
const report={schema:1,backend:gpuComposition?'Native wgpu composition, reference pixel effects and Media Foundation':'Native Rust CPU compositor',gpuResident:false,
  gpuComposition,sourceReadback:true,encoderReadback:true,
  visibleEffects:effects.length,visibleFilters:filters.length,
  catalogCount:offered.length,supportedCount:advertised.length,missingCount:missing.length,
  implemented:advertised,missing,
  notes:['Registry coverage is not proof of visual parity.',
    'Retained native GPU composition handles verified scene operations. Decode and encoder transfers still include CPU pixels; the complete path is not zero copy.',
    'Other known effects use the same authoring processors through the compatibility frame stream, with bounded workers and queues.',
    'Unknown timeline operations must not be silently skipped.']};
const ts='/** AUTO-GENERATED. Run npm run audit:native-renderer. */\nexport const NATIVE_EFFECT_KINDS = '+JSON.stringify(supported,null,2)+' as const;\n';
const serialized=JSON.stringify(report,null,2)+'\n';
const paths=[['src/editor/video/native-capabilities.generated.ts',ts],['docs/native-video-effect-coverage.json',serialized]];
if(process.argv.includes('--check')){
 for(const [p,expected] of paths)if(read(p)!==expected)throw Error(`Stale ${p}; run npm run audit:native-renderer`);
}else{
 for(const [p,value] of paths)writeFileSync(resolve(root,p),value);
}
console.log(`[native-audit] ${effects.length} effects and ${filters.length} filters; ${advertised.length}/${offered.length} operations have native pixel processors, ${missing.length} use the compatibility renderer.`);
