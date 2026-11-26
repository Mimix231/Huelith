# Huelith — Music Studio Round 23: Audio Recording & Sampling

**Date:** 2026-11-19

**Starting checkpoint:** `Huelith_Dev_Round22_Music_Mixer_Mastering_2026-11-19.zip`

**Scope:** Music Studio audio-clip model, input recording, persistence, waveform editing, transport, frozen MIDI stems, offline WAV. **Native video rendering and video-preview hotfixes were preserved.**

## Delivered features

1. **First-class audio files.** A `MusicProject` now stores bounded `audioAssets` metadata and track-level `audioClips`. Media bytes stay separate from JSON: desktop imports can refer to original file paths; browser imports and recordings persist in IndexedDB. AudioBuffers are decoded once per loaded asset and reused across playback, seeking and splits. A missing file reports a relink/import error. Users can export the original audio as a WAV.
2. **Audio tracks and non-destructive arrangement clips.** Add an Audio track, import WAV/MP3/other supported audio (decoder depends on WebView2), place at the playhead, drag to move, edit trim in/out, clip gain and fades, split at the playhead, delete, and relink. The source file remains untouched. The arrangement displays per-asset sampled peaks, cropped to the trimmed range.
3. **Real sample playback through existing mix buses.** `MusicSamplePlayer` uses one `AudioBufferSourceNode` per active clip segment with sample-offset starts, scheduled gain/fade ramps, stop/seek/loop support, and the same track input as SF2 voices. Track mute/solo, faders, pan, inserts, sends and mastering apply to imported/recorded audio.
4. **PCM microphone capture.** With an explicit user action and browser permission, an unmonitored `AudioWorklet` captures stereo PCM chunks and writes a 16-bit WAV, without encoding to lossy WebM/Opus first. Audio input is connected through a zero-gain sink so recording does not feed back through the speakers. Record/Stop and recording elapsed-time controls are available.
5. **Recording reliability.** The recorder module is installed only once per AudioContext, so multiple takes in one session do not fail with a duplicate AudioWorklet processor registration. Typed-array chunk buffers avoid unbounded per-sample JS array growth in the worklet. The last partial buffer must flush before completing; flush failures report an error rather than quietly truncating the take. If local asset storage fails after capture, Huelith attempts to save a standalone WAV instead of discarding recorded PCM.
6. **Save/relink safety.** Imported/recorded source metadata is validated in the existing version-1 `huelith-music` format. File bytes never bloat the JSON. Relinking an audio asset to a shorter replacement is rejected *before* replacing its saved file or decoded buffer when current clips extend beyond the replacement duration. The old asset ID is retained on successful relink.
7. **Freeze to Audio / Unfreeze.** Render a selected SF2 track to a dry WAV stem using the existing offline renderer, create an audio track at beat zero, and temporarily mute the original editable MIDI. The new audio track inherits fader, pan, effect chain, bus sends/output **and volume/pan/send automation** to reproduce the original mix decisions. Unfreeze restores the original MIDI track; the frozen WAV track is removed.
8. **Offline WAV containing imported/recorded audio.** The existing `OfflineAudioContext` renderer schedules both SF2 notes and loaded audio clips through the same mixer graph. Audio-only compositions are supported without requiring an SF2. The existing PCM 16/24-bit, 44.1/48 kHz and optional sample-peak normalization remain available. A short audio-only project does not automatically append the original eight-bar blank MIDI template.

## Data and resource limitations

- `huelith-music` remains format/version **1**, with optional audio fields; legacy MIDI-only projects still load.
- Imported audio file decoding is deliberately limited to **256 MiB compressed/source bytes** per file in this round to reduce browser memory exhaustion; decoded PCM uses additional RAM. This is **not** the old SoundFont SF2 upload limit, which was removed earlier.
- Imported/recorded PCM is **not bundled in the project JSON**. A desktop path may require relinking after moving the file or project; browser or recorded assets depend on WebView2/IndexedDB storage and are not portable between devices. Use **Save source WAV** for a portable copy. IndexedDB quota and audio decoder formats depend on Windows/WebView2.
- Audio clip playback uses original recorded pitch/speed rather than time-stretching; the project beat location determines where the clip starts, not its playback rate.
- Single default microphone/system input, user permissions required, approximately **10-minute recording cap**; no ASIO, multitrack hardware capture, low-latency latency compensation, punch in/out or live effects monitoring. Recording is stopped/cancelled when the workspace is closed.
- Offline Web Audio still caps output at approximately **8 minutes / 240 MiB safe render budget** with a bounded note-event limit. Frozen stems share this limit. A true multihour, disk-streamed production pipeline is not part of Round 23.
- Waveforms are compact peak previews, not a destructive sample editor. No automatic transient snapping, spectral repair, phase alignment, or clip time stretching. There is no claim of sample-accurate acoustic parity with an untested Windows device.

## Validation completed in this environment

- `npm run test:round23`: **135 music/Creative Hub/typography tests**, **158 video regressions**, and **38 existing playback/flicker tests**; **331/331 total passed**.
- Tests cover project schema/JSON round trip, old projects without audio, unknown asset references, duplicate IDs, clip validation, trim/move/split/fade continuity, waveform calculation, import/decode caching, seek/loop sample scheduling, *actual source-node routing/timing/fades in a simulated Web Audio graph*, and mocked offline audio-only WAV output.
- New tests reproduce repeated-take AudioWorklet registration, recovery of PCM chunks after flush, shorter-file relink rejection without destroying old decoded data, and copied automation on frozen tracks.
- `node scripts/validate-source.cjs`: **1,050 TS/TSX source files parse without errors**.
- Strict TypeScript check passed for `audio-assets.ts`, `audio-editing.ts`, `recording.ts`, `sample-player.ts`, `wav-export.ts`, `project.ts`, and `transport.ts` using only temporary external Tauri module declarations. This is **not** a full dependency-backed typecheck.
- Actual Windows/WebView2 microphone hardware, SoundFont+audio mix playback, native save/reopen, and production frontend/Rust builds are **not confirmed** in this Linux environment. Those remain explicit Windows acceptance gates.

## How to verify on Windows

```powershell
npm ci
.\scripts\verify-round23-windows.ps1
```

Also run a real microphone take with permission and a second take in the **same session**, test relinking to a shorter file than existing trims, play audio-only and mixed SF2/recorded compositions, export a WAV, and reopen the saved `.huelith` project with the same local audio. Check the old video preview hotfix separately.

## Source of truth

This complete source checkpoint supersedes Round 22 once its files and patch pass byte-for-byte restoration checks. The native video renderer/export modules were not altered. The source archive does not contain any user's SF2 banks, personal recordings, or large ONNX model files.
