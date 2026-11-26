# Huelith Video Editor — Round 21 Flicker / Startup Hotfix

**Date:** 2026-11-19
**Baseline:** `Huelith_Dev_Round21_Video_Playback_Hotfix_2026-11-19.zip`
**Scope:** Interactive Video Editor monitor only. No changes to the Rust export encoder, final render algorithms, or Music Studio.

## Investigation: source-confirmed triggers

1. **Two presentation canvases switched during normal editing.** `VideoPreviewCanvas.tsx` used a Canvas2D element for complex reference effects and a second WebGPU canvas for supported GPU graphs. The compositor decides eligibility frame by frame (`gpuFrameGraph` can return `null` during transitions or unsupported effects). `style.visibility` switched to the other canvas each frame. A cleared or not-yet-presented GPU swapchain can momentarily show black. **Fix:** after the first successful GPU handoff, reference-composited Canvas2D frames upload to the *same* WebGPU surface using `GPUCanvasContext` with `COPY_DST`; no repeated HTML canvas visibility toggles. CPU-only scenes stay on their direct Canvas2D path to avoid unnecessary GPU uploads. WebGPU takeover waits for first submitted GPU work. If GPU copy fails, draw a full CPU frame *before* switching back.
2. **Automatic preview-size changes cleared live canvas content.** Auto switched from 100% paused to 50% playing or interacting. React passed those dimensions into both `<canvas width/height>` attributes; changing a canvas backing size clears its pixels *before* replacement frames arrive. **Fix:** Auto now maintains a stable 50% live preview, and JSX holds the initial backing dimensions. Canvas backing dimensions change only when the completed frame is painted. Explicit Full remains available for pixel inspection.
3. **Duplicate first-frame submission.** The mount effect originally enqueued a preview frame and the timeline/size effect invalidated it. A second duplicate remained when the timeline and paused-clock effects ran during the same React commit. **Fix:** the mount setup does not enqueue, and the two effects now share one render per commit via a render-epoch guard. A completed paused frame is reused only when its revision/frame/dimensions match playback start.
4. **Large audio refill burst at playback start.** `VideoAudioPreview.tsx` prepared an initial 1-second window then immediately filled the scheduler's 2.25-second lookahead with successive window reads, competing with the first video frames. The Web Audio context requested `'playback'` latency. **Fix:** schedule the initial audio window, then perform at most one refill per timer tick, using a 1.5-second lookahead; request `'interactive'` latency. Normal audio buffering and underrun recovery remain intact.
5. **Transient frame failures could stick indefinitely at frame zero.** `PreviewRenderQueue` refused every repeated request with the same `latest.key`, even after the request failed. **Fix:** allow same-key retry after a 150ms cooldown, while still coalescing valid active frames and preventing decoder spin loops.
6. **Playback could wait behind a stale edit.** The preview scheduler only aborted running requests when the *new* mode was editing. Pressing Play while a paused seek/edit was still decoding therefore made the new playback frame wait; similarly, a split during playback could leave a prior-revision frame occupying the worker. **Fix:** a new playback generation or timeline revision interrupts stale work, while same-generation playback frames retain normal coalescing. A failed frame can still retry with the existing cooldown.
7. **WebGPU initialization competed with first decode.** The adapter and shader pipelines were created as soon as the component mounted, before the first monitor frame could paint. **Fix:** begin optional GPU initialization after the first completed Canvas2D frame is visible. A decoder failure is not disguised as an unavailable GPU; reference mode remains usable.
8. **Upcoming cuts could open excessive parallel decoders.** Prewarm previously scanned every clip inside a future time window. For lots of short splits, that could open many video elements and compete with the first playback frame. **Fix:** keep a two-candidate lookahead budget, share decoder resources across non-overlapping cuts of the same asset, and defer lookahead until a recent preview frame is already displayed.
9. **GPU device loss could blank the visible surface.** Closing/unconfiguring the WebGPU swapchain before revealing the existing Canvas2D frame created a black interval. **Fix:** reveal retained Canvas2D first, then dispose GPU resources and request a new reference frame. A GPU first-frame submission now releases the audio-start barrier only once the initial GPU queue has completed.
10. **Font preload repeated on each text drag.** `VideoWorkspace.tsx` preloaded all requested installed fonts on every timeline object change, even if text only moved. **Fix:** preload when the unique face-family/weight/style signature changes.

## Diagnostics

The preview metric now reports independently measured first-video-frame startup, audio-clock startup, last source-decoder open, last hard-seek latency, and preview render time. `node scripts/bench-preview-startup-queue.cjs` provides a clearly labeled synthetic canceled-edit/start benchmark; it is **not** a GPU or real video FPS measurement. These values are instrumentation, **not** claims of improved real Windows FPS.

## Automated verification

- Release suite: **303/303** tests passed (23 flicker/startup, 15 previous playback, 107 music/Creative Hub, 158 video regression).
- Source syntax validation: **1,044** TS/TSX files passed.

- `npm run test:round21-flicker-startup-hotfix`: new GPU/Canvas presentation, cached first-frame, scheduler retry and audio scheduling checks, followed by all existing Round 21 regression suites.
- `node scripts/validate-source.cjs`: TS/TSX syntax validation.
- Strict TypeScript checks completed for the changed `PreviewMediaSources`, `PreviewRenderQueue`, `VideoPlaybackTransport`, `WebGpuVideoScene`, `VideoPreviewCanvas`, and `VideoAudioPreview` using temporary declarations for missing local dependencies. The temporary declarations are **not** part of the Huelith source.
- The baseline Round 21 ZIP was re-extracted and the hotfix patch applied; the restored files were compared byte-for-byte after the continuation changes.

## Windows verification still required

Huelith's actual GPU / WebView2 was unavailable in the build environment. Tests simulate WebGPU and canvas callbacks; they cannot certify that every Windows driver supports the `COPY_DST` swapchain path or that the actual reported startup latency is lower on the user's gameplay footage. A failed GPU configuration correctly falls back to Canvas2D. When a GPU device is lost, the retained CPU frame may be older than the last GPU frame until the next decoder frame is ready; the hotfix prevents clearing the only visible canvas before recovery.

Extract the complete ZIP, `npm ci`, then run `./scripts/verify-round21-flicker-startup-windows.ps1`. Compare the SAME gameplay clip before/after, with text dragging, splits, seek/play, 30/60 FPS, unsupported effects and audio. If black frames persist despite a steady backend and no canvas-size changes, next inspect media decoder presentation timing (`HTMLVideoElement` vs WebView2 frame availability) on the affected machine.
