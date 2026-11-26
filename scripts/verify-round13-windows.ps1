# Huelith Music Studio Round 13 verification; run in an initialized Windows developer checkout.
$ErrorActionPreference = 'Stop'
Write-Host 'TypeScript and frontend build...'
& npm run build
if ($LASTEXITCODE -ne 0) { throw 'Frontend build failed.' }
Write-Host 'Round 13 music, typography, and video regression tests...'
& npm run test:round13
if ($LASTEXITCODE -ne 0) { throw 'Round 13 tests failed.' }
Write-Host 'Rust/Tauri source compilation...'
& cargo check --manifest-path src-tauri/Cargo.toml
if ($LASTEXITCODE -ne 0) { throw 'Rust compilation failed.' }
Write-Host 'Manually test: new music project > add pattern > add notes > save .huelith > reopen via Recent and Open.'
Write-Host 'Then test the Minecraft font/emoji path and a short video export. SF2 synthesis is Round 14.'
