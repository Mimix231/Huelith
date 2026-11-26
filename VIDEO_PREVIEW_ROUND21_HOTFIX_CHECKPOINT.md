# Huelith Round 21 — Video Editor Playback Performance Hotfix

**Date:** 2026-11-19  
**Baseline:** `Huelith_Dev_Round21_Music_Studio_Reconstruction_2026-11-19.zip`  
**Scope:** Interactive timeline preview and preview-audio session reuse, NOT native MP4 export.

## Investigation findings (source-confirmed)

1. `PreviewMediaSources` originally keyed browser/native preview decoders by `asset+clipId`. A split produces a new clip ID, so the editor often initialized a second video decoder for the **same source file**, even if the previous decoder was idle and its frames could be reused. The new handoff reassigns *idle, ready* decoders with matching asset path/library/revision. Concurrent overlays retain separate independent clocks.
2. The decoder pool extracted active clip identity by `identity.slice(identity.lastIndexOf(':')+1)`, losing scoped `:history` IDs. At more than 12 cached decoders, active temporal history sources could be evicted during composition. The pool now tracks full clip IDs independently and respects the active set.
3. Continuous playback sought whenever video decoder drift exceeded as little as 90–200ms. In modern interframe codecs, `HTMLVideoElement.currentTime=` can cause expensive GOP re-decoding. After an exact initial/paused seek, continuous video now uses the existing transport's 350ms-or-rate-based hard-seek guard, with playback-rate correction for smaller drift.
4. `PreviewMediaSources.prepareUpcoming()` repeatedly reconstructed track/asset maps and scanned every clip each frame. `GpuOverlayRasterCache.prepareUpcoming()` repeatedly filtered/sorted text/shape layers. Both paths now use immutable-timeline indexes with binary search of upcoming start times. Indexes rebuild on authored-array edits.
5. `authoredTransitions()` constructed transition lists repeatedly at video cadence. It now memoizes by timeline object and FPS. The preview contract's track lookup and GPU graph's asset/track maps are similarly cached by immutable array identity.
6. Static still/title processing previously included clip ID/start/trim/placement in its cache key, causing unnecessary re-raster/effect processing after ordinary cuts. Only time-invariant eligible clips now share a pixel-content signature. **Video and animated/temporal effects still process their actual changing frames**; the hotfix does not substitute stale output.
7. `VideoAudioPreview` previously closed its PCM cache/native mixer session when a plain split made an otherwise sample-equivalent audio plan appear different. It now normalizes contiguous, unmodified segments **only for live audio preview**, preserving the mixer session. The merge refuses fades, keyframes, source mappings, ducking, nested gain layers, channel differences, voice effects and discontinuities.
8. Grade scopes were updated on every completed preview frame, requiring extra frame readbacks/effect evaluation. Scope events are now throttled to ~10 FPS while the actual monitor keeps its full frame cadence; paused edits still update immediately.

## Observability

The video preview metric reports actual presentation FPS, render milliseconds, WebGPU/Canvas path, number of retained source decoders and how many idle decoders have been reused at a cut.

## Validation

- `npm run test:round21-playback-hotfix` runs the new cut/cache regression suite and the existing Round 21 gate (music, typography, Creative Hub and video regressions).
- `node scripts/validate-source.cjs` validates TS/TSX syntax.
- `node scripts/benchmark-round21-preview-cache.cjs` measures synthetic transition compilation cost with 800 authored clips, not actual video FPS.
- Pure edited modules passed strict TypeScript checking with temporary ambient declarations substituting dependencies absent in this environment.
- Run `npm ci` and `./scripts/verify-round21-video-playback-hotfix-windows.ps1` in Windows to check the complete frontend build and actual WebView2 playback.

## Limitations and next steps

- This is an **investigated, source-backed optimization**, but an actual 22-minute GPU playback benchmark cannot be reproduced without the user's Windows installation and gameplay file. FPS gains cannot be promised.
- Processing different moving video frames is unavoidable without building separately encoded media/proxy caches. Heavy, time-varying CPU-only effect stacks may still fall below target FPS. A future persistent rendered-preview proxy/cache system would require explicit invalidation, disk budgets, and effect-semantics testing.
- The synthetic benchmark intentionally measures only transition compilation, not GPU decode, effects throughput, sound playback, or native MP4 export.
- Unchanged: Rust video encoder, native hardware export, project file format, Music Studio and SF2 playback.
