# Round 11 exact installed-font verification on Windows.
# Run from the extracted project root, after installing Node and Rust.
$ErrorActionPreference = 'Stop'
Set-Location (Resolve-Path (Join-Path $PSScriptRoot '..'))
Write-Host 'Huelith Round 11 - TypeScript and native fonts' -ForegroundColor Cyan
if (!(Test-Path 'node_modules')) { npm ci; if ($LASTEXITCODE -ne 0) { throw 'npm ci failed' } }
npm run check
if ($LASTEXITCODE -ne 0) { throw 'TypeScript typecheck failed' }
node --test tests/video-round11-typography.test.cjs tests/typography.test.cjs
if ($LASTEXITCODE -ne 0) { throw 'Round 11 typography tests failed' }
npm run test:video-round10
if ($LASTEXITCODE -ne 0) { throw 'Video regression tests failed' }
cargo check --manifest-path src-tauri/Cargo.toml
if ($LASTEXITCODE -ne 0) { throw 'Rust build failed' }
cargo test --manifest-path src-tauri/Cargo.toml --lib font_catalog -- --nocapture
if ($LASTEXITCODE -ne 0) { throw 'Font catalog Rust unit tests failed' }
Write-Host 'Source checks completed. Verify the installed Minecraft font in the live editor and native MP4 export.' -ForegroundColor Green
