# Huelith v0.3-alpha video workflow checkpoint

## Export and playback

Automatic MP4 export uses Media Foundation with the same D3D11 device for supported source decoders, compositing, and the NV12 encoder surface. It keeps the existing native and compatible render paths for other compositions. The bitrate tools give gameplay starting points and estimate the size from the selected duration, requested video bitrate, AAC, and container overhead.

Hyper Outline and Vignette now have native processors, so a supported title or full-frame clip with either effect no longer sends the whole export through WebView. Cropped, resized, or chroma-keyed footage with these effects keeps the compatible path to preserve the effect's placement. Technical diagnostics in the export window show which renderer is running. Output FPS measures rendering throughput, not the frame rate in the saved movie; effect complexity and encoder support still affect it.

| Qualification on the RTX 3060 | Finalized output | Completed frames per second |
| --- | --- | ---: |
| Automatic, edited six-second excerpt | 360 frames at 1920 × 1080, 60 fps | 141.07 |
| Automatic, full gameplay edit during a Windows build | 80,371 frames in 4:01, 1920 × 1080, 60 fps, H.264 and AAC | 333.12 |
| Full gameplay edit, D3D11 benchmark before the final build | 80,371 frames in 3:05 | 433.43 |

The Automatic full export occupied **1,468,433,297 bytes** for **22:19**. The 8.7 Mb/s video setting yielded an actual combined bitrate of about 8.77 Mb/s. The benchmark used a separate copy of the gameplay edit with its title track enabled. The original checksum matched during the render phase. A later saved revision appeared in the original location and was preserved.

The desktop Full-resolution check played across a filtered, zoomed cut, an animated title, and a return to plain footage. A cold entry to the filtered section skipped frames in this fixture. The rebuilt desktop app then reopened the saved 108-track project and played from about 22 to 34 seconds at Full resolution. Monitor samples recorded 60.0 fps, 1 ms p95 frame processing, zero skipped frames, and zero audio underruns across the picture-in-picture section and the cut back to a single picture. The steady playback result applies to these sections and this device. Complex CPU effects and cold source seeks can still limit playback.

## Workflow changes

| Round | Integrated changes and verification |
| --- | --- |
| 26 | Track creation, reorder, duplicate, rename, resize, collapse, locks, grouping and viewport-aware clip cards. An actual Canvas2D composition test with 105 tracks checks the reopened order and overlapping pixels. |
| 27 | Scoped offline English and Dutch captions, review flags, cue looping, corrections, split and merge, and subtitle files. The bundled speech runtime recognized both test recordings. The desktop English-track workflow generated editable cues. Scoped track jobs now end at the end of the selected audio. |
| 28 | Keyframe copying, Bézier-preserving paste, transform pivots and motion paths, and editable motion presets in the existing keyframe tools. Highlights on caption cues can reuse a GPU text raster until the selected word changes. |
| 29 | Track gain and pan curves, independent linked sound and picture trims, and ducking derived from measured source peaks. Preview and export use the same authored gain layers. Long sources are limited by the resolution of their stored waveform analysis. |
| 30 | Media bin drops and multiselect, missing-media review, proxy removal, and portable collections with a file manifest. Optional recording preparation and proxy creation use FFmpeg and ffprobe on PATH. Native MP4 delivery uses Media Foundation. |
| 31 | The main and advanced export dialogs accept marked and contiguous selection ranges. The desktop exported a six-second span as exactly 360 video frames, AAC, and 5,508,197 bytes. Native tests exercise contiguous PCM and export cancellation. PNG delivery validates completed frames before resuming. |
| 32 | Offline Publishing drafts use the current sequence, entered brief, visible captions and named markers. English and Dutch text, individual copy, TXT and JSON save, and validation run locally. A native JSON save retained an edited title after regenerating the description. [YouTube video settings](https://support.google.com/youtube/answer/57404) and [chapter requirements](https://support.google.com/youtube/answer/9884579) inform the length and timing checks. |
| 33 | Added integrated workflow tests, source checkpoint, Windows verification script, and packaged application smoke tests. |

The catalog audit exercised the shipped effect processors and regenerated their reference cards. The visual comparison covered sampled cards and exported frames. A 6-second comparison between the prior native path and the D3D11 export decoded to identical stereo PCM samples. Listening acceptance for the separate narration, music, and gameplay tracks remains open.

The vertical test rendered a 36-second 1080 × 1920 edit with titles, captions, picture-in-picture, and mixed audio. ffprobe counted 2,160 frames at 60 fps and an AAC stream in 40.12 MB. This mixed fixture finished at 40.97 export fps while the Windows build was running.

## Windows verification

The source gate passed 1,253 editor tests with seven skips, and all 1,060 TS/TSX source files passed syntax checks. The native Windows run passed all 82 tests, including the hardware tests. The final production build generated both Windows x64 installers.

Use `scripts/verify-video-workflow.ps1` from a source checkout to run the TypeScript, editor, and Rust checks. The optional project parameter renders a range through the production native plan in Automatic mode. The script checks the original project hash and can use ffprobe to verify the finalized codec, frame count, cadence, dimensions and audio stream. Use `-Codec hevc` to test HEVC instead of the default H.264.

```powershell
pwsh -File scripts/verify-video-workflow.ps1 -Project 'D:/Projects/Episode.huelith' -Start 13 -Seconds 6 -VideoMbps 8.7
```

Clean-machine installer upgrade and file association checks remain open, along with the longer episode and effects-heavy AMV release scenarios. This checkpoint used an isolated WebView2 profile and installed-layout executable resources on the development machine, with system-only PATH for the desktop run. The source ZIP is the integrated Round 33 checkpoint, with per-round entries here and in the changelog. Separate intermediate round archives remain outstanding.

## Editor and delivery follow-up

- **MP4 verification** uses the display aperture that Windows actually reports, not a guessed padding tolerance. A file can contain 1920 × 1088 coded pixels while correctly displaying 1920 × 1080. The encoder still writes the same frames. If verification fails after publication, use **Retry verification** in the export overlay or Jobs; it reopens the existing file without encoding again.
- **Effect variations:** click an effect in the library to open its own looks. Click or drag **Default** for the original settings, or choose one of the 21 region/parameter treatments. Looks stay editable and save their settings on the clip. The demo images are rendered locally for the open family. Run `node scripts/audit-effect-variants.cjs` to check the complete catalog for invalid or visually indistinguishable looks.
- **Short-form canvas:** use the aspect button next to the monitor controls to choose a format or enter custom even dimensions. Changing the aspect ratio automatically center-crops centered footage and stills with default framing to fill the canvas without stretching. Titles, stickers, locked tracks, and manually framed clips keep their settings. Use **Framing → Fit** to keep an entire shot visible, or return to **Original** to undo automatic fills. **Create 9:16 short from range** copies the marked or selected span to a separate sequence; **Create 9:16 short copy** duplicates the whole sequence. Review the framing and safe-area guide before export; guides are not rendered into the MP4.
- **Retimed audio:** **Maintain pitch** uses a transient-aware full mix. **Gameplay Accents** is optional on forward-retimed clips and keeps a selection of real impacts at their mapped times; it is not speech isolation or a promise to retain every sound at extreme speeds.
- **Publishing SEO:** selected ranges, visible title overlays, captions, and markers feed local keyword suggestions and editable copy for YouTube, Shorts, TikTok, and Reels. No search-volume or ranking claims are made, and nothing uploads automatically.
