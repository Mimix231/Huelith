$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
Write-Host 'Huelith Music Studio — Round 15 verification'
npm run check
if ($LASTEXITCODE -ne 0) { throw 'TypeScript project check failed' }
npm run test:round15
if ($LASTEXITCODE -ne 0) { throw 'Round 15 music regressions failed' }
npm run test:video-round10
if ($LASTEXITCODE -ne 0) { throw 'Video regression suite failed' }
Write-Host 'Source checks passed. Verify floating panels, ruler dragging, SF2 playback, and MIDI import/export in WebView2.'
