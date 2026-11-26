$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
Write-Host 'Huelith Music Studio — Round 22 verification' -ForegroundColor Cyan
if (-not (Test-Path 'node_modules')) { throw 'Missing npm dependencies. Run npm ci first.' }
npm run check
if ($LASTEXITCODE -ne 0) { throw 'Full TypeScript project check failed.' }
npm run test:round22
if ($LASTEXITCODE -ne 0) { throw 'Round 22 music/video regression tests failed.' }
Write-Host 'Static and automated regression checks passed.' -ForegroundColor Green
Write-Host 'Desktop acceptance checklist (must be tested on Windows/WebView2):'
Write-Host '  1. Load a licensed SF2, play MIDI, and move EQ / compressor controls mid-note.'
Write-Host '  2. Reorder/bypass inserts without losing the SoundFont voice input.'
Write-Host '  3. Use Aux A reverb, Aux B echo, output routing and send automation.'
Write-Host '  4. Bypass/re-enable Master limiter, change input/output trim, watch real RMS/peak meters.'
Write-Host '  5. Save and reopen the music project: effect params, aux, master and send keys persist.'
Write-Host '  6. Export 16-bit and 24-bit WAV, with and without sample-peak normalization.'
Write-Host '  7. Confirm video playback and H.264/HEVC exports behave exactly as before.'
Write-Host '  8. Verify processing rack resizing/persistence at 1366x768 and 1920x1080.'
