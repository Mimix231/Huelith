# Huelith Round 20 — Music Studio Composition & Resizable UI

**Date:** 2026-11-19
**Authoritative source:** `Huelith_Dev_Round19_Export_Optimization_2026-11-19.zip`

## The user's reported save bug

Windows native `src-tauri/src/projects.rs` previously rejected Music Studio documents (`format: "huelith-music", version: 1`) because its atomic save whitelist included only `huelith`, `spectrum` and `huelith-video`. That exact branch returns `Unsupported project format/version; the existing file was retained`.

Round 20 adds `huelith-music` to the native whitelist; keeps the existing v1 and `.huelith` guards; retains atomic replacement/recovery; adds a Rust save/reopen/update test; and validates the music project on the TypeScript side before save. Existing projects of the other types continue to use their original paths. **Rust compilation and actual Windows save/reopen still need verification.**

## New composition tools

- Multi-select with Shift/Ctrl or Select All, group-drag without destroying relative chord and melody spacing.
- Copy, cut, paste, duplicate, delete; group undo/redo and bounded editing history.
- Grid quantization with adjustable strength and optional length quantization.
- Transpose by semitone or octave, adjust velocity, scale-conform pitches (major/minor/pentatonics/chromatic).
- Insert major/minor/sus/diminished/augmented/seventh chords at configurable octave.
- Up/down/up-down arpeggiator with adjustable step, gate and number of cycles.
- Piano-roll zoom and expanded musical snapping controls.
- Existing MIDI storage, SoundFont playback, imported libraries, and Round 17 music-to-video links are retained. These remain standard editable MIDI notes and patterns.
- Drum step editor now respects the enclosing pattern length rather than adding invalid out-of-bounds notes.

## Workspace/UI

- The Home app card is titled **Music**, not `FOURTH WORKSPACE`.
- Browser and Inspector sidebars have draggable width splitters.
- Arrangement, Piano Roll and Mixer have draggable height splitters, including a direct Arrangement/Mixer splitter when the Piano Roll is hidden or floating.
- All splitters support keyboard arrow adjustment and are resizable without forcing the entire app to scroll down.
- Layout proportions persist per Music Studio project ID in localStorage; Reset Layout returns to original sizes.
- Existing floating and dockable windows remain supported.
- Composer controls scroll within their toolbar instead of expanding the entire workspace. Global image-editor copy/cut/paste and image drag/drop handlers do not intercept music composition clipboard shortcuts.
- Auxiliary send and master mixer visual level meters now use real WebAudio AnalyserNode measurements, not decorative animation.

## Verification

- `npm run test:round20` runs new and existing Music/Creative Hub/typography tests, then the video regression test suite.
- New focused Round 20 tests include note transformations, model integrity, resizable UI, Home wording and save whitelist source checks.
- Strict isolated TypeScript checking passes for `composition.ts`, `editing.ts`, `project.ts`, `mixer.ts` and the new panel layout hook with temporary React type stubs.
- `node scripts/validate-source.cjs` passes source syntax validation of all TS/TSX files.
- Windows: `npm ci`, then `./scripts/verify-round20-windows.ps1` runs full TypeScript project check, tests and native save/reopen test.

## Known limits

- This environment has **no installed npm dependency tree and no Cargo toolchain**. Consequently, the complete React/MUI TypeScript build, Rust compilation and real Windows/WebView2 interactions cannot be certified here. The source-level tests are not replacements for manual playback and UI testing.
- The MIDI note limit (16,384 per pattern) and SoundFont decoding/storage resource requirements are unchanged; only the Round 20 editor controls are new.
- The editor keeps each music composition's visual split sizes in application localStorage rather than its `.huelith` JSON. This avoids corrupting shared project files with device-specific layout settings.
- This milestone doesn't change the accelerated video encoder, media codecs, or intended native export throughput.
