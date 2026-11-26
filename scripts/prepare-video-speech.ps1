param([switch]$WithCuda)

$ErrorActionPreference = 'Stop'
$workspace = Split-Path -Parent $PSScriptRoot
$speechFolder = Join-Path $workspace 'src-tauri/resources/speech'
New-Item -ItemType Directory -Path $speechFolder -Force | Out-Null
$archive = Join-Path $env:TEMP 'huelith-whisper-v1.8.3-x64.zip'
$binaryUrl = 'https://github.com/ggml-org/whisper.cpp/releases/download/v1.8.3/whisper-bin-x64.zip'
if (!(Test-Path -LiteralPath $archive)) { Invoke-WebRequest -Uri $binaryUrl -OutFile $archive }
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne 'd824b1e37599f882b396e73f1ee0bfd5d0529f700314c48311dcbd00b803321d') { throw 'Whisper release checksum mismatch' }
$staging = Join-Path $env:TEMP 'huelith-whisper-v1.8.3-extract'
Expand-Archive -LiteralPath $archive -DestinationPath $staging -Force
New-Item -ItemType Directory -Path (Join-Path $speechFolder 'Release') -Force | Out-Null
foreach ($name in @('whisper-cli.exe','whisper.dll','ggml.dll','ggml-base.dll','ggml-cpu.dll')) {
  Copy-Item -LiteralPath (Join-Path $staging "Release/$name") -Destination (Join-Path $speechFolder "Release/$name") -Force
}
$model = Join-Path $speechFolder 'ggml-base-q5_1.bin'
if (!(Test-Path -LiteralPath $model)) {
  Invoke-WebRequest -Uri 'https://huggingface.co/ggerganov/whisper.cpp/resolve/f281eb45af861ab5e5297d23694b7d46e090c02c/ggml-base-q5_1.bin' -OutFile $model
}
if ((Get-FileHash -LiteralPath $model -Algorithm SHA256).Hash -ne '422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898') { throw 'Whisper model checksum mismatch' }
Invoke-WebRequest -Uri 'https://raw.githubusercontent.com/ggml-org/whisper.cpp/v1.8.3/LICENSE' -OutFile (Join-Path $speechFolder 'LICENSE-whisper.cpp.txt')
Invoke-WebRequest -Uri 'https://raw.githubusercontent.com/openai/whisper/main/LICENSE' -OutFile (Join-Path $speechFolder 'LICENSE-whisper-model.txt')

if ($WithCuda) {
  $cudaArchive=Join-Path $env:TEMP 'huelith-whisper-v1.8.3-cublas-11.8.0-x64.zip'
  $cudaUrl='https://github.com/ggml-org/whisper.cpp/releases/download/v1.8.3/whisper-cublas-11.8.0-bin-x64.zip'
  $cublasArchive=Join-Path $env:TEMP 'huelith-libcublas-11.11.3.6-win-x64.zip'
  $cublasUrl='https://developer.download.nvidia.com/compute/cuda/redist/libcublas/windows-x86_64/libcublas-windows-x86_64-11.11.3.6-archive.zip'
  foreach ($asset in @(
    @{Path=$cudaArchive; Url=$cudaUrl; Hash='a5ef69599305bdf3e135047b1a2151dcea79bc0fa201e3ea8681069c2abc7a8c'},
    @{Path=$cublasArchive; Url=$cublasUrl; Hash='67b0934a6359e4ee26fff823c356021589d392c4fd49ca12624f570edc08e2b9'}
  )) {
    if (!(Test-Path -LiteralPath $asset.Path)) { Invoke-WebRequest -Uri $asset.Url -OutFile $asset.Path }
    if ((Get-FileHash -LiteralPath $asset.Path -Algorithm SHA256).Hash -ne $asset.Hash) { throw "CUDA resource checksum mismatch: $($asset.Path)" }
  }
  $cudaStage=Join-Path $env:TEMP 'huelith-whisper-cuda-11.8-stage'
  $cublasStage=Join-Path $env:TEMP 'huelith-cublas-11.11.3.6-stage'
  Expand-Archive -LiteralPath $cudaArchive -DestinationPath $cudaStage -Force
  Expand-Archive -LiteralPath $cublasArchive -DestinationPath $cublasStage -Force
  $vendor=Join-Path $cublasStage 'libcublas-windows-x86_64-11.11.3.6-archive'
  $cuda=Join-Path $speechFolder 'Release/cuda'
  New-Item -ItemType Directory -Path $cuda -Force | Out-Null
  foreach ($name in @('whisper-cli.exe','whisper.dll','ggml.dll','ggml-base.dll','ggml-cpu.dll','ggml-cuda.dll','cudart64_110.dll')) {
    Copy-Item -LiteralPath (Join-Path $cudaStage "Release/$name") -Destination $cuda -Force
  }
  foreach ($name in @('cublas64_11.dll','cublasLt64_11.dll')) {
    Copy-Item -LiteralPath (Join-Path $vendor "bin/$name") -Destination $cuda -Force
  }
  Copy-Item -LiteralPath (Join-Path $vendor 'LICENSE') -Destination (Join-Path $cuda 'LICENSE-NVIDIA.txt') -Force
}
Get-ChildItem -LiteralPath $speechFolder -Recurse -File | Select-Object Name,Length
