# Round 12 verification: run on Windows after installing npm and Cargo dependencies.
$ErrorActionPreference = 'Stop'
Write-Host 'Checking the complete TypeScript project...'
& npm run build
if ($LASTEXITCODE -ne 0) { throw 'Frontend build failed.' }
Write-Host 'Running typography, Unicode and video regression tests...'
& npm run test:round12
if ($LASTEXITCODE -ne 0) { throw 'Round 12 test suite failed.' }
Write-Host 'Compiling native colour emoji renderer and Rust encoder...'
& cargo check --manifest-path src-tauri/Cargo.toml
if ($LASTEXITCODE -ne 0) { throw 'Native Rust compilation failed.' }
Write-Host 'Running emoji detection tests in Rust...'
& cargo test --manifest-path src-tauri/Cargo.toml --lib media::native_timeline::emoji_text::tests -- --nocapture
if ($LASTEXITCODE -ne 0) { throw 'Native emoji tests failed.' }
Write-Host 'Manually verify short exported MP4: Minecraft 🎮💜, 👨‍👩‍👧‍👦, 🇳🇱, 1️⃣.'
Write-Host 'Confirm colours, chosen Minecraft font, position, frame pacing, and synchronized audio.'
