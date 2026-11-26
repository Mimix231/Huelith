# Huelith Music Studio — Round 16 continuation

**Date:** 2026-11-18
**Source:** `Huelith_Dev_Round15_MIDI_Dockable_Studio_2026-11-18.zip`

## Recovery note

The previously narrated Round 16 working directory persisted with documentation but **not the edited source files**. This source checkpoint reconstructs Round 16 against the intact Round 15 ZIP using the previously recorded intended scope. It does not claim to be a byte-for-byte recovery of missing prior work.

## Implemented

### Imported SoundFont chooser
- Removed the four sample-free `bundled://` catalog banks from new projects and legacy-project normalization.
- Imported SF2 libraries now appear as compact tiles with loaded/missing state, while a rounded-card modal provides larger bank selection, original filename hover tooltips, import and relink actions.
- Presets remain tied to real, parsed SF2 bank references. A missing bank is never silently replaced with an unrelated preset.

### Live mixer
- `src/editor/music/mixer.ts` provides a common Web Audio graph for per-track effect inserts (EQ, convolution reverb, chorus, delay, compressor and limiter), stereo pan, level, auxiliary sends, routing and master limiting.
- Actual SF2 voices connect to each track's mixer input. Volume/pan are applied **once** by the mixer instead of also in each voice.
- Track input nodes survive effect/routing changes so continuing notes aren't cut off. LFO and effect nodes are cleaned up on rebuild/dispose.
- Unchanged control values do not continuously enqueue new AudioParam targets. During live playback, the mixer follows volume/pan automation without restarting the timeline for ordinary mixer edits.
- Real AudioAnalyser RMS levels replace synthetic dancing mixer meters. Meter UI reflects the actual audio graph, subject to Windows/WebView verification.

### WAV audio export
- `src/editor/music/wav-export.ts` renders real SF2 sample voices through `OfflineAudioContext` with the same mixer graph, sends, insert effects, and volume/pan automation.
- `encodeMusicWav()` writes header-correct stereo signed-PCM 16-bit or 24-bit WAV at 44,100 or 48,000 Hz. A native Save As dialog or browser download uses Huelith's existing `saveBytes` file workflow.
- The exporter checks for missing SoundFonts, empty audible MIDI, excess voice events, unsupported OfflineAudioContext, invalid options and unsafe memory/duration.
- Maximum one-pass render duration: **8 minutes**, including reverb tail. A longer continuous export requires segmented offline rendering in a later round.

### Editing and workspace
- Timeline range thumb expanded to a 24px drag target. During pointer dragging the displayed position updates continuously; playback restarts from the chosen beat only after releasing.
- SoundFont selection modal uses remaining desktop area rather than squeezing timeline and mixer panels.
- Existing floating/dockable Music Studio layout and independently scrolling panels are retained.
- Inspector includes per-track volume and pan automation keyframe creation, beat/value editing and deletion.
- Esc and backdrop clicks dismiss the overlays (except while a WAV is being rendered). A small in-workspace toast displays import/export success and errors even when the library panel is hidden.

## Test results
- `npm run test:round16` (music + typography + Creative Hub tests, followed by 154 video regressions).
- `node scripts/validate-source.cjs` (TypeScript/TSX parser).
- Strict TypeScript checking on the edited pure music-engine modules with local Tauri module declarations.
- The full installed-dependency React/Tauri project build and actual SF2/WAV playback in Windows WebView2 remain unverified in this environment because npm dependencies were unavailable from offline cache.

## Windows steps

```powershell
npm ci
.\scripts\verify-round16-windows.ps1
```

Import a **licensed, actual SF2 file**, test all controls on a short MIDI arrangement, and compare exported WAV with audible live output before replacing a working installation. The native high-speed video export engine is unchanged.
