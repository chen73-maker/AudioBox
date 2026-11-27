#requires -Version 7.2
param(
    [Parameter(Mandatory)][string]$BuildOutput,
    [Parameter(Mandatory)][string]$Destination,
    [ValidatePattern('^[a-f0-9]{40}$')][string]$SourceCommit,
    [ValidateSet('Windows desktop and browser','Automated engine and browser')][string]$Verification
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$version = (Get-Content -LiteralPath (Join-Path $root 'desktop/src-tauri/tauri.conf.json') -Raw | ConvertFrom-Json).version
$tag = "v$version"
if (-not $SourceCommit) {
    $SourceCommit = & git -C $root rev-parse HEAD
    if ($LASTEXITCODE -ne 0 -or $SourceCommit -notmatch '^[a-f0-9]{40}$') { throw 'A source commit is required.' }
}
if (-not $Verification) { throw 'Record which acceptance tests ran before packaging.' }
if (Test-Path -LiteralPath $Destination) { throw 'Choose a new release destination.' }
$destinationPath = (New-Item -ItemType Directory -Path $Destination -Force).FullName
$build = (Resolve-Path -LiteralPath $BuildOutput).Path
$exe = Join-Path $build 'AudioBox.exe'
if ((Get-Item -LiteralPath $exe).VersionInfo.ProductVersion -ne $version) { throw 'EXE version mismatch.' }
$native = & (Join-Path $PSScriptRoot 'Prepare-NativeFfmpeg.ps1')

$staging = (New-Item -Type Directory -Path (Join-Path $build "release-staging-$([guid]::NewGuid().ToString('N').Substring(0,8))")).FullName
$portable = (New-Item -Type Directory -Path (Join-Path $staging 'portable')).FullName
$notices = Join-Path $root 'licenses'
Copy-Item -LiteralPath $exe,(Join-Path $root 'LICENSE'),(Join-Path $root 'THIRD_PARTY_NOTICES.md') -Destination $portable
Copy-Item -LiteralPath $notices -Destination $portable -Recurse
Copy-Item -LiteralPath (Join-Path $build 'dependency-licenses') -Destination (Join-Path $portable 'licenses/dependencies') -Recurse
$portableZip = Join-Path $destinationPath 'AudioBox-Portable-x64.zip'
[IO.Compression.ZipFile]::CreateFromDirectory($portable,$portableZip)

$sourceStaging = (New-Item -Type Directory -Path (Join-Path $staging 'ffmpeg-source')).FullName
$sourceInputs = (New-Item -Type Directory -Path (Join-Path $sourceStaging 'builds/toolchain/media') -Force).FullName
$sourceScripts = (New-Item -Type Directory -Path (Join-Path $sourceStaging 'scripts')).FullName
Copy-Item -LiteralPath $native.FFmpegSource,$native.LameSource -Destination $sourceInputs
Copy-Item -LiteralPath $native.Recipe,(Join-Path $PSScriptRoot 'Prepare-NativeFfmpeg.ps1') -Destination $sourceScripts
Copy-Item -LiteralPath $notices -Destination $sourceStaging -Recurse
Copy-Item -LiteralPath (Join-Path $notices 'FFmpeg-Windows.txt') -Destination (Join-Path $sourceStaging 'README.txt')
$sourceZip = Join-Path $destinationPath 'AudioBox-FFmpeg-Windows-Source.zip'
[IO.Compression.ZipFile]::CreateFromDirectory($sourceStaging,$sourceZip)

$installer = Join-Path $destinationPath 'AudioBox-Setup-x64.exe'
Copy-Item -LiteralPath (Join-Path $build 'AudioBox-Setup-x64.exe') -Destination $installer
$checksum = foreach ($file in @($portableZip,$installer,$sourceZip)) {
    $hash = Get-FileHash -LiteralPath $file -Algorithm SHA256
    '{0}  {1}' -f $hash.Hash.ToLowerInvariant(),[IO.Path]::GetFileName($file)
}

$changelog = Get-Content -LiteralPath (Join-Path $root 'CHANGELOG.md') -Raw
$changes = [regex]::Match($changelog, "(?ms)^## $([regex]::Escape($tag))\b[^\r\n]*\r?\n(.+?)(?=^## |\z)").Groups[1].Value.Trim()
if (-not $changes) { throw "Add changelog notes for $tag." }
$builtAt = [TimeZoneInfo]::ConvertTimeBySystemTimeZoneId([DateTimeOffset]::UtcNow,'China Standard Time').ToString('yyyy-MM-dd HH:mm:ss zzz')
$json = [ordered]@{
    version=$tag; sourceCommit=$SourceCommit; packagedAt=$builtAt; verification=$Verification
    platform='Windows 10/11 x64, Microsoft Edge WebView2 Runtime'
    dependencies=@{
        ffmpeg=$native.Version; ffmpegSha256=$native.BinarySha256.ToLowerInvariant()
        lame=$native.LameVersion; nativeToolchain=$native.Toolchain; tauri='2'
    }
    exeSha256=(Get-FileHash -LiteralPath $exe).Hash.ToLowerInvariant()
    assets=$checksum
}
$manifestFile = Join-Path $destinationPath 'RELEASE-MANIFEST.json'
$json | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $manifestFile -Encoding utf8
$checksum += '{0}  RELEASE-MANIFEST.json' -f (Get-FileHash -LiteralPath $manifestFile).Hash.ToLowerInvariant()
$checksum | Set-Content -LiteralPath (Join-Path $destinationPath 'SHA256SUMS.txt') -Encoding utf8

@"
$changes

## Windows 下载

- **AudioBox-Portable-x64.zip**，解压后运行 AudioBox.exe。适用于已安装 Microsoft Edge WebView2 Runtime 的 Windows 10/11 x64。
- **AudioBox-Setup-x64.exe**，包含 WebView2 离线安装组件。
- **AudioBox-FFmpeg-Windows-Source.zip**，对应的 FFmpeg 与 LAME 源码、许可证及构建脚本。
- **SHA256SUMS.txt** 和 **RELEASE-MANIFEST.json**，记录校验值、构建来源及验收范围。

两种 Windows 发行包均附内置 FFmpeg，可离线转换。
"@ | Set-Content -LiteralPath (Join-Path $destinationPath 'RELEASE_NOTES.md') -Encoding utf8
