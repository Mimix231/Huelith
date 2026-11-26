$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
Write-Host 'Huelith Round 17 - Music Studio and Video Editor integration' -ForegroundColor Cyan
if (-not (Test-Path 'node_modules')) { throw 'Run npm ci before this script.' }
npm run check
if ($LASTEXITCODE -ne 0) { throw 'TypeScript typecheck failed.' }
npm run test:round17
if ($LASTEXITCODE -ne 0) { throw 'Round 17 regression suite failed.' }
Write-Host 'Source checks passed. Finish these Windows desktop checks:' -ForegroundColor Green
Write-Host '  1. Import and play a licensed SF2 greater than 256 MiB; confirm no size-based rejection.'
Write-Host '  2. Make a melody, click Send to Video Editor, and save the generated WAV.'
Write-Host '  3. Confirm the WAV is audible on a Video Editor audio track and survives MP4 export.'
Write-Host '  4. Select its clip, use Edit in Music Studio, change a MIDI pattern, then send again.'
Write-Host '  5. Confirm existing video clips and music clip placement/volume were preserved.'
Write-Host '  6. Save and reopen the .huelith video project; the music composition remains editable.'
Write-Host '  7. For browser builds, check that the generated WAV persists in IndexedDB across reloads.'
