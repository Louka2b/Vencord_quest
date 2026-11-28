param(
    [string]$VencordDir = $(if ($env:VENCORD_DIR) { $env:VENCORD_DIR } else { Join-Path $HOME "Vencord" })
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$TargetDir = Join-Path $VencordDir "src\userplugins\autoQuest"

if (-not (Test-Path (Join-Path $VencordDir "src"))) {
    Write-Error "Erreur : dossier Vencord introuvable dans '$VencordDir'. Passez -VencordDir C:\chemin\vers\Vencord ou définissez `$env:VENCORD_DIR."
    exit 1
}

New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null
$PluginFiles = @("index.tsx", "types.ts", "questRunner.ts", "QuestBadge.tsx", "style.css")
foreach ($File in $PluginFiles) {
    Copy-Item -Force (Join-Path $ScriptDir $File) (Join-Path $TargetDir $File)
}
Write-Host "Fichiers copiés dans $TargetDir"

Push-Location $VencordDir
try {
    pnpm build
    if ($LASTEXITCODE -ne 0) {
        throw "pnpm build a échoué (code $LASTEXITCODE)."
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
    Write-Host "Bundle Discord Desktop mis à jour dans $DiscordVencordDist"
} else {
    Write-Host "Aucun dossier Vencord injecté trouvé dans '$DiscordVencordDist'."
    Write-Host "Si Vencord n'est pas encore injecté dans Discord, exécutez 'pnpm inject' dans '$VencordDir'."
}

Write-Host "Build terminé. Quittez complètement Discord (icône barre des tâches -> Quitter Discord) puis relancez-le et activez AutoQuest."
