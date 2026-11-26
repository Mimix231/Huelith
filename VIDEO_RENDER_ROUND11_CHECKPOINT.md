# Huelith Dev 6 — Round 11: Exact Installed Typography

**Source of truth:** `Huelith[Dev](6).zip`, not the older Round 10 ZIP. This is a development checkpoint, not a release certification.

## Why this round exists

The editor listed Windows fonts but depended on implicit browser lookup; the Rust native renderer used a fontdb query containing `SansSerif`, meaning an unavailable custom family could be rendered as a generic face. That affected Minecraft and other installed typefaces.

## Implemented

1. Native `font_catalog` resolves a family name or PostScript name against actual installed font faces. It selects a real weight/style and refuses unknown families instead of substituting a generic one.
2. `load_system_font` sends requested font data over binary Tauri IPC. WebView2 registers the bytes as a `FontFace` under a stable Huelith alias and uses it for Canvas2D and GPU-cached overlays.
3. `refresh_system_fonts` permits users to refresh Windows font discovery after installing new fonts.
4. Font requests are deduplicated by family, weight, italic flag; unsuccessful requests are cached until the picker refreshes. No font IPC or rasterization is required on every video frame.
5. Image editor Focus Text, Canvas text rendering and live previews use the registered typeface; the Focus Text Apply action waits for a successful font load.
6. Video title editor, clip inspector, timeline preview, GPU overlay texture cache and browser-compatible export resolve the selected font. Video export preloads exact fonts before the encoder begins.
7. Native video title layout now computes kerning and wraps long paragraphs at word boundaries, while retaining text reveal, size constraints, and existing effects.
8. Missing/unreadable/unsupported collection faces display a real warning, rather than claiming that a generic fallback represents the requested font.

## Files

- `src-tauri/src/font_catalog.rs` **new**
- `src-tauri/src/lib.rs` installed-font commands
- `src-tauri/src/media/native_timeline.rs` strict face resolution and measured title layout
- `src/editor/fonts.ts` FontFace registry, CSS aliases, cache and errors
- `src/editor/typography.ts`, `src/editor/render.ts` main image editor text
- `src/editor/video/text-renderer.ts`, `src/editor/video/text-fonts.ts` **new**
- `src/editor/video/hybrid-timeline-export.ts`, `src/editor/video/gpu/overlay-raster.ts` title export parity
- `src/components/FontPicker.tsx`, `src/components/FocusTextEditor.tsx`, `src/components/Canvas.tsx`
- `src/components/VideoFocusTextEditor.tsx`, `src/components/VideoClipControls.tsx`, `src/components/VideoWorkspace.tsx`, `src/components/VideoPreviewCanvas.tsx`
- `src/styles/typography.css`, `src/components/VideoFocusTextEditor.css`
- `tests/video-round11-typography.test.cjs` **new**; prior test mocks extended for intentional font dependency
- `scripts/verify-round11-windows.ps1` **new**

## How to verify on Windows

1. Extract the ZIP to a new folder. Do not overwrite your known-working Dev 6 folder.
2. Run `npm ci` if needed, followed by `./scripts/verify-round11-windows.ps1` from PowerShell.
3. Install your Minecraft font, restart Huelith (or refresh the font picker), and choose the **actual displayed family name**.
4. Type `Minecraft AVATAR WAVE`, set font size/weight, and verify the shape in Focus Text and the image canvas.
5. In Video Editor, add a title with that same font, save the project, reopen, scrub through the title, and export a 1080p MP4. Compare the native output with the editor preview.
6. Select a clearly nonexistent family via a saved test project. Huelith must report that the font is missing, not silently substitute a generic font.
7. Check titles during high-FPS export; exact-face loading occurs per font/style, not per frame.

## Testing completed in this environment

- `npm run test:video-round10`: 154/154 tests passed.
- `node --test tests/video-round11-typography.test.cjs tests/typography.test.cjs`: 17/17 tests passed.
- `node scripts/validate-source.cjs`: full source syntax validation passed.
- `npm run check`: blocked by missing npm dependencies in this environment (React, MUI, Tauri); this is **not** a successful whole-project typecheck.
- Rust native compilation and Windows WebView2 font pixels: **not verified here**, since Cargo and the Windows runtime aren't available.

## Scope boundary / what is NOT finished

- Color emoji, grapheme-cluster shaping and multicolor glyphs remain **Round 12**. The existing native renderer still rasterizes ordinary outline glyphs with fontdue. This Round 11 does not claim full HarfBuzz/COSMIC Text parity or correct emoji exports.
- Some multi-face TTC collections with nonzero face index cannot be explicitly loaded by the current browser FontFace API. Rather than render the wrong face, the editor reports that limitation. Native fontdue can still access indexed faces.
- Fonts are installed locally; this checkpoint does **not** embed third-party fonts into `.huelith` project files, so projects opened on other PCs will need their corresponding fonts installed.
- Music Studio remains planned for Rounds 13–17, and is not implemented in this checkpoint.
- The measured 50–70 export FPS from the user's later Dev 6 source is not independently re-benchmarked here. We have deliberately avoided changing the video encoder and GPU source paths.

## Next

**Round 12 — Color emoji rendering:** Unicode grapheme shaping, emoji color glyphs in both preview and native MP4, source-agnostic emoji caching, and text/emoji parity tests.
