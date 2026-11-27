#requires -Version 7.2
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('web','windows')][string]$Channel,
    [string]$BuildId = [datetime]::UtcNow.ToString('yyyyMMdd-HHmmss-fff'),
    [string]$Output,
    [switch]$CompileOnly
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$releaseVersion = (Get-Content -LiteralPath (Join-Path $root 'desktop/src-tauri/tauri.conf.json') -Raw | ConvertFrom-Json).version
$generated = Join-Path $root 'builds/temporary'
$management = $env:AUDIOBOX_PROJECT_STORAGE

if (-not $Output) {
    if ($BuildId -notmatch '^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$') { throw 'Invalid build ID.' }
    if (-not $CompileOnly -and $management -and (Test-Path -LiteralPath $management -PathType Leaf)) {
        $ledger = (New-Item -ItemType Directory -Force (Join-Path $root 'builds/ledger')).FullName
        $configFile = Join-Path $ledger 'projects.json'
        $rulesFile = Join-Path $ledger 'rules.json'
        $inventoryFile = Join-Path $ledger 'inventory.json'
        @{
            SchemaVersion = 1
            Projects = @(@{
                Id='audiobox'; Name='AudioBox'; Kind='web-desktop'; Path=$root; RepoPath=$root; Related=@()
                ProtectedPaths=@((Join-Path $root 'versions'))
            })
        } | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $configFile -Encoding utf8
        $entries = foreach ($target in 'web','windows') {
            @{
                Name = $target
                Tool = (Get-Command pwsh).Source
                Args = @('-NoProfile','-File','{root}\scripts\Build.ps1','-Channel',$target,'-Output','{output}')
                Output = '{root}\builds\temporary\{output}'
                PeakGiB = if ($target -eq 'windows') { 5 } else { 1 }
                Platform = if ($target -eq 'windows') { 'win-x64' } else { 'browser' }
                Channel = $target
                Class = 'ordinary'
                ManagedOutput = $true
                ProductVersion = $releaseVersion
                Acceptance = @{
                    Tool = (Get-Command pwsh).Source
                    Args = @('-NoProfile','-File','{root}\tests\Test-Release.ps1','-Channel',$target,'-Output','{output}')
                }
            }
        }
        @{
            Schema = 1
            Thresholds = @{Percent=15;WarningGiB=20;SevereGiB=10;PauseGiB=5}
            KeepSuccessful = 2
            Projects = @{
                audiobox = @{
                    Root=$root; ProjectKind='web-desktop'; Attribution='AudioBox'
                    BudgetGiB=7; RequiredInputs=@('package.json','desktop/src-tauri/Cargo.toml')
                    GeneratedRoots=@($generated); CacheRoots=@(); MonitorRoots=@((Join-Path $root 'builds'))
                    ProtectedPaths=@((Join-Path $root 'versions')); Entries=$entries
                    Automatic=@{Enabled=$false;PlanPath=$null;ApprovedSha256=$null}
                }
            }
        } | ConvertTo-Json -Depth 18 | Set-Content -LiteralPath $rulesFile -Encoding utf8
        if (-not (Test-Path -LiteralPath $inventoryFile)) {
            '{"Schema":1,"Records":[],"Caches":[],"Protections":[],"Legacy":[]}' |
                Set-Content -LiteralPath $inventoryFile -Encoding utf8
        }
        $parameters = @{
            Mode='RunBuild'; Id='audiobox'; Entry=$Channel; BuildId=$BuildId; Apply=$true
            ConfigPath=$configFile; RulesPath=$rulesFile; InventoryPath=$inventoryFile
        }
        $json = & $management @parameters
        $json
        if (($json | ConvertFrom-Json).State -ne 'accepted') { throw 'See the managed build evidence for the failing step.' }
        return
    }
    $Output = Join-Path $generated $BuildId
    if (Test-Path -LiteralPath $Output) { throw 'Use a new build ID.' }
    New-Item -ItemType Directory -Path $Output -Force | Out-Null
    & $PSCommandPath -Channel $Channel -Output $Output
    if (-not $CompileOnly) { & (Join-Path $root 'tests/Test-Release.ps1') -Channel $Channel -Output $Output }
    return
}

$Output = [IO.Path]::GetFullPath($Output)
if (-not $Output.StartsWith(([IO.Path]::GetFullPath($generated) + [IO.Path]::DirectorySeparatorChar),
        [StringComparison]::OrdinalIgnoreCase)) { throw 'Build output must be in builds/temporary.' }

function Invoke-Checked([string]$Tool, [string[]]$Arguments) {
    & $Tool @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Tool exited with code $LASTEXITCODE." }
}

Push-Location $root
try {
    Invoke-Checked node @('node_modules/typescript/bin/tsc','--noEmit')
    if ($Channel -eq 'web') {
        $env:AUDIOBOX_UI_OUT = Join-Path $Output 'site'
        Invoke-Checked node @('node_modules/vite/bin/vite.js','build')
        return
    }
    . (Join-Path $PSScriptRoot 'Windows-BuildEnvironment.ps1')
    $cargoHome = $env:CARGO_HOME
    if (-not $cargoHome) { $cargoHome = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.cargo' }
    $rustFlags = @()
    if ($env:CARGO_ENCODED_RUSTFLAGS) { $rustFlags += $env:CARGO_ENCODED_RUSTFLAGS.Split([char]31) }
    elseif ($env:RUSTFLAGS) { $rustFlags += $env:RUSTFLAGS.Split(' ',[StringSplitOptions]::RemoveEmptyEntries) }
    $rustFlags += "--remap-path-prefix=$root=/AudioBox"
    $rustFlags += "--remap-path-prefix=$cargoHome=/cargo"
    $rustFlags += '-C','link-arg=/PDBALTPATH:audiobox.pdb'
    $env:CARGO_ENCODED_RUSTFLAGS = $rustFlags -join [char]31
    $dependencyNotices = Join-Path $Output 'dependency-licenses'
    & (Join-Path $PSScriptRoot 'Export-DependencyNotices.ps1') -Output $dependencyNotices
    $native = & (Join-Path $PSScriptRoot 'Prepare-NativeFfmpeg.ps1')
    $env:AUDIOBOX_FFMPEG_PATH = $native.Payload
    $env:AUDIOBOX_UI_OUT = Join-Path $Output 'desktop-ui'
    Invoke-Checked node @('node_modules/vite/bin/vite.js','build','--mode','desktop')
    # A relative directory tells Tauri to embed assets rather than navigate to a file URL.
    $tauriRoot = Join-Path $root 'desktop/src-tauri'
    $frontend = [IO.Path]::GetRelativePath($tauriRoot, $env:AUDIOBOX_UI_OUT).Replace('\','/')
    $noticesPath = [IO.Path]::GetRelativePath($tauriRoot, $dependencyNotices).Replace('\','/') + '/'
    $config = @{
        build=@{frontendDist=$frontend}
        bundle=@{resources=@{$noticesPath='licenses/dependencies/'}}
    } | ConvertTo-Json -Depth 5 -Compress
    Push-Location (Join-Path $root 'desktop')
    try {
        Invoke-Checked node @('../node_modules/@tauri-apps/cli/tauri.js','build','--ci',
            '--target','x86_64-pc-windows-msvc','--bundles','nsis','--config',$config,'--','--locked')
    } finally {
        Pop-Location
    }
    $release = Join-Path $env:CARGO_TARGET_DIR 'x86_64-pc-windows-msvc/release'
    Copy-Item -LiteralPath (Join-Path $release 'AudioBox.exe') -Destination (Join-Path $Output 'AudioBox.exe')
    $installer = Get-ChildItem -LiteralPath (Join-Path $release 'bundle/nsis') -Filter ('AudioBox_' + $releaseVersion + '_x64-setup.exe') |
        Select-Object -First 1
    if (-not $installer) { throw 'Tauri did not produce the expected NSIS installer.' }
    Copy-Item -LiteralPath $installer.FullName -Destination (Join-Path $Output 'AudioBox-Setup-x64.exe')
    Get-FileHash -LiteralPath (Join-Path $Output 'AudioBox.exe'),(Join-Path $Output 'AudioBox-Setup-x64.exe')
} finally {
    Pop-Location
}
