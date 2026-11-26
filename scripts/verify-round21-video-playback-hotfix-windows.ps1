$ErrorActionPreference = 'Stop'
Set-Location (Resolve-Path (Join-Path $PSScriptRoot '..'))
Write-Host 'Huelith Round 21 video playback cache hotfix — Windows verification' -ForegroundColor Cyan
if (-not (Test-Path 'node_modules')) { throw 'Run npm ci first so all TypeScript and Tauri dependencies are available.' }
npm run check
if ($LASTEXITCODE -ne 0) { throw 'Full TypeScript project check failed.' }
npm run test:round21-playback-hotfix
if ($LASTEXITCODE -ne 0) { throw 'Video playback or music regression suite failed.' }
node scripts/validate-source.cjs
if ($LASTEXITCODE -ne 0) { throw 'Source syntax check failed.' }
node scripts/benchmark-round21-preview-cache.cjs
if ($LASTEXITCODE -ne 0) { throw 'Synthetic transition benchmark failed.' }
Write-Host 'Automated checks passed. Validate actual playback in WebView2:' -ForegroundColor Green
Write-Host '  1. Import a 22-minute 1080p60 gameplay MP4 and play from the beginning and from the middle.'
Write-Host '  2. Split the footage repeatedly, play across cuts, and observe decoder count and cuts reused in the preview metric.'
Write-Host '  3. Duplicate footage on two simultaneous video tracks; confirm independent source clocks and no flicker.'
Write-Host '  4. Test a temporal/motion effect before/after a cut and edit effect parameters; changes must invalidate cached results.'
Write-Host '  5. Play audio across a plain split, then add fades/speed changes and verify they still work and are not merged.'
Write-Host '  6. With Grade scopes enabled, compare preview FPS before/after; scopes should update at ~10fps without slowing the monitor.'
Write-Host '  7. Recheck native H.264/HEVC MP4 export quality/audio sync; native export was not modified.'
Write-Host 'Desktop FPS improvement depends on actual codec, GPU, footage and effect stack; synthetic tests do not certify FPS.'
