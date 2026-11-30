param(
    [string]$VencordDir = ""
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Write-Error "Error: git is required. Install Git for Windows first."
    exit 1
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Error "Error: Node.js (>= 22) is required. Install Node.js first."
    exit 1
}

$UseCorepack = $false
$UseNpx = $false
if (Get-Command pnpm -ErrorAction SilentlyContinue) {
    # Native pnpm available
} elseif (Get-Command corepack -ErrorAction SilentlyContinue) {
    $UseCorepack = $true
} elseif (Get-Command npx -ErrorAction SilentlyContinue) {
    $UseNpx = $true
} else {
    Write-Error "Error: pnpm is required. Install it with: npm install -g pnpm"
    exit 1
}

function Invoke-Pnpm {
    param([Parameter(ValueFromRemainingArguments = $true)][string[]]$Args)
    if ($UseCorepack) {
        & corepack pnpm @Args
    } elseif ($UseNpx) {
        & npx --yes pnpm @Args
    } else {
        & pnpm @Args
    }
    if ($LASTEXITCODE -ne 0) {
        throw "pnpm $($Args -join ' ') failed (exit code $LASTEXITCODE)."
    }
}

if (-not $VencordDir) {
    if ($env:VENCORD_DIR) {
        $VencordDir = $env:VENCORD_DIR
    } else {
        $Candidates = @(
            (Join-Path $HOME "Vencord"),
            (Join-Path $HOME "vencord"),
            (Join-Path $HOME "Documents\Vencord")
        )
        if ($env:LOCALAPPDATA) {
            $Candidates += (Join-Path $env:LOCALAPPDATA "Vencord-src")
        }
        $Found = $Candidates | Where-Object {
            (Test-Path (Join-Path $_ "src")) -and (Test-Path (Join-Path $_ "package.json"))
        } | Select-Object -First 1

        $VencordDir = if ($Found) { $Found } else { Join-Path $HOME "Vencord" }
    }
}

if (-not (Test-Path (Join-Path $VencordDir "src"))) {
    Write-Host "Vencord source not found — cloning Vendicated/Vencord into '$VencordDir'..."
    $ParentDir = Split-Path -Parent $VencordDir
    if ($ParentDir) { New-Item -ItemType Directory -Force -Path $ParentDir | Out-Null }
    & git clone --depth 1 https://github.com/Vendicated/Vencord.git $VencordDir
    if ($LASTEXITCODE -ne 0) {
        throw "git clone failed (exit code $LASTEXITCODE)."
    }
}

$TargetDir = Join-Path $VencordDir "src\userplugins\autoQuest"
New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null

$ScriptFull = [System.IO.Path]::GetFullPath($ScriptDir).TrimEnd('\')
$TargetFull = [System.IO.Path]::GetFullPath($TargetDir).TrimEnd('\')

if ($ScriptFull -ne $TargetFull) {
    $PluginFiles = @("index.tsx", "native.ts", "types.ts", "questRunner.ts", "QuestBadge.tsx", "style.css")
    foreach ($File in $PluginFiles) {
        Copy-Item -Force (Join-Path $ScriptDir $File) (Join-Path $TargetDir $File)
    }
    Write-Host "Plugin files copied to $TargetDir"
}

try {
    $LocalSha = (& git -C $ScriptDir rev-parse HEAD 2>$null).Trim()
    if ($LocalSha -match "^[0-9a-fA-F]{40}$") {
        Set-Content -Path (Join-Path $TargetDir ".autoquest-version") -Value $LocalSha -Encoding UTF8
    }
} catch {
    # Ignore if installer folder is not a git checkout
}

Push-Location $VencordDir
try {
    if (-not (Test-Path (Join-Path $VencordDir "node_modules"))) {
        Write-Host "Installing Vencord dependencies..."
        Invoke-Pnpm install
    }
    Invoke-Pnpm build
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
    $Answer = Read-Host "Run Vencord installer now to inject into Discord Desktop? [Y/n]"
    if ([string]::IsNullOrWhiteSpace($Answer) -or $Answer -match "^[Yy]") {
        Push-Location $VencordDir
        try {
            Invoke-Pnpm inject
        } finally {
            Pop-Location
        }
    } else {
        Write-Host "Skipped injection. Run 'pnpm inject' inside '$VencordDir' when ready."
    }
}

Write-Host "Build complete. Fully quit Discord (system tray -> Quit Discord), relaunch it, and enable AutoQuest."
