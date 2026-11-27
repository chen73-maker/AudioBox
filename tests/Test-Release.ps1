#requires -Version 7.2
param(
    [Parameter(Mandatory)][ValidateSet('web','windows')][string]$Channel,
    [Parameter(Mandatory)][string]$Output,
    [ValidatePattern('^verification(?:-[a-z0-9-]+)?$')][string]$EvidenceName = 'verification',
    [switch]$EngineOnly
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$releaseVersion = (Get-Content -LiteralPath (Join-Path $root 'desktop/src-tauri/tauri.conf.json') -Raw | ConvertFrom-Json).version
$evidence = (New-Item -ItemType Directory -Force (Join-Path $Output $EvidenceName)).FullName

function Invoke-Checked([string]$Tool, [string[]]$Arguments) {
    & $Tool @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Tool exited with code $LASTEXITCODE." }
}

if ($Channel -eq 'web') {
    Invoke-Checked node @((Join-Path $PSScriptRoot 'web-acceptance.mjs'),(Join-Path $Output 'site'),$evidence)
    return
}

$native = & (Join-Path $root 'scripts/Prepare-NativeFfmpeg.ps1')
$fixtures = (New-Item -ItemType Directory -Force (Join-Path $evidence '样片 目录 # [输入]')).FullName
$video = @('-f','lavfi','-i','testsrc2=size=160x96:rate=12:duration=2')
$tone = @('-f','lavfi','-i','sine=frequency=523:sample_rate=44100:duration=2')
$encoding = @('-c:v','mpeg4','-pix_fmt','yuv420p')
$silent = Join-Path $fixtures '没有音轨.mp4'
$sample = Join-Path $fixtures '中文 样片 & [音轨] 2026.01.01 - 12.34.56.78.MP4'
Invoke-Checked $native.Binary (@('-v','error','-y') + $video + $tone + $encoding + @('-c:a','aac',$sample))
Invoke-Checked $native.Binary (@('-v','error','-y') + $video + $encoding + @('-an',$silent))

if ($EngineOnly) {
    $PSNativeCommandUseErrorActionPreference = $false
    $encoders = [ordered]@{
        mp3 = @('-c:a','libmp3lame','-q:a','2')
        wav = @('-c:a','pcm_s16le','-rf64','auto')
        m4a = @('-c:a','aac','-b:a','192k')
    }
    $expectedCodecs = @{ mp3='mp3'; wav='pcm_s16le'; m4a='aac' }
    $inputOptions = @('-hide_banner','-nostdin','-protocol_whitelist','file,pipe','-f','mov','-i')
    foreach ($format in $encoders.Keys) {
        $encoded = Join-Path $fixtures "中文 音频 # [输出].$format"
        $arguments = @('-v','error','-xerror') + $inputOptions + @($sample,'-map','0:a:0','-vn') + $encoders[$format] + $encoded
        Invoke-Checked $native.Binary $arguments
        $lines = & $native.Binary -hide_banner -xerror -i $encoded -map '0:a:0' -f null '-' 2>&1
        if ($LASTEXITCODE -ne 0) { throw "The $format audio did not decode." }
        $report = $lines -join [Environment]::NewLine
        if ($report -notmatch "Stream #0:0.*Audio: $($expectedCodecs[$format])\b" -or
            $report -notmatch 'Duration:\s+00:00:0([\d.]+)' -or
            [Math]::Abs([double]::Parse($Matches[1],[Globalization.CultureInfo]::InvariantCulture) - 2) -ge 0.15) {
            throw "The $format audio codec or duration did not match."
        }
        Write-Output "PASS $format actual encoding and decoding"
    }
    $absent = Join-Path $fixtures '不应生成.mp3'
    $messages = & $native.Binary @inputOptions $silent -map '0:a:0' -vn -c:a libmp3lame $absent 2>&1
    if ($LASTEXITCODE -eq 0 -or (Test-Path -LiteralPath $absent) -or
        ($messages -join [Environment]::NewLine) -notmatch 'matches no streams|does not contain any stream') {
        throw 'The engine did not reject a video without audio.'
    }
    Write-Output 'PASS missing audio stream rejected'
    return
}

$test = Join-Path $PSScriptRoot 'desktop-acceptance.mjs'
Invoke-Checked node @($test,(Join-Path $Output 'AudioBox.exe'),$fixtures,(Join-Path $evidence 'portable'),$native.Binary,'portable')

$installed = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue |
    Where-Object DisplayName -eq 'AudioBox'
if ($installed) { throw 'An existing AudioBox installation must be preserved. Installer GUI verification requires an isolated account.' }
$installTo = Join-Path $evidence 'installed-app'
$installer = Join-Path $Output 'AudioBox-Setup-x64.exe'
$process = Start-Process -FilePath $installer -ArgumentList '/S',"/D=$installTo" -WindowStyle Hidden -PassThru -Wait
if ($process.ExitCode -ne 0) { throw "Installer exited with code $($process.ExitCode)." }
$installedExe = Join-Path $installTo 'AudioBox.exe'
if (-not (Test-Path -LiteralPath $installedExe)) { throw 'The installer did not place AudioBox.exe at the selected test path.' }
try {
    if ((Get-Item -LiteralPath $installedExe).VersionInfo.ProductVersion -ne $releaseVersion) {
        throw 'The installed EXE does not report the expected product version.'
    }
    foreach ($licenseFile in @('FFmpeg-Windows.txt','FFmpeg-LGPL-2.1.txt','LAME-COPYING.txt','Octicons-MIT.txt')) {
        $installedLicense = Join-Path $installTo "licenses/$licenseFile"
        $sourceLicense = Join-Path $root "licenses/$licenseFile"
        if ((Get-FileHash -LiteralPath $installedLicense).Hash -ne (Get-FileHash -LiteralPath $sourceLicense).Hash) {
            throw "The installed license differs for $licenseFile."
        }
    }
    Write-Output ('Installed EXE SHA-256 ' + (Get-FileHash -LiteralPath $installedExe).Hash)
    Invoke-Checked node @($test,$installedExe,$fixtures,(Join-Path $evidence 'installed'),$native.Binary,'installed')
} finally {
    $uninstaller = Join-Path $installTo 'uninstall.exe'
    if (Test-Path -LiteralPath $uninstaller) {
        $process = Start-Process -FilePath $uninstaller -ArgumentList '/S' -WindowStyle Hidden -PassThru -Wait
        if ($process.ExitCode -ne 0) { throw "Test uninstall exited with code $($process.ExitCode)." }
    }
}
Write-Output 'PASS NSIS installation, installed product version and license files, app conversion, and uninstallation'
