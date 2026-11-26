$ErrorActionPreference = 'Stop'
Set-Location (Resolve-Path (Join-Path $PSScriptRoot '..'))
Write-Host 'Huelith Round 21 — Flicker & Startup Hotfix Verification' -ForegroundColor Cyan
if (-not (Test-Path 'node_modules')) { throw 'Please run npm ci first.' }
npm run check
if ($LASTEXITCODE -ne 0) { throw 'Full TypeScript build check failed.' }
npm run test:round21-flicker-startup-hotfix
if ($LASTEXITCODE -ne 0) { throw 'Preview hotfix or regression test failed.' }
node scripts/validate-source.cjs
if ($LASTEXITCODE -ne 0) { throw 'Source syntax check failed.' }
Write-Host 'Automated checks passed. Please verify in the Windows Tauri WebView2 app:' -ForegroundColor Green
Write-Host '  1. Load the same 22-minute gameplay video used in the lag report.'
Write-Host '  2. While paused, drag an editable text clip. Confirm the monitor never flashes black.'
Write-Host '  3. Split video clips repeatedly, move and trim them, and seek across cuts.'
Write-Host '  4. Test a transition/unsupported GPU effect followed by an ordinary clip.'
Write-Host '  5. Observe preview metric: frame render ms, first-frame startup ms, audio startup ms, decoder open/seek ms.'
Write-Host '  6. Play and stop repeatedly with audio. Confirm no long silent stall or audio desynchronization.'
Write-Host '  7. Select Full preview resolution. Verify resizing does not clear the old canvas before the new frame.'
Write-Host '  8. Test a device with WebGPU unavailable (CPU-only mode); clips and titles should still display.'
Write-Host '  9. Recheck native H.264/HEVC export: the native encoder was not modified.'
Write-Host ' 10. Start playback immediately after a title drag, seek, or clip split. Check first-frame delay and playhead response.'
Write-Host ' 11. Test several rapid sequential cuts; observe decoder count rather than only preview FPS.'
Write-Host ' 12. When possible, test driver/device-loss recovery and CPU fallback without a black flash.'
node scripts/bench-preview-startup-queue.cjs
if ($LASTEXITCODE -ne 0) { throw 'Synthetic playback scheduling benchmark failed.' }
Write-Host 'Synthetic queue timing is NOT a measurement of real Windows GPU video playback.'
