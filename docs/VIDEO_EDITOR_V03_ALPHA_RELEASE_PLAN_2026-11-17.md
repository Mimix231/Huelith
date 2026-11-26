# Huelith Video Editor: v0.3-alpha release plan

Planning checkpoint: 17 November 2026. This document proposes the next work;
it does not certify the milestones below as implemented or release-qualified.

## Release goal

A creator can finish a gameplay episode, an AMV and a vertical short: import,
organize, edit picture and sound, animate, add readable titles/captions, save,
reopen and deliver a correct video. Their original media stays untouched.

Build on the existing editor and its current design. Keep `.huelith`
compatibility, the OC artwork, independent effect files, authored projects,
keyboard editing, snapping and Clear In/Out. Preserve working image/animation
behavior and all unrelated local changes. Do not start a replacement editor.

## Current evidence and gaps

- Keyframes, a Bezier graph, masks, precision trims, proxies, captions,
  audio processing, relinking, checkpoints and recovery already have code.
  Audit their complete workflows before adding a second implementation.
- The rendering pass measured 59.8-60.0/60 fps in Full WebGPU preview on the
  reference RTX 3060. Its real six-second 1080p60 export improved from 7.23 to
  36.29 fps. These measurements do not certify every effect stack or an
  hours-long export. See `VIDEO_ENGINE_IMPLEMENTATION_2026-11-17.md`.
- Native export supports a subset of operations; other supported scenes use
  the compatibility frame stream. Reference processing is useful coverage,
  not proof that every effect has a GPU implementation.
- `VideoExportDialog.tsx` offers WebM, while `export-timeline.ts` currently
  accepts only MP4 and WAV. PNG/resume-related types and delivery plumbing also
  exist without a working video PNG-sequence route in that exporter.
- `precision-edit.ts` currently requires unlinking companion clips before
  certain roll/slip/slide operations. This is a concrete editing workflow gap.
- Historical checkpoints describe different renderer states and catalog
  counts. Generate a current inventory instead of treating old counts as proof.
- The recent full JavaScript run reported five failures across migration
  cleanup, Cutout packaging/controls and native-bridge mocks. Recheck and repair
  the actual failures before release; do not weaken safety assertions merely
  to make the gate green.

## Implementation batches

The order is deliberate: close rendering/export gaps, finish everyday editing,
then qualify the finished application. Each batch includes implementation and
its focused checks. Final visual polish follows functioning controls.

### 1. Release blockers and an accurate feature inventory

Repair the failing release checks and reconcile renderer capability reports,
visible controls, supported formats and current documentation. Inspect the
automatic cleanup manifest so development/build commands cannot delete active
processors before their replacements are verified. Record a recoverable
checkpoint of the current authored work.

**Done when:** the current source/native checks pass, every advertised feature
has an identified working path, and cleanup preserves referenced sources.

### 2. Effect, filter, style and FX fidelity

Review every shipped operation on real footage, a transparent overlay and a
title. Check neutral/minimum/intermediate/maximum values, every control, stack
order, masks, keyframes, disable/re-enable and save/reopen. Correct processors
whose appearance does not match their cards: Electric Edge must follow image
contours with its glow, and temporal trails must use actual prior frames.

Produce OC preview cards with the same processing code used by the timeline.
Use short hover previews for temporal effects and transitions. Preserve the
existing artwork and one-effect-per-file structure. A changed pixel or a new
file alone is not artistic acceptance.

**Done when:** every release-visible effect is reviewed and its preview and
export agree at sampled timestamps, including a mixed multi-effect stack.

### 3. Smooth playback, seeking and heavy-section caching

Finish first-use preparation, cut lookahead and cache invalidation. Extend GPU
passes for measured expensive, commonly used blur/glow/edge/distortion stacks.
Add controlled background caching for heavier sections, with visible cache
state, cancellation, a storage budget and invalidation after edits. Strengthen
proxy handling; exports must resolve original media.

Keep slider jobs latest-wins and bounded. Auto quality should make a sensible
choice using GPU eligibility; Full must retain the selected dimensions. Report
presentation rate, source cadence and dropped frames accurately. Correct timing
for mixed, fractional and variable source frame rates.

**Done when:** the declared reference PC sustains project cadence for the
1080p60 common-edit fixture, repeated seeks/cuts do not restart audio repeatedly,
and heavier cached sections play correctly without unbounded memory growth.

### 4. Finish the export workflow

Verify MP4/H.264/AAC and WAV through the real export dialog, including ranges,
multiple sequences, gain automation, audio stems, captions and credits. Finish
PNG sequences, including alpha and safe resume. Resolve WebM as an explicit
release-scope decision: implement and qualify its full path, or clearly make
it unavailable until its backend ships. Do not leave an apparently usable
format that fails only after choosing a destination.

Add preflight for missing media, fonts, operations, codecs and writable output
locations. Preserve cancellation and atomic publication. Check the completed
file's duration, frame count, frame rate, dimensions and sound. Do not promise
MP4 resume or transparency without a supported implementation.

**Done when:** every selectable export option produces its advertised output,
with actionable errors before expensive work and no misleading success state.

### 5. Linked, frame-accurate timeline editing

Complete linked-audio-aware roll/slip/slide and ripple editing. Preserve track
locks, sync locks, source handles and grouped selections. Polish trim handles,
multi-clip moves, insert/overwrite, drag ghosts, target highlighting and edge
autoscroll. Maintain exact frame stepping and predictable magnet snapping to
clips, cuts, markers and keyframes at every zoom level.

**Done when:** users can tighten a dialogue/gameplay edit without manually
unlinking and repairing sound; one drag is one undo step. Ctrl+B, Space,
timeline zoom, I/O marking and Clear In/Out continue to work.

### 6. Finish the animation and keyframe workflow

Build on the current property diamonds, lanes and graph. Make selection,
multi-key movement, copy/paste, frame nudging, easing presets, Bezier handles and
numeric timing consistent across supported properties. Make auto-key explicit;
ordinary edits must not accidentally create animation. Cover position, scale,
rotation, opacity and every effect/audio/mask property advertised as animatable.

**Done when:** the same animation survives split, trim, duplication, retiming,
undo/redo and reopening, with matching exported motion and easing.

### 7. Complete composition and inspector tools

Finish preview transform handles, alignment guides and an editable anchor/pivot.
Keep crop/fit/fill, aspect locks, flip, opacity and blend modes coherent with
numeric controls. Complete mask feather/rotation/keyframes and the export paths
for adjustment layers and nested sequences. Make active clip/effect selection
obvious in the inspector.

**Done when:** an animated picture-in-picture composition with a feathered mask,
adjustment clip and title renders correctly, reopens intact and remains editable.

### 8. Complete the audio editing experience

Finish gain/fade automation, useful meters, loudness normalization, ducking,
voice-processing controls and clipping feedback. Keep waveforms aligned through
trim, split, zoom and speed changes. Verify music/source audio synchronization
after seeks, loops and edits, including speed changes and pitch behavior.

Use the real recorded-music library. Check preview/import/download behavior,
source and license metadata, required attribution and exported credits. Handle
offline/unavailable sources clearly rather than substituting generated music.

**Done when:** a voice-plus-gameplay-plus-music edit plays continuously and its
export contains the same timing, fades, levels and channel routing. Listen to
the result; an AAC stream listed in file metadata is insufficient proof.

### 9. Finish titles and captions as editing workflows

Complete caption review, word timing, split/merge, search/replace, batch styling
and readable animated highlighting. Verify local transcription, model availability
and cancellation. Preserve SRT/VTT import/export and editable text templates.
Check multiline wrapping, installed fonts, fallback glyphs, Unicode, strokes
and native preview/export text layout. Provide safe guides for vertical work.

**Done when:** a captioned vertical short and a long dialogue section retain
their text, timing, styles and font choices after reopening and exporting.

### 10. Project recovery and portable media

Harden atomic saves, autosave, recovery, named checkpoints and schema migrations.
Finish Collect Project/portable-copy behavior, relative references, batch relink,
missing-media review and safe source replacement. Preserve original files,
custom stickers/GIF timing, grading assets and credit metadata. Test large
recordings and unusual filenames without loading complete videos into RAM.
Distinguish required resource safeguards from avoidable import limits. Fonts should
retain references and useful missing-font warnings; do not silently redistribute
installed font files. Keep proxy/cache files distinct from required source media.

**Done when:** the project can be restored after an interrupted session, moved
to another location, reopened offline and exported without losing edits.

### 11. A coherent, accessible finished interface

Polish the current OC-based design across library, monitor, inspector, timeline
and dialogs. Keep each tab's purpose clear. Finish search, favorites, recents,
presets, empty/error states, shortcut discovery and concise first-run guidance.
Check keyboard focus, reduced motion, theme contrast, scaling and small windows.
Animation should never move a drag target or delay a timeline gesture.

**Done when:** a new user can import, cut, add text/music and export without
hunting through unrelated tabs, clipped controls or unexplained disabled tools.

### 12. Packaged Windows release qualification

Run the full release gate and real editor scenarios from the packaged app.
Test installers in an isolated clean Windows environment without assuming the
developer's Node/Rust/Python/FFmpeg/PATH setup. Bundle required redistributable
resources with their notices, or state optional capabilities before use.
Verify offline assets, installer upgrade/file associations and preservation of
user projects/settings. Smoke-test image and animation editors as well.

**Done when:** a release candidate passes the scenarios below, all remaining
limits are documented, and its exact executable/installer hashes and evidence
are recorded. A dev-server screenshot is not installer acceptance.

## Release-candidate scenarios

| Scenario | Required proof |
| --- | --- |
| 45-60 minute gameplay episode | Multiple source cuts, music, titles, gain edits, repeated seeking, bounded memory, save/reopen and a complete synchronized export. |
| 60-90 second AMV | Layered footage, animated transforms, masks, speed changes, transitions, temporal FX and matching sampled preview/export frames. |
| 20-40 second vertical short | Crop/reframe, styled captions, word timing, safe areas, music fades and correct vertical export. |
| Recovery/relocation | Interrupt a disposable project session, recover it, relocate its media, relink/collect it and produce the same edited result. |
| Packaged application | Clean start/install, offline workflows, required resources, existing-project compatibility and image/animation smoke checks. |

For each scenario retain the project, settings, output, frame/audio comparisons,
performance measurements and native screenshots. Use known click/flash material
to check sync at the beginning, middle and end. Measure startup/seek latency
separately from steady playback and completed export throughput. Qualify 4K and
lower-spec devices separately; do not extend the 1080p60 result without evidence.

## Scope after v0.3-alpha

Deeper shared-texture GPU decode/encode work, optical-flow interpolation,
generative AI features, cloud collaboration, extensive HDR/wide-gamut delivery,
and another large expansion of effect/template counts can follow the alpha.
The immediate release priority is finishing and qualifying the tools people
can already see, plus the concrete workflow gaps above.
