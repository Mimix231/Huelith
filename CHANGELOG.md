## 2026-11-20 — Video workflow and rendering

- Added GPU-surface export for compatible Windows timelines. Media Foundation decodes and encodes on the same D3D11 device. The existing native and reference renderers handle other compositions. Added content-aware bitrate suggestions and a target-size calculator that accounts for the selected range and AAC audio.
- Fixed preview starvation after edits, decoder reuse across contiguous cuts, and large-clip slowdown after transitions had finished. Added GPU color filtering before clip transforms, bounded preview frame caching, and playback diagnostics for frame timing, skipped frames, and audio underruns.
- **26.** Added dynamic track management, offscreen clip virtualization, editable track heights, clip groups, and lock-aware editing. Existing project stacking order is preserved.
- **27.** Added local caption scopes, cancellable transcription, timing-preserving corrections, cue split and merge, looping and review flags. Existing subtitle export and caption styling remain available.
- **28.** Added transform pivots, on-canvas motion paths, and ordinary editable keys for motion presets. Clip keyframes and easing can be copied across clips.
- **29.** Added track gain and pan automation, measured-signal ducking, and independent linked audio/picture trims. The existing preview and export mix consume the same envelopes.
- **30.** Added media-bin multiselect and card drops, a missing-media list, proxy removal, and portable copies with an asset manifest.
- **31.** Added display and playback of selection ranges and frame-counted marked or selected exports. Advanced delivery offers resumable alpha PNG sequences and ranged audio.
- **32.** Added an offline Publishing workspace with English and Dutch drafts, transcript and marker evidence, per-section regeneration, validation, and TXT and JSON packaging.
- **33.** Verified workflow persistence, large track sets, native export and packaged resources. Added a Windows verification command for a user-supplied project range.

## Round 24 — Creative Suite Refinement & Project Reliability (2026-11-19)

- Added versioned, bounded local Music Studio crash-recovery snapshots and Home screen restore/dismiss controls, including previous revisions; protects unsaved MIDI, mixer, arrangement, and media references without embedding large audio/SF2 files.
- Fixed Video Editor recovery cleanup so save/dismiss deletes real IndexedDB history keys rather than passing a key-range object to `delete()` (which is invalid).
- Added Music Studio Project Media Check: verify backed-up recording/audio sources and SoundFont files without re-decoding huge assets, locate missing references and relink directly, and report unused references without deleting media shared with other compositions.
- Added the same Save As keyboard shortcut (`Ctrl+Shift+S`) for Music and Video as the Image Editor, plus explicit Save As menu actions. Handle edits made while Save As is running without incorrectly marking newer work saved.
- Added a WAV preflight budget for estimated PCM size, duration, note/audio count and the existing eight-minute/memory ceiling. Ineligible WAV jobs are disabled before allocating the Web Audio offline buffer; no claim of long-form rendering or LUFS mastering.
- Improved imported-audio startup by checking referenced IDs once, loading only missing buffers in bounded pairs, deduplicating concurrent decodes, avoiding redundant native-buffer copies, and preventing late old decodes or failures from overriding newly relinked recordings.
- Refused incomplete timeline playback when referenced audio is missing while still allowing the user to import/relink other audio files; MIDI audition and microphone capture remain usable in recovery situations.
- Kept existing dockable Music Studio modes, audio/mixer DSP, recording workflow, music-to-video links, video preview/flicker fixes, and H.264/HEVC native export intact. Added regression tests and a Windows release verification script.

## Round 23 — Music Studio Recording & Sampling (2026-11-19)

- Added real audio assets, sample/recording tracks, non-destructive arrangement clips, waveform display, trim/split/move, fades/gain, and audio relinking.
- Routed imported/recorded audio through the existing live Music Mixer and offline WAV renderer alongside SoundFont MIDI tracks.
- Added unmonitored Web AudioWorklet PCM microphone recording, repeated-take worklet registration reuse, bounded chunk storage, safe tail flush, and a WAV recovery fallback when asset persistence fails.
- Added MIDI-to-audio freeze/unfreeze, preserving the original editable MIDI and transferring track automation to the dry frozen stem's audio track.
- Validated replacement-file duration before overwriting an existing asset, protecting edited clips and preserving their referenced IDs.
- Added Round 23 regression tests and a Windows acceptance script. Audio source bytes remain outside the version-1 Music project JSON; video engine is unchanged.

## 2026-11-19 — Round 22 · Music Mixer and Mastering

- Configurable three-band EQ, dynamics, wet/dry effects, aux returns and master trim/limiter on one shared live/offline Web Audio graph.
- Resizable and searchable processor workflow with effect ordering, bypass, parameter controls, routing and per-project persistence.
- Add Send A / Send B keyframe automation, peak/RMS meters, grouped fader undo, and optional WAV sample-peak normalization.
- Prevent mixer parameter changes from regenerating MIDI event lists every frame. Native video render/export remains untouched.

## 2026-11-19 — Round 21 video preview flicker/startup continuation
- Playback generations now interrupt unfinished paused-edit frames in the preview queue; changing the authored timeline revision interrupts stale playback work without aborting ordinary frame coalescing.
- Initial React effects share one preview submission even when a cut and playhead seek happen in the same commit.
- WebGPU adapter and shader initialization is deferred until the first Canvas2D reference frame is visible; GPU device loss reveals the CPU frame before disposing the swapchain.
- Preview audio does not start from a pending first GPU submission; it waits for initial GPU queue completion.
- Next-cut decoder warmup is bounded to two near-future decode needs and deferred until a current-frame image is already displayed.
- Added more regression tests, startup diagnostics, and a synthetic queue-handoff benchmark.

## 2026-11-19 — Round 21 Video Preview Flicker & Startup Hotfix
- Stabilized a single visible presentation surface across WebGPU and Canvas2D-backed reference frames; eliminated per-frame canvas visibility swaps during title editing/transitions.
- Prevented React canvas backing-size changes from clearing in-progress frames and made Auto preview resolution a stable 50%; explicit Full is available.
- Removed duplicate first-frame render on mount and reused a verified paused frame at playback startup.
- Smoothed playback audio startup with bounded refill ticks and interactive AudioContext latency.
- Fixed a failed-frame key getting permanently stuck in the preview queue; retries use a 150ms cooldown.
- Deduplicated font preloads during text drag; added decoder-open, seek, first-frame and audio-start timing metrics.
- Added extended GPU/CPU handoff and startup regression tests and Windows verification script.

## 2026-11-19 — Round 21 video playback performance hotfix
- Reuse idle source decoders across split/trim clip identities while preserving separate decoders for simultaneous media layers.
- Fix scoped temporal-history clip identity eviction within the preview decoder budget.
- Use hardware-decoder drift correction rather than frequent GOP-invalidating seeks during continuous playback; always seek precisely on paused edits and source changes.
- Pre-index video and overlay prewarming so playback does not rescan hundreds of clips on every rendered frame.
- Cache authored transitions and media/track lookups by immutable scene revision.
- Keep unchanged preview-audio mixer sessions across sample-equivalent plain splits; fades, automation, voice processing and time-mapped clips remain distinct.
- Reuse time-invariant still/title processing across cut and trim operations; moving footage remains per-frame.
- Reduce video-grade scope event updates from the video frame cadence to approximately 10 FPS during playback, with ordinary paused updates unaffected.
- Add test coverage, a synthetic compilation benchmark and Windows verification steps. The native high-speed MP4 export path is unchanged.

## 2026-11-19 — Round 21: Music Studio Workspace Reconstruction & Instrument Browser
- Reorganized Music Studio into Compose (Arrangement + large Piano Roll), full-height Piano Roll, full-height Mixer, and dedicated interactive Sound Design.
- Added navigation/context transitions, keyboard-friendly modes, compact toolbar, a one-click Create MIDI Pattern action, and expandable composition tools.
- Added an instrument library modal with search, source-bank/category filtering, favorites, pagination, and real SF2 preset audition; removed the misleading fake Instrument Palette and static sample/loop cards.
- Updated default docked panel proportions, preserved floating/resizable windows and per-project preferences, and fixed cross-project floating geometry persistence.
- Corrected SF2 web import accessibility from non-SoundFont browser tabs; instrument overlay respects Escape and focus return.
- Added reduced-motion support and Round 21 instrument/browser/visual regression tests.

## 2026-11-19 — Music Studio Round 20
- Fixed Windows atomic saving of `huelith-music` v1 project documents.
- Home screen calls the application Music, not Fourth Workspace.
- Added multi-note piano editing, keyboard copy/paste/undo/redo, quantization, scale and chord tools, arpeggiator, transposition and adjustable velocity.
- Added resizable, per-project Music Studio panels with keyboard splitters, reset and existing floating/dockable windows. Isolated Music Studio copy/cut/paste from Image Editor global clipboard handlers.
- Replaced mixer auxiliary/master decorative bars with measured WebAudio levels.

## 2026-11-19 — Round 19 MP4 export optimization
- Fixed `isMp4VideoCodec` TS2304 in video delivery validation.
- Added three encoder input negotiation modes (auto/NV12/compatible), shared across export dialogs and native Media Foundation.
- Added codec-specific gameplay bitrate recommendations and measured-output size forecasting from similar earlier exports.
- Verified actual H.264/HEVC compressed codec subtype and output size after MP4 finalization, with no claimed hardware speedups without measurement.
- Added opt-in Windows native encoder throughput tests and Round 19 regression tests.

## 2026-11-18 — Round 18: H.264/HEVC and adjustable bitrate exports
- Added selectable MP4 video codecs (H.264/AVC and H.265/HEVC) to the two export dialogs.
- Added 28 selectable Mb/s presets, independent per-codec rate memory and a custom 0.5–100 Mb/s setting.
- Added an approximate file-size budget to the main export overlay, with clear bit-versus-byte units.
- Forwarded the selected codec and bitrate through delivery and native/browsed-frame export to the Windows Media Foundation sink writer.
- HEVC uses 8-bit 4:2:0 Main profile with NV12 input, reports unsupported Windows encoder paths rather than silently using H.264.
- Updated native serialization defaults so old callers continue producing H.264.

## 2026-11-18 — Round 17 · Music Studio ↔ Video Editor
- Linked Music Studio compositions to video soundtracks without discarding their editable MIDI/SF2 project data.
- Added Music Studio "Send to Video Editor" and linked-audio "Edit in Music Studio" actions, with re-rendered WAV source updates.
- Preserved audio clip positions, gain, trims, and video editing work when regenerating linked tracks.
- Persisted browser-generated WAV assets independently of video project JSON using IndexedDB File storage.
- Removed SoundFont 256 MB import and parser caps; large files are now limited by available memory and storage quota rather than a fixed preflight rejection.
- Reduced duplicate large-bank storage by caching immutable browser File objects and retaining desktop SF2 file paths.

## 2026-11-18 — Music Studio Round 16 continuation

- Imported SoundFont card overlay replaces sample-free bundled library placeholders, with filename tooltips and relink support.
- Web Audio SF2 mixer now includes real insert effects, auxiliary routing, master limiting, RMS meters and live automation.
- Offline WAV export supports stereo PCM 16/24-bit at 44.1/48 kHz, with safety validation and a Save As dialog.
- Timeline thumb dragging commits the seek on release; existing dockable layout remains one-screen.
- New mixer/WAV and migration tests added; high-speed video export code unchanged.

## 2026-11-18 — Round 15 MIDI Composition & Floating Studio
- Fixed unused-variable TypeScript errors in the Music Studio component and SF2 reader.
- Added draggable scrub ruler, native playhead range slider, draggable/resizable arrangement clips and editable notes with velocity control.
- Added an 88-key scrollable piano roll, drum step sequencer and Standard MIDI File import/export.
- Added movable, resizable, dockable Huelith Music Studio panels within one viewport, with per-project saved layout.
- Added Round 15 pure-edit/MIDI tests, source validation and Windows verification script.


## 2026-11-18 — Round 14 Music Studio foundation
- Rebuilt the Music Studio UI into a fuller DAW-style workspace with a SoundFont browser, richer arrange / piano roll / mixer panels and a detailed inspector.
- Added per-track routing, sends, ADSR, filter and insert-effect metadata to the music project schema, while preserving Round 13 compatibility through normalization.
- Started browser-side note audition and transport preview synthesis so MIDI entry is now audible before the full SoundFont renderer lands.

## Unreleased — v0.3.0-alpha.0 (Stages D–G, 2026-11-03)

- Integrated all 221 existing operations as independent video-owned copies, plus Video Color Grade, Temporal Echo and Motion Trail, with ordered clip stacks, controls, keyframes and transitions.
- Unified full-resolution video preview/seeking/export compositing; added bounded worker/prefix caches and continuous newest-request scheduling. Fixed stale WebView2 textures after seeking. Heavy stacks still exceed real-time budgets.
- Replaced the short silent UI export with bounded binary streaming H.264/AAC MP4, including native audio decoding, mixing, resampling, trims, fades, gain and timeline placement. Removed whole-file preview Blobs in favor of individually authorized streaming media URLs.
- Added Animation Studio MP4 alongside APNG/frame exports, preserving varying cel durations, holds, vector/text content and persistent effects.
- Repaired low-strength Emboss, Edge Detection, Neon Edges, Ember Glow and Retro Vision; fixed advanced opaque outline width; exposed discrete palette size and meaningful control units. Kept the existing image slider scheduler.
- Added atomic project reads/writes, legacy save-as-copy behavior, native relinking, IndexedDB video recovery and accessible timeline resizing. Fixed Windows canonical-path handling and numeric MSI metadata for the alpha version.
- Verified native exports with audio/frame/timing checks, legacy image save/reopen, APNG holds, the actual bundled app, 777 Node tests and both installer builds. Clean install/upgrade/uninstall, broad artistic certification and universal low-latency playback remain unverified. See `docs/HUELITH_V03_STAGE_D_G_IMPLEMENTATION.md`.

## Unreleased — v0.3-alpha development (Stage C Video Editor, 2026-11-02)

- Replaced the Stage B diagnostics-only Video Workspace with a compact three-pane editing interface, monitor and multi-track timeline.
- Added non-destructive media clips, timed title overlays, visual transforms, opacity and volume, overlapping clips and crossfades.
- Added video/audio track creation, seeking, playback, zoom, moving, trimming, splitting, locking/muting, undo/redo and inspector controls.
- Added media import and preview, plus source-path persistence in the existing `.huelith` video-project format. Earlier Stage A/B video projects still load.
- Added a limited video-only MP4 exporter that composites **edited** frames and uses Stage B's Rust/Media Foundation RGBA encoder. Unlike the Stage B diagnostic, it does not export a fake test pattern.
- **Known limitations:** Windows native build and actual MP4 output remain unverified here; WebView preview has a 256 MB source-size cap; audio is previewable but not mixed into the MP4; export uses bounded temporary raw frames (30 seconds maximum and 2.5 GB cap); source files are referenced, not embedded.
- Left all existing image/animation effect modules and slider rendering untouched. See `docs/HUELITH_STAGE_C_VIDEO_EDITOR.md`.

## Unreleased — v0.3-alpha development (Stage A Creative Hub, 2026-11-02)

- Added Huelith Creative Hub with separate Image Editor, Animation Studio, and Video Editor project launchers.
- Reused existing image/animation project creation and introduced frame-rate setup for new animations.
- Added video-project metadata, save/reopen, and a clearly marked Stage A Video Editor workspace scaffold (`.huelithvideo`).
- Added a recent-project grid with search/filter/sort, optional saved thumbnails, reopen and non-destructive removal.
- Added persistent Home/Resume navigation, unified project picker, and unsaved-video close protection.
- Existing effects and live-slider rendering were deliberately left unchanged.

# Changelog

Huelith is the new name for the image editor previously released as Spectrum. The first public release was **0.1.0**; **0.2.0** begins with Phases T, U, and V. This changelog documents released source features, not a claim that every workflow is bug-free or that all native acceleration is complete.

### 2026-10-31 — Animation Studio floating editor + resizable dock (release candidate fix)

- Effect editor now floats above the animation timeline, with a scrollable settings section and accessible Apply/Cancel footer.
- Animation timeline can be resized by dragging its top grip, via keyboard, and saves its preferred height locally.
- Canvas defers expensive high-resolution repainting during timeline resizing, restoring an exact redraw on release.
- See `docs/ANIMATION_DOCK_RELEASE_FIX_2026-10-31.md` for verification and remaining Windows/Tauri checks.


### Order 1 — Procedural Gradient Patterns (AM, October 2026)
- **Gradient Atelier → Patterns**: one-click Black & White Burst and Comic Explosion presets, radial sunburst and anime speed-line generators.
- Real non-blended palette modes: Hard stops, Bands, Alternating, Stepped, Pattern palette; original Smooth gradients unchanged.
- Editable sharp ray pairs, ray width, center, rotation, twist, taper, softness, and color swatches; true pixel-aspect-correct geometry.
- Gradient layers remain editable, transformable, and saved in the project; added full-resolution Chromium pixel tests and release note inventory cleanup.
- Updated `docs/changelog/v0.2-alpha.md` to describe active 0.2 features, excluding the retired guided-segmentation UI and obsolete gradient popover.

### Cutout redesign — Inspector-based, manual-first background removal
- Moved **Remove Background** out of the selectable Effects/FX library and into a dedicated **Inspector** operation on raster layers.
- Added **Huelith Cutout**, a large mask workspace with Keep, Remove, Eraser, Freehand Lasso, Polygon Lasso, Line, Rectangle, Ellipse and Pan tools.
- Added zoom, brush size, live Original/Mask/Preview views, Undo/Redo, selection reset, edge feather, expand/contract and smoothing.
- **Process mask** writes a non-destructive native-resolution alpha mask; source RGB is preserved. Inspector can toggle, edit and delete masks. Render and SVG export honor the saved mask.
- Obsolete auto-segmentation is no longer offered in the new UI. Legacy `cutout` effect data stays readable for compatibility with earlier projects.
- No AI models, downloads or remote services are used. Detailed artwork needs manual tracing/brush corrections.

### Development update — Implementation 5 (Phases AF, AG, AH)
- **AF — Rendering:** retained worker source-image budgets follow Economy (64 MiB), Balanced (128 MiB), and Responsive (256 MiB), with correct LRU evictions and client invalidation. Existing exact effect algorithms and caching remain intact; native GPU acceleration is still limited to a subset.
- **AG — Animation:** drift-resistant elapsed-time playback, 0.25×–2× preview speed, keyboard frame navigation, and saved Hold/Ease In/Out interpolation for Originals property keyframes. Added optional rulers and 10px shape/pen snapping (Alt override).
- **AH — Release readiness:** fixed displayed version badge (0.1 → 0.2), added a strict source/native release gate and Windows/Linux GitHub Actions checks. Preserved `.spectrum` documents and named Spectrum effects while using Huelith branding.
- **Checks:** 226 passing Node regression tests; 71 TS/TSX syntax checks; 20-kind Creativity, 24 advanced Effect, 98 FX and 4K full-pixel parity tests. The full type-aware build and native installer are **not verified** because npm dependencies and the Rust toolchain are missing in this environment. See `docs/HUELITH_IMPLEMENTATION_5_AF_AG_AH.md`.

### Development update — Gradient Studio, background masks, Originals and themes
- **Gradient Studio:** dedicated large editor with an actual live-preview canvas, direct center/color-point dragging, editing before or after gradient creation, and non-destructive rotation, scale, spiral, phase, mirror, shear, and wave transforms.
- **Remove Background:** less restrictive automatic border selection, explicit connected vs. global color-key modes, real checkerboard mask preview, and protected subject strokes during flood selection. **Not AI segmentation:** white-on-white and complex connected subjects still require manual corrections.
- **Huelith Originals:** renderer-based previews and two unique starting looks for each of the 15 Originals. Existing effects, animation and project compatibility remain unchanged.
- **Themes:** independent visual surface styling for all 13 current theme families, retaining contrast-aware palette variables.
- **Verification:** 213 Node tests and targeted Chromium pixel checks passed. Full React/Vite/Tauri builds remain unverified.

### Development update — Implementation 3 (Phases Z, AA, AB)
- **Toolbar polish:** foreground/background squares and their swap/reset buttons have separate, correctly sized controls. The Gradient tool remains a dedicated toolbar action and is not an entry inside the Shape Studio dropdown.
- **Remove Background refinements:** optional background-color sampling, a narrower automatic color tolerance, and adjustable edge protection. Non-destructive Keep/Remove marks, auto-detection toggle, and original source preservation remain. **Heuristic segmentation still cannot reliably isolate subjects with the same colors as their backgrounds; manual corrections remain necessary.**
- **Phase Z — Typography:** six organized Focus Text sections, reusable local text-style presets, headline/caption/poster starter styles, and text rotation/horizontal-scaling commands for selected editable text.
- **Phase AA — Originals:** five *new and independent* Originals (Particle Garden, Warp Cage, Light Trails, Pattern Architect, Gradient Reactor). Added direct path-point editing for Light Trails and saved Original presets/reset controls. Existing ten Originals remain available.
- **Phase AB — Layers:** Layer grouping/ungrouping, visible nested members, true alpha-based Clip Below, and opt-in non-destructive adjustment layers with an editable effect stack. Existing rectangle selection masks remain. Advanced painted layer-mask workflows are still incomplete.
- **Validation:** 209 passing Node regression tests; 25 Chromium pixel tests of Originals, adjustment and clipping; TypeScript/TSX syntax checks. Full dependency-aware TypeScript build and native Windows installer **remain unverified**.

### Development update — Implementation 2 (Phases W, X, Y)
- **Shape Studio:** one left-toolbar shape picker replaces Rectangle/Ellipse shortcuts, offering a searchable 13-shape library. Four new editable shapes: Diamond, Speech Bubble, Crescent, Cross.
- **Drawing:** dedicated hard-edge Pencil, recognizable Eraser icon, mirrored painting, foreground/background swatches and swap/reset shortcuts.
- **Color management:** new theme-aware color picker with hue and saturation/value controls, HEX/RGB inputs, alpha, recent colors and locally saved palette swatches.
- **Gradient Studio:** eight modes including Spiral and editable Freeform/Mesh, gradient stops, controls for twist/angle/repeats/center, draggable color points, and editable full-canvas gradient layers. Complex gradients embed as images on SVG export.
- **Vector paths:** freehand always retains editable nodes; hovered points have drag cursors, curve segments accept inserted nodes, and points support corner/smooth/symmetric operations.
- Preserves the earlier 0.2.0 effect fixes, old saved projects, named Spectrum effects, animation editor and native processing preferences. **Does not claim the existing Remove Background edge cases are solved.**
- Testing: 203 passing Node tests, syntax checks on 65 TS/TSX files, gradient pixel tests in Chromium. Full dependency-aware TypeScript and Windows/Tauri builds still need local verification.

### Implementation 4 — Phases AC, AD and AE (gradient patterns and effect quality)

- Fixed bottom-toolbar color swatch and swap/reset positions to fit the narrow 35px rail without overhang. Gradient Studio opens when the dedicated tool is clicked, removing the redundant top context panel. New **Sunburst / Twisted Rays** and **Anime Speed Lines** pattern families with customized palettes, ray geometry, glow, and center handles. The canonical studio's existing scale, skew, wave, gradient stops and other controls remain.
- **Color & Light:** real source-image luminance histogram for Levels and Selective Color 0% identity fix; preserves Curves graph, Gradient Map, and Exposure algorithms.
- **Detail & Stylize:** separate Clarity, Texture, Sharpen, Unsharp Mask and edge-protecting Surface Blur behavior. All previously present filters remain.
- **Effects & FX:** Glow now illuminates internal contours on fully opaque imported artwork instead of silently doing nothing; existing transparent silhouette glow remains. Removed the 64-effect artificial cap, preserved seven major Effects and 22 signature FX.
- Regenerated inventory and added 6 Node implementation tests plus new Chromium parameter/gradient tests. 219 Node tests passing; complete dependency-aware TypeScript and Windows builds still pending.

### Development update — Phase AJ (Implementation 6)
- Replaced default background-color guessing with an offline **edge-aware guided graph-cut foreground segmentation** engine. Kept the original color removal behavior available as a legacy mode.
- Introduced Smart, Color, and Manual modes, a subject rectangle, foreground/background guides, matte inspection, higher-quality edge handling and a larger Mask Workspace.
- Improved transformed-layer source sampling, serialized mask parameters, edit commits and caching; source pixels are never destructively erased.
- Maintained compatibility with `.spectrum` and older `.huelith` projects and preserved the author's corrected version-specific changelogs.
- **Limitations:** no bundled semantic AI model or GPU graph-cut backend; white-on-white subjects and busy backgrounds need manual guide strokes. Windows/Tauri production build remains unverified.

### Implementation 6 — Phase AI: Persistent Animation Layer FX
- Animation layer effect stacks now have a **single authoritative track-wide owner**. Each frame keeps its own artwork; filters, Effects, signature FX, enable/disable states, order, and parameters are shared across frames.
- Apply an effect once; it remains present through scrubbing, playback, onion skins, thumbnails, export, save/reopen, and undo/redo.
- Legacy project stacks are migrated conservatively; an explicitly removed effect cannot be revived by an older frame’s stale effect copy.
- No per-frame effect application or effect-parameter keyframing was introduced.
- Added dedicated regression tests, Chromium pixel parity checks and detailed [v0.1-alpha](docs/changelog/v0.1-alpha.md) and [v0.2-alpha](docs/changelog/v0.2-alpha.md) inventories.

### Phase AK — Direct Gradient Designer (October 2026)
- Replaced the blocking Gradient Studio dialog with a canvas-first Gradient tool and contextual top toolbar.
- Drag across the canvas to create an editable full-canvas gradient and drag start/end markers to change its direction.
- Added 26 distinct procedural transformation recipes across Radial, Distort, Geometry, Light and Huelith groups; categories include Starburst, Twirl, Wave, Zigzag, Kaleidoscope and Celestial Weave.
- Added live color-stop controls, reverse/reset, transform parameters, seed controls and saved gradient presets.
- Preserved native-resolution output, project/animation serialization, legacy Sunburst/Speed Lines and manual Inspector Cutout functionality.
- Added native Canvas2D and regression tests. Full dependency-aware Windows build still requires local verification.


### Project Fluidity — original-effect module migration (31 October 2026, development-only)
- Routed the 90 remaining original registered effect kinds into individually authored modules under `src/editor/effects`. The 11 already migrated kinds remain intact, producing 101/101 legacy source routes.
- Added specialized color LUTs, native color filter modules, alpha-aware geometry, painting/style processors, layer effects and 22 Signature FX modules, with shared mathematical primitives where appropriate.
- Added Chromium render and transparency tests; updated outdated source-location tests. The recorded Node regression suite currently passes in eight batches.
- Known limitations: 20–50ms live render requirement **not achieved** on several full-resolution CPU effects; full Tauri/Windows/GPU certification **not performed**; multiple artistic/parameter behaviors still require refinement.
- See `docs/PROJECT_FLUIDITY_LEGACY_90_2026-10-31.md` and `docs/HUELITH_221_EFFECTS_STATUS_2026-10-31.md`.

## 0.2.0 — Huelith (25 October 2026)

**Renamed the app and improved reliability.** This is the first Huelith-branded development release.

### Fixed and improved — Phase T
- **Chromatic Shift, VHS, and Digital Glitch now have distinct processors.** Chromatic Shift separates original RGB channels, VHS uses analog tracking/scanline displacement, and Digital Glitch moves pixel blocks. Removed the shared `screen`-blend overlays responsible for unintended brightening.
- Improved effect persistence across matching animation-layer tracks during playback, scrubbing, and export. Older animation files with effects on just one cel are supported through track inheritance.
- Kept existing effect names, settings, layer contents, and editable effect-stack order.

### Fixed and improved — Phase U
- Improved text and control contrast in light and dark themes, particularly inside Originals.
- Reorganized Originals editing controls and added a direct position control with mouse and keyboard adjustments.
- Preserved existing Originals, editor controls, and theme choices.

### Added and improved — Phase V
- Rebuilt **Remove Background** around more conservative automatic background detection.
- Added **Keep Subject** and **Remove Background** correction brushes, adjustable brush size, a checkerboard mask preview, and resettable mask marks.
- Corrections are retained as editable effect parameters; original raster pixels are not destructively erased.
- This is **color-based segmentation**, not machine-learning subject recognition. Complex photos can still require manual correction.

### Release and compatibility
- Updated visible application branding to **Huelith** and the release version to **0.2.0** across npm, Tauri, and Rust metadata.
- New editable documents use **`.huelith`**, while existing `.spectrum` projects and their internal legacy document identifiers remain readable. Saved Glow palette modes and named **Spectrum** effects/styles are deliberately unchanged.
- The previous application identifier is different from Huelith's new identifier; test upgrade/uninstall behavior before distributing an installer. Legacy local preference and recovery keys are retained/read for compatibility.
- Replaced `README.md` with the project owner's supplied text and refreshed the release acceptance checklist.

**Verification:** The last T–V source pass reported 190 passing Node tests and browser-level effect/mask checks. Desktop builds and true Windows GPU performance still require independent testing for this renamed release.

---

## 0.1.0 — Initial public release (then named Spectrum, October 2026)

The first public alpha already contained the following implemented **features and development work**. The details below combine the original editor and the incremental improvements through Phase S, before the Huelith rename.

### Workspace and project editing
- Tauri desktop shell built with React, TypeScript, Material UI, and Rust; custom window controls, document tabs, menus, shortcuts, and a compact translucent interface.
- Light/dark appearances and multiple visual themes (including Glass, Material, Classic, Midnight, Studio, Strawberry, Melon, Peach, Lemon, Mango, Sakura, Blossom, and Shadow).
- Canvas zoom, panning, guides/grid and checkerboard display; collapsible tool rail and inspector, history, unsaved-change prompts, autosave/recovery support, and project saving/opening.
- Non-destructive layers with visibility, locking, opacity, blending, ordering, raster/vector contents, masks and transforms. Clipboard/image paste and import of PNG, JPEG, WebP, GIF and BMP.
- Editable project files in the original `.spectrum` format, plus PNG, JPEG, WebP and SVG export. SVG export supports vector output and embedded raster content, not editable native SVG filter effects.

### Drawing, vector shapes and text
- Brush, Eraser, selection/marquee, eyedropper, move/hand, pen, line, freehand path and Bézier/node tools.
- Editable rectangles, rounded rectangles, ellipses, triangles, polygons, stars, arrows, hearts and rings, including shape transformations.
- Editable text with Focus Text editing, installed-font selection, font styling, paragraph controls, shadows, backgrounds, multiline content and transformations.
- Undo/redo and document-state tracking for supported editing operations.

### Creativity filters
- **Color and light:** Brightness, Contrast, Saturation, Hue Rotation, Grayscale, Sepia, Invert, Exposure, Highlights, Shadows, Whites, Blacks, Temperature, Tint, Vibrance, Gamma, Curves, Levels, Color Balance, Selective Color, RGB Channel Mixer, Gradient Map, Duotone and Solarize.
- **Detail and texture:** Gaussian, Box, Motion, Radial, Shock Zoom, Lens and Surface Blur; Sharpen, Unsharp Mask, High Pass, Clarity, Texture Detail, Noise Reduction, Film Grain, RGB Noise, Emboss, Edge Detection, Pixelate, Halftone, Dither and Vignette.
- **Stylization:** Posterize, Cartoon, Comic Ink, Oil Painting, Watercolor, Pencil Sketch, Ink Drawing, Neon Edges, Chromatic Split, Digital Glitch, VHS, CRT Monitor, Mosaic, Swirl, Ripple, Wave, Glass Refraction, Frosted Glass, Aurora Illumination and Radial Energy Burst.
- **Seven additional creativity styles:** Anime Cel Studio, Graphic Novel, Holographic Foil, Chromatic Silk, Pixel Poster, Ink Wash and Retro Dreamscape.

### Layer Effects and FX Studio
- Three creative libraries: **Creativity**, **Effects**, and **FX**, with effect parameters, individual on/off controls, ordering, non-destructive editing, icons/thumbnails and live previews.
- Seven main layer Effects: **Remove Background, Hyper Outline, Spectrum Glow, Shadow Forge, Backdrop, Holy Radiance and Miasma**.
- Expanded Hyper Outline with multiring/style controls; added Glow modes; extended Shadow Forge, Backdrop, Holy Radiance and Miasma controls, and background spill cleanup.
- Professional FX controls: Basic/Advanced views, user presets, reset, and temporary Before/After comparison.
- **22 signature Visual FX:** Hyper Outline, Neon Pulse, Shadow Forge, Dream Bloom, Glitch Matrix, Comic Pop, Frostbite, Ember Glow, Prism Split, Golden Hour, Aurora Flow, Electric Edge, Holographic, Retro Vision, Spectrum Burst, Plasma Veins, Nebula Bloom, Spectral Refraction, Rift Distortion, Inferno Aura, Crystal Resonance and Liquid Light.

### Originals and animation
- Ten creative Originals: **Color Sculptor, Atmosphere Lab, Light Sculptor, Material Forge, Shock Designer, Living Ink, Motion Echo, Palette Flow, Scene Cards and Time Sculptor**.
- Animation Studio with frame timelines, playback, FPS/frame-duration controls, frame duplication/reordering, scrubbing, onion skins and supported property keyframes.
- Animation export to animated PNG (APNG), sprite sheet, or ZIP of PNG frames, with the documented frame/pixel limits.

### Settings and rendering development
- Searchable Settings overlay with appearance, canvas, editing, effects, animation, storage, shortcuts and performance options.
- Native Rust CPU processing foundations with multithreading, retained image buffers, and a limited `wgpu` GPU backend for selected color operations and blur.
- CPU/GPU backend preferences and fallback/status reporting, budget profiles (Economy/Balanced/Responsive), processing caches, live effect scheduling, and performance diagnostics.
- Additional optimizations for Glow/outline-related geometry, Neon Edges, effect-stack caching, and animation-frame reuse.
- Continued corrections to live previews and fast-slider scheduling. **Not all effects use native GPU compute; heavy multi-effect stacks can still lag on some hardware.**

### Validation and remaining limitations at 0.1
- Automated Node and Chromium regression tests were introduced across editing, typography, animation, preview fidelity, complex effect stacks and native-engine integration.
- The first alpha did **not** establish a universally smooth 60 FPS image preview, complete CPU/GPU visual parity, or a certified cross-platform/native production build.
- This remains an evolving open-source editor; correctness and performance improvements continue after 0.1.

---

**Named effects are not renamed:** the *Spectrum Glow* and *Spectrum Burst* identifiers, where used, remain valid effect/style names. The old `.spectrum` extension and on-disk format are accepted for backward compatibility. These are intentional exceptions to the Huelith application rebrand.


## 0.2.0 Phase AL — Workspace polish and animation rendering
- Added editable first-class Gradient layers and the standalone Gradient Atelier transformation workspace.
- Added multi-recipe, reorderable procedural transformation stacks.
- Upgraded Cutout navigation, history, brush sizing and edge refinement.
- Expanded main canvas snapping and retained exact animation effects during frame playback.
- Implemented memory-bounded processed-cel reuse and lighter playhead navigation.
- Fixed mid-animation Gradient layer creation/deletion and stale Cutout-mask processed previews.
- Added `docs/HUELITH_PHASE_AL_WORKSPACES.md` and Phase AL regression tests.
- Known limitation: first-time processing of complex 4K effects may still cause dropped animation frames.

## 0.2.0 — Core image operations and magnetic snapping (development)
- Added real Resize Image and Resize Canvas commands, editable dimensions, and a theme-aware action workspace.
- Added Crop to Selection, Trim Transparent Pixels, Rotate, Flip, and numerical Precision Transform commands.
- Added Fill/Stroke/Clear Selection, Rasterize Layer, and layer alignment/fit actions.
- Added a Huelith-themed canvas context menu and magnetic edge/center/+ alignment guides with Alt bypass.
- Added canonical animation-wide document geometry handling and native raster/mask pixel resampling.
- Added regression coverage for coordinate geometry, gradients, cel consistency, selection pixels, and image transforms.
- See `docs/HUELITH_CORE_ACTIONS_AND_MAGNETIC_SNAPPING.md` for verified scope and limitations.

## Huelith 0.2.0 — Order 2 (AM Smart Transform)
- Precision on-canvas resize/rotation controls, movable pivot, and canvas + center snapping guides.
- Native Gradient layer transformation without flattening and track-aware animation commits.
- Color Bands control activates real pattern rendering; nine formerly invisible procedural field recipes now render on existing Gradient patterns.
- Gradient Atelier number chips removed; new pixel-level and geometry regression coverage.
- See `docs/HUELITH_AM2_SMART_TRANSFORM.md` for behavior and test limitations.

### Order 2 — Smart Transform follow-up fixes
- Changed **Ctrl+T** to select the entire active layer for on-canvas transformation, without opening a dialog.
- Moved the optional numeric Precision Transform dialog shortcut to **Ctrl+Alt+T**.
- Enabled magnetic snapping by default, and replaced cursor-coordinate scaling snaps with final-geometry snaps.
- Improved visual alignment lines and added a magnetic intersection (+) indicator.
- Confined new editing and selection gestures to the document canvas, while keeping workspace panning available.
- Stopped the Move tool from grabbing a layer without a valid hit-test.

### Professional Brush Engine & Line Art (v0.2-alpha)
- Added a dedicated Ink Pen with a continuous filled-contour renderer, variable-width strokes, pointer stabilization, taper, and pressure handling.
- Added configurable paint flow, brush spacing, and a 1–2000 px brush-size range; preserved hard-edged Pixel Pencil behavior.
- Added the Huelith Brush Atelier with theme-aware controls, actual-renderer preview, six distinct built-in brush presets, and locally saved custom presets.
- Reduced redundant live-ink work using one scheduled preview per animation frame, with one native-resolution document-history commit per stroke.
- Added regression checks for stroke continuity, interpolation, taper, pressure width, flow, and Canvas2D pixels.

### Drawing, selection, retouch and editable Cutout geometry
- Added functional Paint Bucket, Magic Wand, Freehand Lasso, Polygon Selection, Magnetic Lasso, Smudge, Blur Brush, Sharpen Brush, Dodge, Burn, Pattern Brush and Symmetry Brush.
- Added independent selection and retouch tool pickers using Huelith's theme surfaces.
- Added irregular pixel-accurate selections that constrain brush strokes and raster selection operations.
- Cutout now supports reselecting/moving drawn shapes, resizing rectangle/ellipse outlines with four handles, editing line endpoints and path nodes, and undoing those edits.
- Saved Cutout masks now optionally retain editable shapes and baseline-mask compatibility in `.huelith` documents.
- Added Canvas2D pixel tests for flood fill, magnetic edge snapping, retouching, shape geometry editing and mask undo.

### Cutout editable controls and compilation corrections
- Fixed seven TypeScript issues involving the selected layer prop, optional gesture positions, ES2022 array history, mouse/pointer coordinates, refs and mutable effect stacks.
- Displayed and activated editable Cutout grips immediately after committing geometric strokes.
- Added distinct Bézier endpoint and tangent-control dots, visible at different zoom levels, including on reopened editable masks.
- Added native Chromium grip-rendering tests and source-level regression tests.


## v0.2-alpha — Layer Timeline, Exposures and Playback
- Added an editable per-layer animation exposure sheet with selective held cels, frame annotations, and batch editing.
- Added in/out playback regions, ping-pong and one-shot playback with duration-aware timing.
- Added idle-time preload of nearby frame source images and viewport-windowed cel rendering.
- Preserved layer-global FX and native Gradient-layer behavior throughout frame navigation and export.
- Added tests for project persistence, undo/redo, multi-frame operations, holds, and playback timing.

## 0.2-alpha — Meme Creator & desktop workspace refinements
- Added nine non-destructive meme layouts with editable caption, layout and optional comparison-image layers.
- Added a Huelith-specific Meme Creator interface with live preview, font and outline controls and draggable caption positioning.
- Added Edit menu and context menu commands for meme creation and export shortcuts for PNG/JPEG/WebP.
- Modernized desktop surface depth and theme-specific contrast across 13 workspace identities, including a Sakura light/dark palette and distinct theme emblems.
- Enabled outside-canvas hit testing exclusively for existing selected-layer transform handles.
- Corrected the Animation Studio idle-preload timer TypeScript branch and preserved original v0.2-alpha scope.

## v0.2-alpha — Expanded Creativity
- Added 120 independent operations across eight creative families with native non-destructive Canvas2D rendering and dedicated visual icons.
- Added searchable Creativity category navigation, favorite operations and recent filters.
- Corrected unexpected brightness and alpha loss in Gaussian, Box, Motion, Radial, Lens and Surface Blur, and transparent border artifacts in Glass and Frosted Glass.
- Added Chromium pixel-identity and color-preservation regression coverage.

### Project Fluidity — 2026-10-30 (development pass)
- Removed Huelith Studio's redundant Effects and FX tabs, routing them to Layer Effects and Signature FX apps in the Studio hub.
- Wired 11 original effects to dedicated `src/editor/effects/` implementations, with pixel-level reference and alpha tests.
- Added optional full-resolution WebGL2 spatial blur kernels plus a CPU fallback, visible-alpha ROI and reusable immutable Gaussian stages.
- Improved direct CPU performance in representative blur benchmarks. The 20–50 ms universal target remains outstanding; GPU/WebView2 runtime validation is still required.

### Unreleased v0.3-alpha — Stage B (2026-11-02)

- Unified newly created image, animation and video project files under the `.huelith` extension; video documents remain explicitly typed within the project JSON. Existing image/animation formats are unchanged.
- Introduced a Windows-only Rust Media Foundation foundation for native video probing, first-frame decoding, and H.264/MP4 export without an FFmpeg dependency.
- Added a diagnostic MP4 test-pattern export and a video-only native transcode path to the Video Editor shell.
- Added bounded, file-backed RGBA sequence encoding as the backend seam for upcoming Animation Studio export.
- Added atomic MP4 export staging, frame/dimension limits, overwrite protection, and clear platform/codec errors.
- Preserved the image editor effect library and continuous slider preview implementation unchanged.
- Windows native build and runtime verification remain pending; this milestone is **not yet production-certified**.

### Round 25 — Canvas2D timeline throughput (20 November 2026)
- Eliminated redundant full-resolution source-frame copies for eligible gameplay footage in the Canvas2D preview.
- Enabled the direct path when the output preview resolution differs from media metadata and when all effects are disabled, preserving the accurate compositing path for authored edits.
- Retained a private, cleared offscreen root composition buffer across playback frames to reduce per-frame allocations while preventing incomplete-frame flicker.
- Kept plain single-source playback on Canvas2D rather than launching WebGPU shader initialization in the background.
- Removed a duplicate decoder lookahead call from live Canvas2D composition without altering standalone frame rendering.
- Added real source/clip/direct-path tests, copy-only benchmark and Windows verification instructions (`VIDEO_CANVAS2D_ROUND25_CHECKPOINT.md`).
