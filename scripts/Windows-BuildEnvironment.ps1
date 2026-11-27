# Optional project-local Rust and SDK files. A normal VS developer shell can build directly.
$toolchain = Join-Path (Split-Path -Parent $PSScriptRoot) 'builds/toolchain'
if (Test-Path -LiteralPath (Join-Path $toolchain 'cargo/bin/cargo.exe')) {
    $env:CARGO_HOME = Join-Path $toolchain 'cargo'
    $env:RUSTUP_HOME = Join-Path $toolchain 'rustup'
    $env:Path = (Join-Path $env:CARGO_HOME 'bin') + ';' + $env:Path
}
$sdk = Join-Path $toolchain 'winsdk/microsoft.windows.sdk.cpp/c'
$sdkLibs = Join-Path $toolchain 'winsdk/microsoft.windows.sdk.cpp.x64/c'
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
if ((Test-Path -LiteralPath $sdk) -and (Test-Path -LiteralPath $sdkLibs) -and (Test-Path -LiteralPath $vswhere)) {
    $linker = & $vswhere -latest -products '*' -find 'VC\Tools\MSVC\**\bin\Hostx64\x64\link.exe' | Select-Object -First 1
    if ($linker) {
        $bin = Split-Path -Parent $linker
        $msvc = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $bin))
        $sdkVersion = '10.0.26100.0'
        $env:Path = "$bin;$sdk\bin\$sdkVersion\x64;$env:Path"
        $env:LIB = "$msvc\lib\x64;$sdkLibs\um\x64;$sdkLibs\ucrt\x64"
        $env:INCLUDE = "$msvc\include;$sdk\Include\$sdkVersion\um;$sdk\Include\$sdkVersion\shared;$sdk\Include\$sdkVersion\ucrt"
    }
}
$env:CARGO_TARGET_DIR = Join-Path $toolchain 'cargo-target'
