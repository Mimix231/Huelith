param([switch]$RunEncoderBenchmarks)
$ErrorActionPreference = 'Stop'
Set-Location (Resolve-Path (Join-Path $PSScriptRoot '..'))
Write-Host 'Huelith Round 19 - TypeScript and export integration' -ForegroundColor Cyan
if (-not (Test-Path 'node_modules')) { throw 'Run npm ci first.' }
npm run check
if ($LASTEXITCODE -ne 0) { throw 'TypeScript compilation failed.' }
npm run test:round19
if ($LASTEXITCODE -ne 0) { throw 'Round 19 regression tests failed.' }
Write-Host 'Huelith Round 19 - Native Rust compilation and serializer checks' -ForegroundColor Cyan
cargo test --manifest-path src-tauri/Cargo.toml --lib media::stream::tests -- --nocapture
if ($LASTEXITCODE -ne 0) { throw 'Rust native stream tests failed.' }
if ($RunEncoderBenchmarks) {
  Write-Host 'Running actual Windows H.264 RGB32 vs NV12 benchmark (optional)' -ForegroundColor Yellow
  cargo test --manifest-path src-tauri/Cargo.toml --lib round19_h264_1080p_encoder_input_ab_comparison -- --ignored --nocapture
  if ($LASTEXITCODE -ne 0) { throw 'H.264 encoder benchmark failed; inspect Media Foundation support.' }
  Write-Host 'Running actual Windows H.265 / HEVC encoder benchmark (optional)' -ForegroundColor Yellow
  cargo test --manifest-path src-tauri/Cargo.toml --lib round19_hevc_1080p_encoder_throughput -- --ignored --nocapture
  if ($LASTEXITCODE -ne 0) { throw 'HEVC encoding was unavailable or failed. HEVC is optional on some Windows installations.' }
}
Write-Host 'Automated checks completed. Manually export the SAME 10-30s 1080p60 edit with H.264 compatible, H.264 auto, and HEVC NV12.' -ForegroundColor Green
Write-Host 'Compare visual fidelity, true output size, actual end-to-end FPS, codec verification, and audio sync.'
