# Huelith — Round 24: Creative Suite Refinement & Recovery

**Date:** November 19, 2026

**Authoritative input:** `Huelith_Dev_Round23_Recording_Sampling_2026-11-19.zip` (1,845 files)

## Why these changes

Round 23 introduced real PCM recording and separately stored audio assets. Music compositions could be saved, but unlike video projects they had **no unsaved crash-recovery snapshots**. They could also be reopened with missing cached media, causing confusion in playback. Round 24 prioritizes recovery and usability, not a new DSP or video pipeline.

## Implemented

1. **Music Studio local crash recovery.** New `src/editor/music/recovery.ts` stores bounded version-1 `huelith-music` snapshots in a separate IndexedDB database. Debounced writes (~950 ms) while dirty, a forced checkpoint on hide/unmount, previous-version history, a 12 MiB size cap per snapshot, and a Home screen restore/dismiss picker. Restored projects remain marked unsaved. A successful save clears that project's recovery chain. Snaphots contain editable notes, tracks, effects, automation, audio reference metadata and SF2 reference metadata, not original media bytes.
2. **Video recovery cleanup bug.** `clearVideoRecovery()` passed an `IDBKeyRange` to `IDBObjectStore.delete()`. That API takes an ordinary key, not a range. It now fetches historical keys and deletes them individually, preserving the current recovery behavior and clearing old versions after save.
3. **Music media audit.** `src/editor/music/project-health.ts` enumerates referenced audio and SF2 sources, detects absent project references and unavailable backing media, lists asset counts, and tracks unused references. The Music Studio Tools menu exposes a compact report with explicit audio/SF2 relink actions. Results from a slow scan are discarded if the project changes while the scan is running. It uses IDB `getKey()` or desktop `exists()` to avoid reading gigabytes, and tests backing availability even when samples are currently playable from RAM (important across restarts). Unused cached assets are intentionally **not** deleted: another project may use the same IDB data.
4. **Save As across Music and Video.** `Ctrl+Shift+S` requests Save As for either editor, and both project menus include explicit Save As. The Music Studio Tools menu includes a Save composition as action. Music project save tracks the newly chosen path even when another edit happens during the asynchronous disk write, without incorrectly marking the newer version as saved.
5. **WAV export planning.** `planMusicWav()` predicts duration, frame count, PCM bytes, audible MIDI-event and audio-clip counts using exactly the same budget as the offline renderer. The export dialog displays the estimate and disables jobs violating format, silence, eight-minute duration, or offline-memory constraints. This **does not remove** the approximate eight-minute limit; it makes it visible *before* allocating a giant `OfflineAudioContext`. Budget planning runs only while the dialog is open, not on every mixer gesture.
6. **Audio file reuse and relink correctness.** `prepareMusicAudioAssets()` validates references once, skips decoded buffers, and loads at most two missing files at once. Repeated asynchronous opens for the same asset share an in-flight promise. Relink/remove increments the asset revision so an earlier decode cannot replace the new recording in RAM when it finally resolves.
7. **No silent playback with lost clips.** Complete timeline playback requires all referenced audio clips to be available; Music displays a relink warning otherwise. Import, recording, and isolated MIDI audition still work, so missing media can be repaired.
8. **Releases and tests.** Added `npm run test:round24`, `tests/music-round24-recovery-refinement.test.cjs`, and `scripts/verify-round24-windows.ps1`; updated the main changelog.

## Compatibility and limitations

- `.huelith` image, animation, video and music project formats remain unchanged. Music stays `huelith-music` version 1. Older projects without audio assets still load.
- Recovery and recent snapshots are **local** and can be wiped with WebView/IndexedDB data. A `.huelith` file alone does not carry the original SF2 bank or WAV data. Keep backup copies; mobile/device transfer still requires media relinking.
- Windows native H.264/HEVC export, Video Editor GPU preview paths, Music Mixer DSP, SF2 synthesis, and microphone capture were not modified in this round.
- Audio recording is still limited to the prior bounded single input; offline WAV export still has its prior safe 8-minute/240 MiB budget and does **not** provide integrated LUFS, true-peak mastering, or disk-streamed multihour rendering.
- Software-only tests cannot establish actual Windows/WebView2 mic performance, GPU preview FPS, hardware encoder correctness/speed, file-permissions behavior, or complete app build success.

## Tests

- `npm run test:round24` runs the old Round 23 gate plus newly discovered `music-round24-...` regression tests. It covers Music Studio, Creative Hub, music recovery, media probes, WAV preflight, retained audio decoding and video preview/export regression checks.
- Targeted `tsc --strict --noEmit` passed on the new recovery/health and changed Music audio-engine modules using temporary declarations for unavailable external Tauri packages.
- `node scripts/validate-source.cjs` checks all TS/TSX files for syntax errors.
- Full dependency-backed TS checking and `npm run build` require `npm ci` with internet access on Windows; in this Linux environment, `npm ci --offline` fails because the package cache lacks `zustand`.
- Clean ZIP restoration and patch integrity are validated as a separate final packaging step.

## Windows acceptance

```powershell
npm ci
.\scripts\verify-round24-windows.ps1
```

Test recovery after a genuine unexpected application exit, after Save As, with large imported SF2 and a recorded WAV that is subsequently moved, and with both live and offline audio. Also test Huelith's native video title dragging and export paths separately.

**Next:** Stabilization/release candidate verification on a real Windows installation, especially media portability/relinking and end-to-end audio/video output.
