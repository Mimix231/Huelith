param(
    [string]$Project,
    [double]$Start = 13,
    [double]$Seconds = 6,
    [double]$VideoMbps = 8.7,
    [string]$FFprobePath,
    [switch]$SkipTests,
    [switch]$BuildInstaller,
    [ValidateSet('h264','hevc')][string]$Codec = 'h264'
)

$ErrorActionPreference = 'Stop'
$sourceProject = if ($Project) { (Resolve-Path -LiteralPath $Project).Path }
$previousBenchmark = $env:HUELITH_BENCH_PLAN
Push-Location (Resolve-Path (Join-Path $PSScriptRoot '..'))
try {
    if (!$SkipTests) {
        npm run check
        if ($LASTEXITCODE) { throw 'TypeScript verification failed.' }
        npm test
        if ($LASTEXITCODE) { throw 'Editor regressions failed.' }
        node scripts/audit-effect-variants.cjs
        if ($LASTEXITCODE) { throw 'One or more effect variation families failed their visual audit.' }
        cargo test --manifest-path src-tauri/Cargo.toml --lib
        if ($LASTEXITCODE) { throw 'Native editor regressions failed.' }
    }

    if ($sourceProject) {
        $before = (Get-FileHash -LiteralPath $sourceProject).Hash
        $env:HUELITH_BENCH_PLAN = node scripts\bench-video-engine.cjs $sourceProject $Start $Seconds $VideoMbps $Codec
        if ($LASTEXITCODE) { throw 'The edited range could not be compiled.' }
        $plan = Get-Content -LiteralPath $env:HUELITH_BENCH_PLAN -Raw | ConvertFrom-Json
        $results = cargo test --manifest-path src-tauri/Cargo.toml --lib production_timeline_throughput -- --ignored --nocapture
        if ($LASTEXITCODE) { throw 'Native timeline render failed.' }
        $measurement = $results | Where-Object { $_ -match '^PRODUCTION_TIMELINE:' } | Select-Object -Last 1
        if (!$measurement -or $measurement -notmatch '^PRODUCTION_TIMELINE: (\d+) frames; (\d+) ms; ([\d.]+) completed FPS; output (.+)$') {
            throw 'The native render did not report a finalized output.'
        }
        $file = $Matches[4].Trim()
        if ($file.StartsWith('\\?\')) { $file = $file.Substring(4) }
        if ([int]$Matches[1] -ne $plan.stream.frameCount) { throw 'The rendered frame count differs from the range plan.' }
        $item = Get-Item -LiteralPath $file
        Write-Output $measurement
        $results | Where-Object { $_ -match '^EXPORT_BACKEND:' }
        Write-Output ('Final MP4 size: {0:N2} MB' -f ($item.Length / 1e6))
        if ($FFprobePath) {
            $report = & $FFprobePath -v error -count_frames -show_entries 'stream=codec_name,codec_type,width,height,r_frame_rate,nb_read_frames,duration:format=size,duration' -of json $file
            if ($LASTEXITCODE) { throw 'ffprobe could not verify the exported movie.' }
            $movie = $report | ConvertFrom-Json
            $video = $movie.streams | Where-Object { $_.codec_type -eq 'video' }
            if ($video.nb_read_frames -ne $plan.stream.frameCount -or $video.r_frame_rate -ne "$($plan.stream.fps)/1" -or
                $video.width -ne $plan.stream.width -or $video.height -ne $plan.stream.height -or
                $video.codec_name -ne $plan.stream.codec) {
                throw 'Encoded video does not match the production plan.'
            }
            if ($plan.stream.audio.Count -gt 0 -and !(($movie.streams | Where-Object { $_.codec_type -eq 'audio' }).codec_name -eq 'aac')) {
                throw 'The edited timeline expected an AAC stream.'
            }
            Write-Output $report
        }
        if ((Get-FileHash -LiteralPath $sourceProject).Hash -ne $before) { throw 'The source project changed during verification.' }
    }

    if ($BuildInstaller) {
        npm run desktop:build
        if ($LASTEXITCODE) { throw 'Windows packaging failed.' }
    }
} finally {
    $env:HUELITH_BENCH_PLAN = $previousBenchmark
    Pop-Location
}
