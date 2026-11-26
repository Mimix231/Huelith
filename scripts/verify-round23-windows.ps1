$ErrorActionPreference = 'Stop'
Set-Location (Resolve-Path (Join-Path $PSScriptRoot '..'))
Write-Host 'Huelith Round 23 — Audio Recording, Sampling and Waveforms' -ForegroundColor Cyan
if (-not (Test-Path 'node_modules')) { throw 'Install dependencies first: npm ci' }

npm run check
if ($LASTEXITCODE -ne 0) { throw 'Dependency-aware TypeScript check failed.' }

npm run test:round23
if ($LASTEXITCODE -ne 0) { throw 'Round 23 automated regression tests failed.' }

npm run build
if ($LASTEXITCODE -ne 0) { throw 'Web UI production build failed.' }

if (Get-Command cargo -ErrorAction SilentlyContinue) {
  cargo test --manifest-path src-tauri/Cargo.toml --lib music_project_saves_atomically_and_reopens_without_format_rejection
  if ($LASTEXITCODE -ne 0) { throw 'Native project persistence test failed.' }
} else {
  Write-Warning 'Cargo unavailable; run the native project test on a machine with Rust installed.'
}

Write-Host 'Automated checks passed. Manual Windows/WebView2 audio hardware acceptance remains:' -ForegroundColor Green
Write-Host '1. Import a WAV (plus MP3 or FLAC if codecs are available), add an Audio track, and see a trimmed waveform.'
Write-Host '2. Play audio-only, then MIDI+SF2+audio; exercise mute, solo, pan, faders, inserts, buses, and master processing.'
Write-Host '3. Move, trim, split within a fade, and fade both sides; listen at boundaries for clicks or duplicated/omitted audio.'
Write-Host '4. Record microphone / default audio input TWO times in one studio session. Grant permission if asked.'
Write-Host '5. Save .huelith; close and reopen it. Verify clip IDs, waveforms, transport and recorded WAV survive.'
Write-Host '6. Relink to a shorter file than the latest trim boundary. Confirm it is rejected and the original clip remains usable.'
Write-Host '7. Freeze an SF2 track with volume/pan/send automation to audio. Compare and unfreeze; original MIDI should return.'
Write-Host '8. Export audio-only WAV and mixed MIDI/audio 16-bit and 24-bit WAV. Listen and check duration/sync/fades.'
Write-Host '9. Test 1366x768 and 1920x1080, keyboard navigation, panel resizing and Windows reduced-motion.'
Write-Host '10. Confirm video preview, H.264/HEVC export and the Round 21 flicker/startup fixes remain unaffected.'
Write-Host 'Important: local/cache:// audio assets are not embedded inside a .huelith file. Export/relink media when moving computers.' -ForegroundColor Yellow
Write-Host 'Limitations: one PCM microphone input; no multichannel time stretching; 8-minute offline export limit.' -ForegroundColor Yellow
