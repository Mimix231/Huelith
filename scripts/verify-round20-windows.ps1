$ErrorActionPreference = 'Stop'
Set-Location (Resolve-Path (Join-Path $PSScriptRoot '..'))
Write-Host 'Huelith Round 20 — Music Studio build and regression verification' -ForegroundColor Cyan
if (-not (Test-Path node_modules)) { throw 'Install the project dependencies with npm ci first.' }

npm run check
if ($LASTEXITCODE -ne 0) { throw 'Full TypeScript project compilation failed.' }
npm run test:round20
if ($LASTEXITCODE -ne 0) { throw 'Round 20 regression tests failed.' }

Write-Host 'Checking native music project save/reopen behavior' -ForegroundColor Cyan
cargo test --manifest-path src-tauri/Cargo.toml --lib projects::tests::music_project_saves_atomically_and_reopens_without_format_rejection
if ($LASTEXITCODE -ne 0) { throw 'Rust atomic save test failed.' }

Write-Host 'Automated checks passed. Complete these manual desktop acceptance tests:' -ForegroundColor Green
Write-Host '  1. Home > Music. Create a composition, save it as a .huelith file, and reopen it.'
Write-Host '  2. Add/edit notes, change BPM, save again, reopen and confirm every note is still present.'
Write-Host '  3. Multi-select notes with Shift/Ctrl, drag the whole group, undo/redo, quantize and transpose.'
Write-Host '  4. Copy/paste a chord, generate arpeggios, add a scale-conformed melody, export and reimport MIDI.'
Write-Host '  5. Drag the two sidebars and arrangement/piano/mixer separators. Float/hide a pane and resize again.'
Write-Host '  6. Use Arrow keys on a focused separator; reset panel sizes, close/reopen the same composition.'
Write-Host '  7. At smaller display widths, ensure the app remains one screen high, with individual panels scrollable.'
Write-Host '  8. Import a licensed SoundFont and verify audio playback and the correct mixer meters.'
Write-Host '  9. Run a short H.264 and HEVC video export to make sure Round 19 remains working.'
