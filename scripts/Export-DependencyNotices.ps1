#requires -Version 7.2
param([Parameter(Mandatory)][string]$Output)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$outputDirectory = (New-Item -ItemType Directory -Force $Output).FullName
$index = [Collections.Generic.List[string]]::new()

function Copy-Notices([string]$Name,[string]$Version,[string]$License,[string]$Path,[string]$Source) {
    $folder = "$($Name.Replace('@','').Replace('/','-'))-$Version"
    $files = Get-ChildItem -LiteralPath $Path -File |
        Where-Object Name -match '^(UNLICENSE|COPYING|COPYRIGHT|LICENSE|NOTICE|AUTHORS)([._-].*)?$'
    if ($files) {
        $destination = (New-Item -ItemType Directory -Force (Join-Path $outputDirectory $folder)).FullName
        $files | Copy-Item -Destination $destination
    }
    $index.Add("$Name $Version | $License | $($files.Name -join ', ') | $Source")
}

$manifest = Join-Path $root 'desktop/src-tauri/Cargo.toml'
$metadataArgs = @('metadata','--locked','--format-version','1','--filter-platform',
    'x86_64-pc-windows-msvc','--manifest-path',$manifest)
$metadata = & cargo @metadataArgs
if ($LASTEXITCODE -ne 0) { throw 'Could not enumerate the locked Rust dependencies.' }
$packages = (($metadata -join [Environment]::NewLine) | ConvertFrom-Json).packages
foreach ($package in ($packages | Where-Object source | Sort-Object name,version)) {
    $source = "https://crates.io/api/v1/crates/$($package.name)/$($package.version)/download"
    Copy-Notices $package.name $package.version $package.license (Split-Path -Parent $package.manifest_path) $source
}

Push-Location $root
try {
    $scheduler = & node -p 'require("module").createRequire(require.resolve("react-dom/package.json")).resolve("scheduler/package.json")'
    if ($LASTEXITCODE -ne 0) { throw 'Could not locate the React scheduler package.' }
} finally {
    Pop-Location
}
$javascript = @('react','react-dom','@tauri-apps/api','@tauri-apps/plugin-dialog') | ForEach-Object {
    Join-Path $root "node_modules/$_/package.json"
}
foreach ($file in ($javascript + $scheduler)) {
    $package = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json
    $source = "https://www.npmjs.com/package/$($package.name)/v/$($package.version)"
    Copy-Notices $package.name $package.version $package.license (Split-Path -Parent $file) $source
}
$index | Set-Content -LiteralPath (Join-Path $outputDirectory 'INDEX.txt') -Encoding utf8
