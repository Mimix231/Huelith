# Huelith Music Studio — Round 15 checkpoint
Date: 2026-11-18
Baseline: `Huelith_Dev_Round14_Real_SoundFont_Engine_2026-11-18.zip`

## Fixed from reported TypeScript errors
- `src/components/MusicWorkspace.tsx`: removed unused `soloActive` local.
- `src/editor/music/sf2.ts`: removed the unused `Generator` interface and retained generator-table validation without unused `pgenT`/`igenT` locals.

## Music Studio changes

### Arrangement and transport
- Drag the *ruler* to seek frame by frame and release to resume playback if it was playing.
- A native range slider also permits drag and keyboard seek in the top transport.
- Arrangement clips can be moved and resized by dragging their body or right edge.
- Ruler bar markings use `beatsPerBar()`, so 3/4 and 6/8 no longer stretch their markings beyond the grid.

### Piano roll / drums
- MIDI notes can be selected, moved horizontally/vertically, resized from the right edge, duplicated and deleted.
- Note velocity bars are draggable. All edits are snapped and clamped to valid note / pattern boundaries.
- Piano roll has an 88-key scrollable keyboard and jumps to a usable octave range when choosing a pattern.
- Drum tracks include a 16-step sequencer for kick, snare, closed hat, open hat and crash (GM drum pitches).

### MIDI files
- Standard MIDI File type 0/1 import and type 1 export, using quarter-note timing, tracks, programs, bank MSB/LSB, drums, tempo/time signature and note velocities.
- Rejects unsupported SMPTE division, malformed files and configurations that cannot be represented faithfully with 16 MIDI channels.
- MIDI import updates the current music composition and MIDI export downloads a `.mid` file.

### Dockable interface
- The browser, inspector, arrangement, piano roll, mixer and sound design panels can float within the app, move, resize, dock and hide/restore using the Windows menu.
- Floating positions persist per music project, where localStorage is available.
- Outer Music Studio workspace fits its allocated window height with no page-level vertical scrolling; large timelines and browser lists scroll *inside their panels*.
- Resize handles and reduced-motion behavior use existing CSS, React and Material icons; no new dependencies.

## Limits and next steps
- This is a desktop UI/source checkpoint; the full TypeScript app build needs `npm ci` on Windows and real WebView2 pointer/audio testing.
- Browser MIDI export uses a Blob download. Verify the file save UX on Windows/Tauri.
- MIDI type 0/1 support does not include SMPTE timing, MPE, or every controller/sysex format.
- The SoundFont synthesizer stays unchanged from Round 14; complete mixer FX and WAV rendering still belong to Round 16.

## Verification
- `npm run test:round15` (focused music / font / emoji tests)
- `npm run test:video-round10` (cumulative video regressions)
- `node scripts/validate-source.cjs` (TypeScript source syntax)
- `tsc --noEmit --strict --skipLibCheck --noUnusedLocals --noUnusedParameters --lib ES2022,DOM --target ES2022 --module ESNext --moduleResolution bundler src/editor/music/project.ts src/editor/music/editing.ts src/editor/music/midi.ts src/editor/music/sf2.ts`

Windows: `./scripts/verify-round15-windows.ps1` after `npm ci`.
