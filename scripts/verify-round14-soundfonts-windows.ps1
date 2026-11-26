$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
Write-Host 'Huelith Music Studio — Round 14 SoundFont verification'
npm run check
if ($LASTEXITCODE -ne 0) { throw 'TypeScript check failed' }
npm run test:round14
if ($LASTEXITCODE -ne 0) { throw 'Round 14 music tests failed' }
npm run test:round13
if ($LASTEXITCODE -ne 0) { throw 'Earlier music / video regression tests failed' }
Write-Host 'Automated checks passed. Now import a real SF2 and verify audio in the Windows app.'
