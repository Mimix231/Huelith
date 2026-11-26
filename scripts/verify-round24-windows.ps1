$ErrorActionPreference = 'Stop'
Set-Location (Resolve-Path (Join-Path $PSScriptRoot '..'))
Write-Host 'Huelith Round 24 — Creative Suite Reliability & Integration' -ForegroundColor Cyan
if (-not (Test-Path 'node_modules')) { throw 'Install dependencies first: npm ci' }

npm run check
if ($LASTEXITCODE -ne 0) { throw 'Dependency-aware TypeScript check failed.' }

npm run test:round24
if ($LASTEXITCODE -ne 0) { throw 'Round 24 automated regressions failed.' }

npm run build
if ($LASTEXITCODE -ne 0) { throw 'Production WebView bundle compilation failed.' }

if (Get-Command cargo -ErrorAction SilentlyContinue) {
  cargo test --manifest-path src-tauri/Cargo.toml --lib music_project_saves_atomically_and_reopens_without_format_rejection
  if ($LASTEXITCODE -ne 0) { throw 'Native music project persistence test failed.' }
} else {
  Write-Warning 'Rust Cargo not found; run native project save/reopen test on a Rust-enabled Windows machine.'
}

Write-Host 'Automated checks passed. Complete these acceptance tests in Windows/WebView2:' -ForegroundColor Green
Write-Host '1. Create a music composition, add notes/recording, change EQ, then close Huelith without saving and reopen it.'
Write-Host '2. On Home select Restore music, select an earlier version, save, reopen and verify MIDI notes, mixer settings, clips, and asset references.'
Write-Host '3. Save a Music Studio project; ensure its recovery banner is gone after a clean restart.'
Write-Host '4. Save an unsaved Video Editor project, restart and verify stale recovery versions no longer appear; create a new unsaved edit and verify video recovery still works.'
Write-Host '5. Move a referenced WAV or SF2 out of its original path; use Music > Tools > Review audio and SoundFont sources and verify the relink buttons.'
Write-Host '6. Verify a loaded sample whose original file is now absent is flagged before you close Huelith (RAM-only readiness is insufficient).'
Write-Host '7. Use Save As from the Music and Video project menus, and Ctrl+Shift+S. Confirm the old file remains intact and the new file is valid.'
Write-Host '8. Open WAV export: inspect duration, approximate PCM MB, audible tracks, and try a composition longer than the 8-minute offline budget.'
Write-Host '9. Play a long multitrack song with repeated audio clips, pause/restart, then relink source audio; verify no previous PCM appears after relink.'
Write-Host '10. Verify Record twice, Freeze/Unfreeze, WAV export with normalizing enabled/disabled, Music-to-Video, and reopening links.'
Write-Host '11. Test 1366x768 and 1920x1080, panel sizing, reduced-motion navigation, and all four Home screen project entries.'
Write-Host '12. Retest H.264/HEVC export, preview flicker/title dragging, splitting, audio synchronization and startup delay with real gameplay footage.'
Write-Warning 'Music recovery stores editable project metadata and external media references, not the source WAV/SF2 bytes.'
Write-Warning 'Long-form disk-streamed WAV, LUFS and true-peak mastering, and a Windows runtime encoder benchmark are not included in Round 24.'
