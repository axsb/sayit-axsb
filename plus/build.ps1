# SayIt-Plus: build the Windows installer (NSIS) with the fork's settings.
#
# SAYIT_DEFAULT_SERVER_URL is read at build time by vite.config.ts (frontend) and net_policy.rs (Rust).
# Pointing it at an unreachable local address means: no built-in server, so update checks, notice banner,
# server mode and update downloads go nowhere unless the user enters an own https server.
$ErrorActionPreference = 'Stop'
$env:SAYIT_DEFAULT_SERVER_URL = 'http://127.0.0.1:9'
$env:CMAKE_POLICY_VERSION_MINIMUM = '3.5'

Push-Location (Join-Path $PSScriptRoot '..\client')
try {
    npm ci --registry=https://registry.npmjs.org/ --replace-registry-host=always
    if ($LASTEXITCODE) { throw 'npm ci failed' }
    npm run tauri -- build --bundles nsis
    if ($LASTEXITCODE) { throw 'tauri build failed' }
    Get-ChildItem 'src-tauri\target\release\bundle\nsis\*-setup.exe' | Sort-Object LastWriteTime | Select-Object -Last 1 FullName
} finally {
    Pop-Location
}
