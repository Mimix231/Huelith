# Huelith — Round 22: Mixer & Mastering

**Date:** 2026-11-19
**Authoritative input:** `Huelith_Dev_Round21_Flicker_Startup_Hotfix_2026-11-19.zip`
**Scope:** Music Studio only. Video preview, GPU compositor, and native MP4 export remain unchanged.

## Audio graph changes

- Track effects are now actual editable DSP, not fixed parameter values: a three-band Web Audio EQ (low-shelf, peaking mid, high-shelf), compressor, peak-style compressor limiter, wet/dry reverb, chorus with adjustable LFO rate/depth, and wet/dry echo with adjustable feedback and time.
- Effect parameters are saved inside the existing `huelith-music` project format (version **1**, optional additions). The `.huelith` music file stores **settings and MIDI**, never multi-hundred-megabyte SF2 sample payloads.
- Changing a parameter updates active `AudioParam` values. Effect order, type or enabled state changes rebuild just the relevant track insert chain **without replacing its SF2 voice input node**.
- Aux A has an adjustable reverb return/decay and Aux B has an adjustable delay return/time/feedback. The master graph provides input trim, an adjustable compressor-limiter, bypass, and output trim.
- Reverb impulse lengths are quantized to 0.25 s steps to avoid allocating a new full impulse buffer on every tiny pointer movement. Changing decay replaces the impulse, so long reverb tails may change during that edit.
- The existing volume/pan automation now also supports independently editable Send A and Send B automation. Offline scheduling begins at the same initial value as live playback; decibel-based sends are approximated with bounded sample-time ramps.
- EQ, inserts, aux, and master settings go through the **same mixer graph** in real-time audition and `OfflineAudioContext` WAV export.
- `MusicTransport.updateMixControls` no longer rebuilds an entire MIDI event list for every fader, EQ, or master movement. Mute/solo or note scheduling changes still refresh events.

## Interface changes

- Mixer has independently scrollable channel strips and a **resizable, per-project persistent** processing rack.
- The rack has **Inserts, Aux buses, and Master** tabs with sliders, bypass, reset, reorder, remove, and Add Effect actions.
- EQ offers an explicitly labeled **approximate** 40 Hz–20 kHz gain-shape diagram, not a measured frequency response.
- The processing rack supports MIDI track output routing and send levels without switching to the Inspector.
- Live channel and bus meters show analyser-derived RMS and sample-peak values, and the Master channel shows a sample-peak dBFS readout. Meter sampling is capped at approximately **20 Hz**, separate from the full-rate playhead.
- Drags of track faders, pan, and plugin controls are grouped into a **single undo gesture**. Existing Compose/Piano Roll/Sound Design view separation, floating docks, and one-screen workspace are preserved.

## WAV mastering

- Optional peak normalization is stored per music project, default **off**. Users can choose the output sample-peak ceiling between -12 and -0.1 dBFS; default -1 dBFS.
- The WAV renderer performs an offline sample-peak/RMS analysis, calculates the gain, and applies it during PCM encoding. Successful exports report input/output peak and gain change.
- The feature is **sample-peak** normalization, **not** integrated loudness (LUFS) measurement, BS.1770 loudness matching, oversampled true-peak limiting, or mastering-quality dither. Those are distinct future work.
- Existing 16/24-bit, 44.1/48 kHz stereo WAV output and the existing approximately eight-minute offline-render memory limit are unchanged.

## Compatibility

- Music projects saved in Rounds 13–21 remain readable. Missing effect params, aux settings, mastering settings, and send automation lanes receive safe defaults on normalization.
- `isMusicProject` validates the new numeric bounds, valid insert order and unique insert IDs. Invalid settings cannot be saved silently.
- Native `write_project_atomic` already accepts `huelith-music`; the Rust project writer is not changed.
- The latest Round 21 timeline flicker, video playback-startup, WebGPU, and native H.264/HEVC export fixes were not edited.

## Automated validation (Linux source environment)

- `npm run test:round22`: 120 existing+new music/Creative Hub/typography tests, 158 video tests, 38 flicker/playback-hotfix tests.
- `node scripts/validate-source.cjs`: syntax check of TypeScript/TSX source files.
- Strict typechecking of the pure audio-engine modules passed with temporary Tauri plugin declarations; targeted `MusicWorkspace` / `MixerProcessingPanel` typechecking passed with temporary React/MUI declarations.
- The full npm install and real Windows/Tauri compilation could not be run here because offline dependencies were unavailable (including `zustand`).

## Windows validation to run before release

```powershell
npm ci
.\scripts\verify-round22-windows.ps1
```

Test a licensed SF2 on Windows/WebView2: start playback; adjust EQ, compressor, and wet/dry effects without interrupting voices; reorder inserts; adjust aux and master controls; verify audio sample-peak meters; save/reopen a composition; apply volume/pan/send keyframes; export both 16-bit and 24-bit WAV and compare to live playback. Verify existing 22-minute gameplay playback and native video export separately, as this round does not change those paths.

## Remaining limits / Round 23

A proper loudness meter (ITU-R BS.1770), true-peak limiting, low-latency recording, audio clip editing, MIDI-freeze, multi-sample workflows, and long-form chunked WAV rendering need further implementation. Avoid claiming them as Round 22 features.
