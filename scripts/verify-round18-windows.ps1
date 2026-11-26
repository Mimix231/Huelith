# Huelith Round 18: run from the project root in PowerShell on Windows.
# This script validates both codec paths at build time. A real HEVC MP4
# export must still be checked on this machine: codec support is OS/GPU-specific.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Check-ExitCode([string]$Step) {
    if ($LASTEXITCODE -ne 0) { throw "$Step failed (exit code $LASTEXITCODE)" }
}

Write-Host 'Round 18 | Installing project dependencies'
npm ci
Check-ExitCode 'npm ci'

Write-Host 'Round 18 | TypeScript full-project check'
npm run check
Check-ExitCode 'npm run check'

Write-Host 'Round 18 | Codec, bitrate and video regressions'
npm run test:round18
Check-ExitCode 'npm run test:round18'

Write-Host 'Round 18 | Compiling native Windows Media Foundation integration'
cargo check --manifest-path .\src-tauri\Cargo.toml --lib
Check-ExitCode 'cargo check'

Write-Host 'Round 18 | Rust codec serialization and bitrate validation'
cargo test --manifest-path .\src-tauri\Cargo.toml --lib video_codecs_validate_and_legacy_streams_default_to_h264
Check-ExitCode 'Rust codec compatibility test'
cargo test --manifest-path .\src-tauri\Cargo.toml --lib requested_custom_video_bitrates_reach_native_validation
Check-ExitCode 'Rust bitrate validation test'

Write-Host 'Checks passed. Next, make 10-second test exports using both H.264 and HEVC and inspect the codec, visual quality and file size.'
