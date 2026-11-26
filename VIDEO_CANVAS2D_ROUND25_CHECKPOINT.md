# Huelith Round 25 — Canvas2D Timeline Throughput Checkpoint

**Baseline:** `Huelith[Dev](8).zip`, supplied 20 November 2026.  **Scope:** interactive Video Editor Canvas2D playback only. Native video export, Rust rendering, Music Studio, and audio mixing were intentionally not modified.

## Root cause and changes

The standard Canvas2D path took the decoded video frame through a source-sized CPU canvas, an output-sized clip canvas, and a composite canvas before it reached the visible surface. At 1920×1080 source and 960×540 Auto preview, this included unnecessary full-frame copies/resampling and repeated allocation of a new composite surface. Even when every effect was off, a clip with a disabled effects entry could still miss the old direct path because its fast-path predicate required the effects array to be empty.

1. `PreviewMediaSources.frameDirect(...)` gives Canvas2D the synchronized browser-decoded HTMLVideoElement (or original image/animation canvas). It **does not** allocate/copy a full-resolution source canvas for each frame. On its first direct video frame it performs a one-pixel origin-clean check, falling through to the existing source-decoder error handling on failure. Native decode fallback still uses its already-produced canvas.
2. `canDirectCompositeClip` now permits proportional scaling to the *preview* dimensions rather than requiring preview dimensions to equal original asset metadata. The live-playback direct draw uses `fittedSize`, like the reference `sourceLayer`; non-playing compatibility exports preserve the original scaled two-stage resampling. It stays disabled for crops, animated transforms, grades, chroma key, masks, smart footage, adjustment clips, transitions, and enabled effects. Disabled effects do not force an expensive compositor path.
3. `renderBrowserPreviewFrame` can draw its **root scene only** into a retained, offscreen Canvas2D buffer supplied by `VideoPreviewCanvas`. The buffer is reset and cleared before every frame. It is never the displayed canvas and never used as an independently cached clip/effect layer: no partial frame leaks from interrupted edits.
4. `canvas2dDirectScene` allows continuous single-source gameplay to stay Canvas2D-first without spending GPU/decoder time initializing WebGPU shader pipelines in the background. GPU initialization remains available when the scene becomes complex.
5. Decoder lookahead is no longer called twice by `VideoPreviewCanvas` and `renderBrowserPreviewFrame` for the same playback frame. The live preview explicitly owns a bounded, first-frame-aware lookahead policy; standalone callers retain the original default.

## Testing performed in this environment

- `npm run test:round25-canvas2d` — 50 checks pass (including 9 new Round 25 checks and existing source, cache, and flicker regression checks).
- `npm run test:round24` — the 150-test Music/Creative/typography group passes; 157 of the 158 video test cases pass. The remaining video case attempts to import **missing `esbuild`** from `scripts/audit-native-renderer.mjs` and cannot run in the offline environment. This is a dependency setup error, not a Canvas2D assertion failure.
- `node scripts/validate-source.cjs` — 1,055 TS/TSX source files pass syntax validation.
- `tsc` targeted strict check reports no diagnostics in either modified video-engine module; full dependency-backed TypeScript verification is blocked by absent `@tauri-apps/api`, `gifuct-js`, React, and other npm packages in this environment.
- `node scripts/bench-round25-canvas2d.cjs 100` synthetic Skia Canvas copy test: **0.292 ms/frame old, 0.034 ms/frame optimized (8.5× for the isolated copy chain)**. This test does NOT decode video, run WebView2, exercise effects or measure real preview FPS. Do not extrapolate it to a full-editor FPS claim.

## Windows acceptance gate

```powershell
npm ci
.\scripts\verify-round25-canvas2d-windows.ps1
```

Then run the application and use the **same gameplay footage** across these conditions:

1. One 1920×1080 60 FPS H.264 source, no effects, Auto 50% preview, 60-second playback. Look at the `N / 60 FPS · M ms · Canvas2D` diagnostic, note any frame drops/stutters.
2. Full-resolution preview (100%) and the same source, separately. Resolution changes GPU and Canvas2D costs; measure rather than assume 60 FPS.
3. 30 or more successive hard cuts referencing the same original video. Verify no seeks or decoder reopens at most boundaries and look for CPU spikes.
4. Add a title, then filters, transforms, an adjustment layer, and a transition. Verify edited frames still match exported/reference composition; heavy effects may not sustain 60 FPS in Canvas2D.
5. Repeated seek, Play/Pause, split and text-drag interaction. Ensure the retained canvas never shows stale/black frames or leaves old clips after the playhead moves away.
6. Watch Task Manager GPU Video Decode and CPU graphs; if the preview still lags, correlate the real frame processing metric, decoder seek metric, resolution and original source FPS.

**Limitations:** No Windows GPU/WebView2 video-decoder test or actual end-to-end 60 FPS measurement was available in the execution environment. This is a targeted improvement to source-copy costs, not a guarantee for all codecs, source frame rates or effect stacks. Audio processing was deliberately untouched at the user's request.
