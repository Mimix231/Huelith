# Huelith Music Studio — Round 14 Continued (SF2 Playback)

**Baseline:** `Huelith_Dev_Round14_Music_Studio_DAW_Interface_2026-11-18.zip`

## Completed in this pass

- `src/editor/music/sf2.ts`: independent SF2 RIFF/Hydra parser with preset/instrument zones, key/velocity splits, PCM sample headers, loops, tuning, partial envelope and filter interpretation, lazy PCM decoding, and a bounded cache.
- `src/editor/music/soundfont-engine.ts`: actual Web Audio `AudioBufferSourceNode` sampling of imported SF2 PCM instead of synthesizing pretend SoundFont instruments with sine/triangle oscillators. Includes sample zones, per-note gain shaping, sample loops, stereo links, filters, pan, exclusive classes, polyphony cap, and cancellation.
- `src/editor/music/transport.ts`: Web Audio-clock lookahead scheduler, deterministic note event timing, seek / pause / stop / looping and track mute / solo.
- `src/editor/music/soundfonts.ts`: SF2 import, preset extraction and project metadata, persistence of browser bytes via IndexedDB and desktop source paths, cache reload, relinking, validation and clear errors.
- `src/components/MusicWorkspace.tsx`: integrated the imported-bank sound engine into the real UI, replaced the requestAnimationFrame-based note generator, added import/relink and missing-bank states, made disabled future controls explicit.
- Removed obsolete `src/editor/music/audio.ts` oscillator preview path. The project retains the Round 14 DAW interface and the video rendering engine is untouched.
- New tests: `tests/music-round14-sf2-playback.test.cjs`; updated the Round 14 npm test script and documentation.

## Validation performed

- Synthetic SF2 test bank: valid presets, key ranges, loop points, PCM values and sample-based playback.
- Real-world SoundFont: system-provided `TimGM6mb.sf2` parsed with 136 presets / 520 samples, and all 680 sampled key/preset combinations completed without exceptions (not bundled).
- IndexedDB import/reopen test and relink keeping the original project library ID.
- Loop and AudioContext scheduling tests.
- `npm run test:round14` and `npm run test:round13` run in this environment.
- Source-level strict TypeScript checks on pure music modules and shims-based check of the UI's changed modules. Full project dependencies were not available here, so a clean `npm run check` remains a Windows gate.

## Windows acceptance walkthrough

1. Import a known `.sf2` bank in Music Studio. Check the displayed presets match the actual file and audition a note.
2. Create a pattern and enter C4–G4 notes, then Play/Pause/Stop. Confirm the correct sampled instrument is audible and does not continue after Stop.
3. Test two banks on different tracks, and change presets while paused.
4. Test loop boundaries, 120/140 BPM changes, muted/soloed tracks, and pan/volume/filter changes.
5. Save and reopen a `.huelith` music project; confirm imported bank references restore and that missing files are reported, not replaced with generic sounds.
6. Run `scripts/verify-round14-soundfonts-windows.ps1` after `npm ci`.

**Deliberate scope:** Complete SoundFont 2.04 modulators, SoundFont FX sends, WAV export and full MIDI editing are not claimed. See `docs/MUSIC_STUDIO_ROUND14_SOUNDFONTS.md`.
