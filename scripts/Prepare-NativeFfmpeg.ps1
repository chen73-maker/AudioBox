#requires -Version 7.2
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$media = (New-Item -ItemType Directory -Force (Join-Path $root 'builds/toolchain/media')).FullName
$recipe = Join-Path $PSScriptRoot 'build-native-ffmpeg.sh'

function Receive-VerifiedFile([string[]]$InputSpec) {
    $Name, $Url, $Sha256 = $InputSpec
    $file = Join-Path $media $Name
    if (-not (Test-Path -LiteralPath $file)) {
        $partial = "$file.$([guid]::NewGuid().ToString('N')).partial"
        $download = @('--fail','--silent','--show-error','--location','--retry','3','--retry-all-errors',
            '--ssl-revoke-best-effort','--output',$partial,$Url)
        & curl.exe @download
        if ($LASTEXITCODE -ne 0 -or (Get-FileHash -LiteralPath $partial).Hash -ine $Sha256) {
            throw "Unable to obtain verified build input: $Name. Partial file: $partial"
        }
        [IO.File]::Move($partial, $file)
    }
    if ((Get-FileHash -LiteralPath $file).Hash -ine $Sha256) {
        throw "Build input SHA-256 mismatch: $file"
    }
    $file
}

$ffmpegSource = Receive-VerifiedFile @(
    'ffmpeg-n9.1-source.tar.gz',
    'https://codeload.github.com/FFmpeg/FFmpeg/tar.gz/refs/tags/n9.1',
    '0ac7c9b9806b58eda00a528dcba316a2f33d291d949438900efa811d04b051bd'
)
$lameSource = Receive-VerifiedFile @(
    'lame_3.100.orig.tar.gz',
    'https://deb.debian.org/debian/pool/main/l/lame/lame_3.100.orig.tar.gz',
    'ddfe36cab873794038ae2c1210557ad34857a4b6bdc515785d1da9e175b1da1e'
)
$kitArchive = Receive-VerifiedFile @(
    'w64devkit-2.11.0.exe',
    'https://github.com/skeeto/w64devkit/releases/download/v2.11.0/w64devkit-x64-2.11.0.7z.exe',
    '54c2bb9962e8a30c8270e34c5efc3d5fee579f53087fa7d435b95fbba2af7b2b'
)

function Expand-BuildInput([string]$Archive, [string]$Directory) {
    & tar.exe -xf $Archive -C $Directory
    if ($LASTEXITCODE -ne 0) { throw "Unable to extract $Archive." }
}

$buildInputs = (Get-FileHash -LiteralPath $PSCommandPath,$recipe).Hash -join ':'
$buildKey = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($buildInputs))).Substring(0,16).ToLowerInvariant()
$target = (New-Item -ItemType Directory -Force (Join-Path $media "ffmpeg-x64-$buildKey")).FullName
$binary = Join-Path $target 'ffmpeg.exe'
$payload = Join-Path $target 'ffmpeg.exe.gz'
if (-not (Test-Path -LiteralPath $binary)) {
    # Some MinGW tools handle only ASCII paths, including the path to their own libraries.
    $scratchPath = $env:AUDIOBOX_NATIVE_WORK
    if (-not $scratchPath) { $scratchPath = Join-Path ([IO.Path]::GetTempPath()) 'AudioBox-native' }
    $scratchPath = [IO.Path]::GetFullPath($scratchPath)
    if ($scratchPath -match '[^!-~]') {
        throw 'Set AUDIOBOX_NATIVE_WORK to a writable path containing only ASCII characters and no spaces.'
    }
    $kit = (New-Item -ItemType Directory -Force (Join-Path $scratchPath 'w64devkit-2.11.0')).FullName
    $bin = Join-Path $kit 'w64devkit/bin'
    if (-not (Test-Path -LiteralPath (Join-Path $kit 'w64devkit/lib/crt2.o') -PathType Leaf)) {
        Expand-BuildInput $kitArchive $kit
    }
    $work = (New-Item -ItemType Directory -Force (Join-Path $scratchPath "compile-$([guid]::NewGuid().ToString('N').Substring(0,8))")).FullName
    Expand-BuildInput $ffmpegSource $work
    Expand-BuildInput $lameSource $work
    $shellRecipe = Join-Path $work 'build-native-ffmpeg.sh'
    [IO.File]::WriteAllText($shellRecipe, [IO.File]::ReadAllText($recipe).Replace([string][char]13, ''))
    $jobs = [Math]::Min(8, [Environment]::ProcessorCount)
    $buildLog = Join-Path $target 'build.log'
    $priorPath = $env:Path
    Push-Location $work
    try {
        $env:Path = "$bin;$priorPath"
        $PSNativeCommandUseErrorActionPreference = $false
        & (Join-Path $bin 'sh.exe') './build-native-ffmpeg.sh' $jobs *> $buildLog
        if ($LASTEXITCODE -ne 0) {
            Get-Content $buildLog -Tail 30 | Out-Host
            throw "FFmpeg compilation failed. Build log: $buildLog"
        }
        $built = Join-Path $work 'FFmpeg-n9.1/ffmpeg.exe'
        Copy-Item -LiteralPath $built -Destination $binary
    } finally {
        $env:Path = $priorPath
        Pop-Location
    }
}
$version = & $binary -version
if ($LASTEXITCODE -ne 0 -or $version[0] -notmatch '^ffmpeg version 9\.1(?:\s|$)') { throw 'Unexpected FFmpeg version.' }
$license = & $binary -L
if ($LASTEXITCODE -ne 0 -or ($license -join ' ') -notmatch 'Lesser General Public') { throw 'Expected the LGPL FFmpeg build.' }

if (-not (Test-Path -LiteralPath $payload)) {
    $temporary = $payload + '.' + [guid]::NewGuid().ToString('N') + '.partial'
    $source = [IO.File]::OpenRead($binary)
    try {
        $destination = [IO.File]::Create($temporary)
        try {
            $compress = [IO.Compression.GZipStream]::new($destination, [IO.Compression.CompressionLevel]::SmallestSize)
            try { $source.CopyTo($compress) } finally { $compress.Dispose() }
        } finally { $destination.Dispose() }
    } finally { $source.Dispose() }
    [IO.File]::Move($temporary, $payload)
}
$binarySha256 = (Get-FileHash -LiteralPath $binary).Hash
$compressed = [IO.File]::OpenRead($payload)
try {
    $decompress = [IO.Compression.GZipStream]::new($compressed, [IO.Compression.CompressionMode]::Decompress)
    try {
        if ([Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($decompress)) -ne $binarySha256) {
            throw 'Embedded FFmpeg payload does not match the verified engine.'
        }
    } finally { $decompress.Dispose() }
} finally { $compressed.Dispose() }

[pscustomobject]@{
    Binary = $binary; Payload = $payload; BinarySha256 = $binarySha256
    FFmpegSource = $ffmpegSource; LameSource = $lameSource; Recipe = $recipe
    Version = '9.1'; LameVersion = '3.100'; Toolchain = 'w64devkit 2.11.0'
}
