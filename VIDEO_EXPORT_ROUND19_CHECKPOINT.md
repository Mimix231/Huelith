# Huelith Round 19 — MP4 Export Optimization and Verification

Source baseline: the user's authoritative **`Huelith[Dev](7).zip`** uploaded on 2026-11-19.

## Immediate bug fix

`src/editor/video/delivery.ts` now imports `isMp4VideoCodec` as a runtime value (alongside its type), fixing TS2304 at line 58. It also validates the new optional encoder input preference.

## Implemented

- **No shader/effects rewrites.** Existing Rust native and compatible browser-frame export paths are preserved.
- **H.264/HEVC encoder input negotiation:** new optional `encoderInput` value (`auto`, `compatible`, `nv12`) travels through both export dialogs, the delivery plan, TypeScript export routing, and Rust `StreamConfig` to Media Foundation. Legacy calls retain compatible RGB32 for H.264; HEVC always uses NV12. New export UI defaults to automatic negotiation, trying NV12 for H.264 with RGB32 fallback. `nv12` fails explicitly if unsupported.
- **Windows hardware transforms remain permitted** and export throttling remains disabled. This is not a guarantee that a hardware MFT was selected; no GPU zero-copy guarantee is claimed.
- **Gameplay-oriented starting bitrates** at Small File, Balanced, and More Detail, calculated from codec, dimensions and FPS. Manual/custom 0.5–100 Mb/s remains available; generated recommendations merely choose a target bitrate.
- **Actual size reporting:** Windows Media Foundation now measures finalized MP4 bytes before atomic publication. The export report includes optional `outputBytes`; output size and observed average file bitrate are displayed after verification.
- **Measured-history forecasting:** completed export metadata stores actual bytes and the requested codec, dimensions, frame rate, target bitrate, and duration. When recent comparable records exist, a median of their observed compression ratios provides an explicitly *advisory* forecast. The UI retains the deterministic bitrate-budget estimate separately.
- **Independent verification:** Media Foundation probe reads the encoded video stream subtype from the published MP4. Native and browser-frame export routes verify that the output codec matches H.264/HEVC requested by the user, alongside existing frame-count, dimension, duration, FPS and decoded-preview checks. Unknown codec reports now fail verification rather than claiming success.
- **Native throughput comparisons:** optional ignored Windows tests measure actual native encoder performance with compatible RGB32 versus automatic NV12 and HEVC NV12. No fabricated FPS or file sizes.

## Critical technical limitations

1. **Automatic NV12 is not a GPU-resident zero-copy pipeline.** The current RGBA-to-NV12 path runs CPU conversion and permits the Windows encoder to use hardware MFTs where supported. This may be faster *or slower* on specific hardware. Benchmark on the target PC.
2. Media Foundation controls codec behavior. H.264's default MFT typically uses VBR bitrate targeting; available HEVC rate controls and codec choice vary by Windows installation. This round **does not promise content-aware two-pass compression or a fixed visual quality at every requested bitrate**.
3. Bitrate presets and gameplay recommendations are **starting points**, not universal quality guarantees. Historical size ratios are only advisory. Actual output bytes are authoritative after export.
4. A fully installed Windows React/Tauri build and hardware encode are **not executable here** because the environment has no Cargo/Rust toolchain and npm dependencies are absent from the offline cache. Rust changes must be compiled and encoder paths tested in Windows.
5. The MP4 output is not silently overwritten and remains preserved if post-publish verification fails.

## Windows verification

```powershell
npm ci
.\scripts\verify-round19-windows.ps1
# Optional real encoder performance comparison:
.\scripts\verify-round19-windows.ps1 -RunEncoderBenchmarks
```

Compare a representative gameplay segment with H.264 at 12/18 Mb/s and HEVC at 8/12 Mb/s. Check foliage, text, HUD, high-motion scenes, color and audio sync. Keep the codec, resolution and FPS identical when comparing RGB32 versus NV12 input paths.
