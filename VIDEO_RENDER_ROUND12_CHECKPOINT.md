# Huelith Round 12 — Color Emoji and Unicode Typography

**Base:** `Huelith_Dev_Round11_Typography_2026-11-18.zip` (Dev 6 + Round 11).

## Compiler errors corrected

- `src/editor/fonts.ts` — TS2358: `invoke<unknown>` plus `normalizeNativeFontBytes` handle `ArrayBuffer`, typed arrays, and the JSON number-array returned by Tauri for Rust `Vec<u8>`. Rejects invalid data. This resolves a real runtime representation issue, not just the TypeScript diagnostic.
- `src-tauri/src/media/native_timeline.rs` — E0382 moved `String`: `lines.push(std::mem::take(&mut line))` maintains ownership during word wrapping without redundant string cloning.

## Round 12 functionality

- `src/editor/emoji.ts` segments Unicode grapheme clusters using `Intl.Segmenter`: keycaps, regional flags, skin tones, joined family and profession emojis remain intact during reveal animations.
- `src/editor/video/text-renderer.ts` uses grapheme-based letter spacing/reveal and chooses an explicit system colour-glyph font stack only when text contains emojis.
- `src/editor/fonts.ts` retains the exact installed custom font stack for ordinary text, adding `fontEmojiCssFamily` for mixed content.
- Image Editor text rendering and measurement and Video Focus Text controls use the emoji-aware font stack.
- Native title text containing emoji uses the new `src-tauri/src/media/native_timeline/emoji_text.rs`, built around COSMIC Text 0.19 and its Swash color glyph rasterizer. Normal titles remain on the original `fontdue` path.
- The new renderer caches shaped color glyph textures under a bounded 24 MiB budget and checks that the selected font family actually exists. Its glyph fallback can use the installed Windows emoji font rather than relying on monochrome alpha-only bitmaps.
- Media Foundation encoding, audio mixing, and the export scheduler remain unchanged.

## Check commands

```
npm run test:round12
npm run build
.\scripts\verify-round12-windows.ps1
```

## Verification boundary

Node regressions and focused TypeScript typechecks are executable in the task environment. **Cargo and Windows Media Foundation are not installed here.** Do not regard Windows native emoji rasterization or 50–70 FPS preservation as verified until `cargo check`, a real MP4 with complex emojis, and on-device throughput tests pass. System colour glyphs require suitable installed fonts (such as Segoe UI Emoji). The archive still contains the original `src-tauri/Cargo.lock`; the newly declared `cosmic-text` dependency means the first online `cargo check` will update that lockfile. Commit the generated lockfile before using `cargo --locked` or creating a release. A wider editor runtime test here also could not start because `@napi-rs/canvas` is not installed.

## Next

Round 13 — Music Studio Foundation: fourth editor, separate MIDI/project format, arrangement and transport, building toward SF2 soundfont synthesis.
