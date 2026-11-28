param(
    [string]$VencordDir = $(if ($env:VENCORD_DIR) { $env:VENCORD_DIR } else { Join-Path $HOME "Vencord" })
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$TargetDir = Join-Path $VencordDir "src\userplugins\autoQuest"

if (-not (Test-Path (Join-Path $VencordDir "src"))) {
    Write-Error "Error: Vencord directory not found at '$VencordDir'. Pass -VencordDir C:\path\to\Vencord or set `$env:VENCORD_DIR."
    exit 1
}

New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null
$PluginFiles = @("index.tsx", "types.ts", "questRunner.ts", "QuestBadge.tsx", "style.css")
foreach ($File in $PluginFiles) {
    Copy-Item -Force (Join-Path $ScriptDir $File) (Join-Path $TargetDir $File)
}
Write-Host "Plugin files copied to $TargetDir"

Push-Location $VencordDir
try {
    pnpm build
    if ($LASTEXITCODE -ne 0) {
        throw "pnpm build failed (exit code $LASTEXITCODE)."
    }
} finally {
    Pop-Location
}

$DiscordVencordDist = if ($env:APPDATA) { Join-Path $env:APPDATA "Vencord\dist" } else { $null }
if ($DiscordVencordDist -and (Test-Path $DiscordVencordDist)) {
    $BundleFiles = @(
        "patcher.js",
        "patcher.js.LEGAL.txt",
        "patcher.js.map",
        "preload.js",
        "preload.js.map",
        "renderer.js",
        "renderer.js.LEGAL.txt",
        "renderer.js.map",
        "renderer.css",
        "renderer.css.map"
    )
    foreach ($File in $BundleFiles) {
        Copy-Item -Force (Join-Path $VencordDir "dist\$File") (Join-Path $DiscordVencordDist $File)
    }
    Write-Host "Updated Discord Desktop bundle in $DiscordVencordDist"
} else {
    Write-Host "No existing Vencord-injected Discord Desktop dist folder found at '$DiscordVencordDist'."
    Write-Host "If Vencord is not injected into Discord Desktop yet, run 'pnpm inject' inside '$VencordDir'."
}

Write-Host "Build complete. Fully quit Discord (system tray -> Quit Discord), relaunch it, and enable AutoQuest."
