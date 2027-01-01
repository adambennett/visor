# Builds the per-user installer: target\release\bundle\nsis\Visor_<version>_x64-setup.exe.
#   powershell -ExecutionPolicy RemoteSigned -File scripts\build.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
Push-Location $root
try {
    if (-not (Test-Path -LiteralPath 'node_modules')) { npm ci --no-audit --no-fund }
    # The program names source files in its error messages: shorten this PC's folders there, so no account name ships.
    $env:CARGO_ENCODED_RUSTFLAGS = @(
        "--remap-path-prefix=$(Join-Path $env:USERPROFILE '.cargo')=cargo"
        "--remap-path-prefix=$(Join-Path $env:USERPROFILE '.rustup')=rustup"
        "--remap-path-prefix=$root=visor"
    ) -join [char]0x1f
    npx tauri build
    if ($LASTEXITCODE -ne 0) { throw "tauri build failed (exit $LASTEXITCODE)" }
    Get-ChildItem 'target\release\bundle\nsis\*.exe' | Select-Object FullName, Length
} finally {
    Pop-Location
}
