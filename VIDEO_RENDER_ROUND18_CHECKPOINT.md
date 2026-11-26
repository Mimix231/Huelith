# Huelith Round 18 — AVC/HEVC MP4 export and per-codec bitrate controls

Date: November 18, 2026
Baseline: `Huelith_Dev_Round17_Music_Video_Integration_2026-11-18.zip`

## Implemented

- Main Video Editor export overlay now offers **H.264 / AVC** and **H.265 / HEVC** MP4.
- Secondary quick/advanced export dialog also exposes the codec choice and bitrate control.
- Each codec retains its own bitrate selection while the dialog is open; switching codecs does not overwrite the other's rate.
- Fixed preset choices in **megabits per second (Mb/s)**: **2, 3, 4, 5, 6, 8, 10, 12, 14, 15, 16, 18, 20, 22, 24, 28, 30, 34, 35, 40, 45, 50, 60, 70, 75, 80, 90, and 100 Mb/s**.
- Custom numeric bitrate: **0.5 to 100 Mb/s**, decimals permitted, validated on TypeScript and Rust sides.
- Shows a *bitrate-budget estimate*, including optional AAC overhead, next to the encoding settings. This is not a measured or guaranteed size.
- Carries the `codec` through `VideoExportSettings` -> delivery plan -> native or browser-frame encoding -> Rust `StreamConfig` -> Media Foundation sink writer.
- Rust uses `MFVideoFormat_H264` or `MFVideoFormat_HEVC`, and passes the bitrate through `MF_MT_AVG_BITRATE` for either one.
- HEVC requests use Windows NV12 input by default, plus HEVC Main 4:2:0 8-bit profile, and fail with a descriptive error if the encoder/input is unavailable. No silent H.264 substitution.
- Backward compatibility: Native export sessions without `codec` default to H.264, preserving previous API callers and tests.
- The accelerated compositor and native video effects remain untouched.

## Example 22-minute bitrate budgets (video + 192 kb/s audio)

| Target video rate | Approx size |
|---|---:|
| 6 Mb/s | 1.02 GB |
| 8 Mb/s | 1.35 GB |
| 12 Mb/s | 2.01 GB |
| 18 Mb/s | 3.00 GB |
| 35 Mb/s | 5.81 GB |

*GB/MB use decimal units (1 GB=1000 MB); container overhead and encoder decisions change the actual result.* A lower bitrate can degrade gameplay footage, especially moving foliage, text, and high-motion sequences. HEVC may look better than H.264 at the same average bitrate, but cannot be guaranteed for every content type/encoder.

## Tests

- `npm run test:round18` includes codec/size calculation tests, export UI queue interaction tests, and video regression tests.
- `node scripts/validate-source.cjs` validates TypeScript/TSX syntax.
- `tsc --noEmit --strict --target ES2022 --module ESNext --skipLibCheck src/editor/video/encoding-options.ts` checks pure encoding helper types.
- `scripts/verify-round18-windows.ps1` performs dependency-backed TypeScript and native Cargo verification on Windows.

## Remaining Windows checks

The current environment does **not** have Cargo or the complete npm dependency set. The HEVC code is source-complete, but an actual Windows Media Foundation HEVC export, including codec support, size, A/V sync, 60 FPS and playback, **has not been run or certified** here. Test the same short clip at H.264/12 and HEVC/8 (or your preferred rates) before trusting long outputs. HEVC output can require suitable Windows codecs/extensions and hardware/driver support.
