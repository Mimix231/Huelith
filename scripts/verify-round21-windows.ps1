$ErrorActionPreference = 'Stop'
Set-Location (Resolve-Path (Join-Path $PSScriptRoot '..'))
Write-Host 'Huelith Music Studio Round 21 — validation' -ForegroundColor Cyan
if (-not (Test-Path 'node_modules')) { throw 'Install dependencies with npm ci first.' }
npm run check
if ($LASTEXITCODE -ne 0) { throw 'Complete TypeScript check failed.' }
npm run test:round21
if ($LASTEXITCODE -ne 0) { throw 'Round 21 regression tests failed.' }
Write-Host 'Source checks passed. Now verify the desktop layout and audio:' -ForegroundColor Green
Write-Host '1. At 1920x1080: Compose shows Arrangement + a large Piano Roll, not a docked Mixer.'
Write-Host '2. Switch to Piano Roll and Mixer: each expands to the full editing area with a short navigation animation.'
Write-Host '3. Switch to Sound Design: change ADSR/filter controls and audition real SF2 samples.'
Write-Host '4. Open Instruments from every mode, search a large .sf2, favorite, audition and assign presets.'
Write-Host '5. Check Tab/Escape keyboard navigation and Windows reduced-motion preference.'
Write-Host '6. Resize sidebars and Arrangement/Piano Roll. Float/dock windows, and verify per-song layout is remembered.'
Write-Host '7. At 1366x768 and Windows 125% scaling, check scroll containment and no clipped menus.'
Write-Host '8. Save and reopen a music project, verify track/preset and MIDI edits survive.'
Write-Host '9. Play an SF2-backed song and compare WAV export. Video export speed should be unchanged.'
