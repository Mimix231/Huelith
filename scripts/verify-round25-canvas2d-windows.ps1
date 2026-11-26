param([switch]$SkipCheck)
$ErrorActionPreference = 'Stop'
Set-Location (Resolve-Path (Join-Path $PSScriptRoot '..'))
Write-Host 'Huelith Round 25: Canvas2D playback checks'
if (-not $SkipCheck) { npm run check; if ($LASTEXITCODE -ne 0) { throw 'TypeScript check failed.' } }
npm run test:round25-canvas2d
if ($LASTEXITCODE -ne 0) { throw 'Canvas2D regression tests failed.' }
npm run bench:round25-canvas2d
if ($LASTEXITCODE -ne 0) { throw 'Synthetic Canvas2D benchmark failed.' }
Write-Host ''
Write-Host 'Automated checks complete. Manual WebView2 frame measurements are still necessary.'
Write-Host '1. Use an unmodified 1080p60 gameplay MP4, Auto (50%) preview, and log FPS and processing ms.'
Write-Host '2. Repeat at full-resolution preview and with 30+ cuts, titles, filters and a transition.'
Write-Host '3. Compare same source and settings with Huelith[Dev](8).zip. Do not infer real FPS from Skia benchmarks.'
