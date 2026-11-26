# Huelith Round 13 — Music Studio Foundation

Date: 2026-11-18
Baseline: `Huelith_Dev_Round12_Color_Emoji_2026-11-18.zip` (derived from authoritative `Huelith[Dev](6).zip`)

## Implemented

- Fixed `TS2345` in `src/editor/fonts.ts`: `FontFace` receives a newly allocated, owned `ArrayBuffer` rather than a `Uint8Array<ArrayBufferLike>` whose backing store might be shared.
- Fixed `TS2304` in `src/editor/render.ts`: imported the existing `hasEmoji` detector so color emoji fallbacks continue to work in the image editor.
- Created `src/editor/music/project.ts`: independent versioned `huelith-music` schema, tempo, meter, loop region, MIDI tracks, patterns, notes, pan, volume, bank/preset references. Strict project validator, note/pattern helpers.
- Created `src/components/MusicWorkspace.tsx` and `MusicWorkspace.css` with an integrated arrangement view, timeline transport, piano-roll note grid, inspector, selectable clip patterns, track creation, and mixer controls.
- Registered Music Studio as the fourth Creative Hub workspace, including search/category filters, music-specific recent-project display, and project snapshots.
- Integrated `huelith-music` into `.huelith` Open/Save, desktop recents and browser IndexedDB snapshots. The existing image/video files and rendering pipeline remain untouched.
- Music project unsaved changes participate in the native close guard; switching to a different project warns before discarding unsaved music.
- Added `tests/music-round13-foundation.test.cjs` plus updated Creative Hub legacy test mocks to understand the new fourth editor.

## Deliberate scope boundaries

- **No SoundFont audio synthesis yet.** Instrument bank/preset data exists in the saved project, but no SF2 playback or MIDI synthesis. Round 14 will implement the audio engine. The music transport advances the edit cursor but does not pretend to play musical notes.
- The piano roll has basic click-to-add/remove notes. Full note editing, quantization, velocity tools, MIDI import/export are planned for Round 15.
- Mixer sliders, mute/solo/arm and track routing *data* are editable; actual audio rendering, real meters and effects come later.
- The user's 50–70 FPS video export path was not modified. This round doesn't claim a new video benchmark.

## Validation

Run on Windows in the extracted project root, with npm dependencies installed:

```powershell
npm ci
npm run check
npm run test:round13
npm run build
cargo check --manifest-path src-tauri/Cargo.toml
```

Manual smoke test:

1. Launch Huelith and select **Music Studio** as the fourth workspace.
2. Add an instrument track, create a pattern, select the pattern, add and remove notes in the piano roll.
3. Change BPM, time signature, loop, track name and levels; stop, play and seek.
4. Save as `.huelith`, return Home, reopen via Recent and File > Open; verify all edits remain.
5. Try opening an invalid or wrong-format project and confirm it is rejected, not loaded as music.
6. Test the installed Minecraft font and emoji in the existing Image/Video Editors; confirm no regression.
7. Test a short video export to establish that the preexisting accelerated video path remains intact.

## Known verification limits

The source environment here does not contain the project's React, MUI, Tauri and other npm dependencies, nor Windows/Cargo. Focused Node tests can run against globally installed TypeScript, and the pure music data model can be type-checked. The full project typecheck, real desktop UI, SoundFont playback and Windows GPU export must be verified on the user's PC.

## Next round

Round 14: SoundFont Engine. Build a real Rust or AudioWorklet MIDI synthesizer with SF2 loading, program/bank changes, audio output, accurate tempo scheduling and audio export. Wire it to the existing project and Music Studio transport without pretending that mute/solo, the meters or the playhead generate sound today.
