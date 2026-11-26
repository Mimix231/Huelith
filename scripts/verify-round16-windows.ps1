$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $projectRoot
Write-Host 'Huelith Music Studio Round 16 — Windows validation' -ForegroundColor Cyan
if (-not (Test-Path 'node_modules')) { throw 'Run npm ci before this script.' }
npm run check
if ($LASTEXITCODE -ne 0) { throw 'TypeScript typecheck failed.' }
npm run test:round16
if ($LASTEXITCODE -ne 0) { throw 'Regression tests failed.' }
Write-Host 'Automated checks passed. Desktop sound/drag verification still required:' -ForegroundColor Green
Write-Host '  1. Import a licensed SF2 and confirm its rounded bank tile and filename tooltip.'
Write-Host '  2. Drag the position thumb continuously; releasing should seek once and restore playback.'
Write-Host '  3. Play notes, change track volume/pan, insert effects and sends without restarting.'
Write-Host '  4. Add volume/pan keyframes and check real-time transitions.'
Write-Host '  5. Export a short 16-bit WAV and 24-bit WAV and audition both.'
Write-Host '  6. Reopen a Round 15 project and confirm fake bundled SF2 entries are absent.'
