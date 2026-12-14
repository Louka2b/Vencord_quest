[CmdletBinding(PositionalBinding = $false)]
param(
    [string]$VencordDir = "",
    [string]$VesktopDir = "",
    [switch]$Vesktop,
    [switch]$Discord,
    [switch]$All,
    [switch]$Help,
    [Parameter(ValueFromRemainingArguments = $true)][string[]]$ExtraArgs
)

$ErrorActionPreference = "Stop"

function Show-Usage {
    Write-Host "Usage: install.ps1 [options]"
    Write-Host ""
    Write-Host "Options:"
    Write-Host "  --vesktop / -Vesktop         Configure Vesktop to load this Vencord + AutoQuest build"
    Write-Host "  --discord / -Discord         Deploy to official Discord Desktop (default when no target flag is set)"
    Write-Host "  --all / -All                 Deploy to both Discord Desktop and Vesktop"
    Write-Host "  --vencord-dir <path>         Override Vencord source directory (or set VENCORD_DIR)"
    Write-Host "  --vesktop-dir <path>         Override Vesktop config directory (or set VESKTOP_DIR)"
    Write-Host "  --help / -Help               Show this help message"
}

if ($ExtraArgs) {
    for ($i = 0; $i -lt $ExtraArgs.Count; $i++) {
        $Arg = $ExtraArgs[$i]
        if ([string]::IsNullOrWhiteSpace($Arg)) { continue }

        if ($Arg -eq "--vesktop" -or $Arg -eq "-vesktop") {
            $Vesktop = $true
        } elseif ($Arg -eq "--discord" -or $Arg -eq "-discord") {
            $Discord = $true
        } elseif ($Arg -eq "--all" -or $Arg -eq "-all") {
            $All = $true
        } elseif ($Arg -eq "--help" -or $Arg -eq "-h" -or $Arg -eq "/?") {
            $Help = $true
        } elseif ($Arg -eq "--vencord-dir") {
            if ($i + 1 -ge $ExtraArgs.Count -or [string]::IsNullOrWhiteSpace($ExtraArgs[$i + 1])) {
                Write-Host "Error: --vencord-dir requires a path argument." -ForegroundColor Red
                exit 1
            }
            $i++
            $VencordDir = $ExtraArgs[$i]
        } elseif ($Arg -like "--vencord-dir=*") {
            $VencordDir = $Arg.Substring("--vencord-dir=".Length)
            if ([string]::IsNullOrWhiteSpace($VencordDir)) {
                Write-Host "Error: --vencord-dir requires a non-empty path." -ForegroundColor Red
                exit 1
            }
        } elseif ($Arg -eq "--vesktop-dir") {
            if ($i + 1 -ge $ExtraArgs.Count -or [string]::IsNullOrWhiteSpace($ExtraArgs[$i + 1])) {
                Write-Host "Error: --vesktop-dir requires a path argument." -ForegroundColor Red
                exit 1
            }
            $i++
            $VesktopDir = $ExtraArgs[$i]
        } elseif ($Arg -like "--vesktop-dir=*") {
            $VesktopDir = $Arg.Substring("--vesktop-dir=".Length)
            if ([string]::IsNullOrWhiteSpace($VesktopDir)) {
                Write-Host "Error: --vesktop-dir requires a non-empty path." -ForegroundColor Red
                exit 1
            }
        } elseif ($Arg.StartsWith("-")) {
            Write-Host "Error: Unknown option '$Arg'." -ForegroundColor Red
            Show-Usage
            exit 1
        } elseif (-not $VencordDir) {
            # Backwards-compatible positional VencordDir argument
            $VencordDir = $Arg
        } else {
            Write-Host "Error: Unexpected argument '$Arg'." -ForegroundColor Red
            Show-Usage
            exit 1
        }
    }
}

if ($Help) {
    Show-Usage
    exit 0
}

$TargetDiscord = [bool]$Discord -or [bool]$All
$TargetVesktop = [bool]$Vesktop -or [bool]$All
if (-not $TargetDiscord -and -not $TargetVesktop) {
    $TargetDiscord = $true
}

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path

function Add-PathIfExists {
    param([string]$Dir)
    if (-not $Dir -or -not (Test-Path $Dir)) { return }
    $Parts = ($env:PATH -split ";") | Where-Object { $_ }
    if ($Parts -notcontains $Dir) {
        $env:PATH = "$Dir;$env:PATH"
    }
}

# Refresh PATH from Windows Registry so newly installed Node/Git/pnpm work without reopening terminal
try {
    $MachinePath = [Environment]::GetEnvironmentVariable("Path", "Machine")
    $UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
    $Combined = @($MachinePath, $UserPath, $env:PATH) -join ";"
    $UniqueParts = ($Combined -split ";") | Where-Object { $_ -and $_.Trim() -ne "" } | Select-Object -Unique
    $env:PATH = $UniqueParts -join ";"
} catch {
    # Ignore registry read errors
}

foreach ($CandidatePath in @(
    (Join-Path $env:ProgramFiles "nodejs"),
    (Join-Path ${env:ProgramFiles(x86)} "nodejs"),
    (Join-Path $env:ProgramFiles "Git\cmd"),
    (Join-Path $env:ProgramFiles "Git\bin"),
    $(if ($env:APPDATA) { Join-Path $env:APPDATA "npm" }),
    $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA "pnpm" }),
    $(if ($env:NVM_SYMLINK) { $env:NVM_SYMLINK }),
    (Join-Path $HOME ".volta\bin"),
    $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA "Volta\bin" }),
    (Join-Path $HOME ".bun\bin"),
    (Join-Path $HOME "scoop\shims")
)) {
    Add-PathIfExists $CandidatePath
}

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Write-Host "Error: git is required. Install Git for Windows:" -ForegroundColor Red
    Write-Host "  winget install Git.Git"
    exit 1
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Host "Error: Node.js (>= 22) is required. Install Node.js LTS:" -ForegroundColor Red
    Write-Host "  winget install OpenJS.NodeJS.LTS"
    exit 1
}

$NodeVersionRaw = (& node -p "process.versions.node" 2>$null).Trim()
$NodeMajor = 0
if ($NodeVersionRaw -match "^(\d+)") {
    $NodeMajor = [int]$Matches[1]
}
if ($NodeMajor -lt 22) {
    Write-Host "Error: Node.js >= 22 is required (found $NodeVersionRaw). Update Node.js:" -ForegroundColor Red
    Write-Host "  winget install OpenJS.NodeJS.LTS"
    exit 1
}

$PnpmMode = ""
if (Get-Command pnpm -ErrorAction SilentlyContinue) {
    $PnpmMode = "pnpm"
} elseif (Get-Command npx -ErrorAction SilentlyContinue) {
    $PnpmMode = "npx"
} elseif (Get-Command corepack -ErrorAction SilentlyContinue) {
    $PnpmMode = "corepack"
} else {
    Write-Host "Error: pnpm is required. Install it with: npm install -g pnpm" -ForegroundColor Red
    exit 1
}

function Invoke-Pnpm {
    param([Parameter(ValueFromRemainingArguments = $true)][string[]]$PnpmArgs)
    if ($PnpmMode -eq "pnpm") {
        & pnpm @PnpmArgs
    } elseif ($PnpmMode -eq "npx") {
        & npx --yes pnpm @PnpmArgs
    } else {
        & corepack pnpm @PnpmArgs
    }
    if ($LASTEXITCODE -ne 0) {
        throw "pnpm $($PnpmArgs -join ' ') failed (exit code $LASTEXITCODE)."
    }
}

function Stop-DiscordProcesses {
    $Names = @("Discord", "DiscordPTB", "DiscordCanary")
    $Running = Get-Process -Name $Names -ErrorAction SilentlyContinue
    if ($Running) {
        Write-Host "Closing running Discord Desktop process(es) to avoid file locks..."
        $Running | Stop-Process -Force -ErrorAction SilentlyContinue
        Start-Sleep -Seconds 2
    }
}

function Stop-VesktopProcesses {
    $Running = Get-Process -Name "Vesktop" -ErrorAction SilentlyContinue
    if ($Running) {
        Write-Host "Closing running Vesktop process(es) before updating state.json..."
        $Running | Stop-Process -Force -ErrorAction SilentlyContinue
        Start-Sleep -Seconds 2
    }
}

function Get-DiscordVencordDistDirs {
    $Result = New-Object System.Collections.Generic.List[string]

    foreach ($Dir in @(
        $(if ($env:APPDATA) { Join-Path $env:APPDATA "Vencord\dist" }),
        $(if ($env:APPDATA) { Join-Path $env:APPDATA "VencordData\dist" }),
        $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA "Vencord\dist" })
    )) {
        if ($Dir -and (Test-Path $Dir) -and (-not $Result.Contains($Dir))) {
            $Result.Add($Dir)
        }
    }

    if ($env:LOCALAPPDATA) {
        foreach ($Channel in @("Discord", "DiscordPTB", "DiscordCanary")) {
            $ChannelRoot = Join-Path $env:LOCALAPPDATA $Channel
            if (-not (Test-Path $ChannelRoot)) { continue }

            $Asars = Get-ChildItem -Path $ChannelRoot -Filter "app.asar" -Recurse -Depth 3 -ErrorAction SilentlyContinue
            foreach ($Asar in $Asars) {
                try {
                    $Bytes = [System.IO.File]::ReadAllBytes($Asar.FullName)
                    $Text = [System.Text.Encoding]::UTF8.GetString($Bytes)
                    if ($Text -match 'require\("([^"\r\n]+patcher\.js)"\)') {
                        $PatcherPath = $Matches[1] -replace '\\\\', '\'
                        $DistDir = Split-Path -Parent $PatcherPath
                        if ($DistDir -and (Test-Path $DistDir) -and (-not $Result.Contains($DistDir))) {
                            $Result.Add($DistDir)
                        }
                    }
                } catch {
                    # Ignore unreadable asar files
                }
            }
        }
    }

    return $Result
}

function Get-VesktopDataDirs {
    param([string]$OverrideDir)

    $Result = New-Object System.Collections.Generic.List[string]
    $Explicit = if ($OverrideDir) {
        $OverrideDir
    } elseif ($env:VESKTOP_DIR) {
        $env:VESKTOP_DIR
    } elseif ($env:VENCORD_USER_DATA_DIR) {
        $env:VENCORD_USER_DATA_DIR
    } else {
        ""
    }

    if ($Explicit) {
        New-Item -ItemType Directory -Force -Path $Explicit | Out-Null
        $Result.Add($Explicit)
        return $Result
    }

    $CandidateDirs = New-Object System.Collections.Generic.List[string]
    if ($env:APPDATA) {
        $CandidateDirs.Add((Join-Path $env:APPDATA "vesktop"))
    }
    if ($env:LOCALAPPDATA) {
        $CandidateDirs.Add((Join-Path $env:LOCALAPPDATA "Programs\vesktop\Data"))
        $CandidateDirs.Add((Join-Path $env:LOCALAPPDATA "vesktop\Data"))
    }
    $CandidateDirs.Add((Join-Path $HOME "scoop\persist\vesktop\Data"))

    foreach ($Dir in $CandidateDirs) {
        if ($Dir -and (Test-Path $Dir) -and (-not $Result.Contains($Dir))) {
            $Result.Add($Dir)
        }
    }

    if ($Result.Count -eq 0 -and $env:APPDATA) {
        $ExeCandidates = @(
            $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA "Programs\vesktop\Vesktop.exe" }),
            $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA "vesktop\Vesktop.exe" }),
            $(if ($env:ProgramFiles) { Join-Path $env:ProgramFiles "Vesktop\Vesktop.exe" }),
            (Join-Path $HOME "scoop\apps\vesktop\current\Vesktop.exe")
        )
        $HasExe = $ExeCandidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
        if ($HasExe) {
            $DefaultVesktopDir = Join-Path $env:APPDATA "vesktop"
            New-Item -ItemType Directory -Force -Path $DefaultVesktopDir | Out-Null
            $Result.Add($DefaultVesktopDir)
        }
    }

    return $Result
}

if (-not $VencordDir) {
    if ($env:VENCORD_DIR) {
        $VencordDir = $env:VENCORD_DIR
    } else {
        # Check if user cloned AutoQuest directly inside Vencord\src\userplugins\...
        $ParentCandidate = Resolve-Path (Join-Path $ScriptDir "..\..\..") -ErrorAction SilentlyContinue
        if ($ParentCandidate -and (Test-Path (Join-Path $ParentCandidate.Path "package.json")) -and (Test-Path (Join-Path $ParentCandidate.Path "src\plugins"))) {
            $VencordDir = $ParentCandidate.Path
        } else {
            $Candidates = @(
                (Join-Path $HOME "Vencord"),
                (Join-Path $HOME "vencord"),
                (Join-Path $HOME "Documents\Vencord"),
                (Join-Path $HOME "Desktop\Vencord"),
                "C:\Vencord"
            )
            if ($env:LOCALAPPDATA) {
                $Candidates += (Join-Path $env:LOCALAPPDATA "Vencord-src")
                $Candidates += (Join-Path $env:LOCALAPPDATA "VencordSrc")
            }
            $Found = $Candidates | Where-Object {
                (Test-Path (Join-Path $_ "src\plugins")) -and (Test-Path (Join-Path $_ "package.json"))
            } | Select-Object -First 1

            $VencordDir = if ($Found) { $Found } else { Join-Path $HOME "Vencord" }
        }
    }
}

if (-not (Test-Path (Join-Path $VencordDir "src"))) {
    Write-Host "Vencord source not found - cloning Vendicated/Vencord into '$VencordDir'..."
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

if ($ScriptFull -ine $TargetFull) {
    $PluginFiles = @("index.tsx", "native.ts", "types.ts", "questRunner.ts", "orbsShop.ts", "QuestBadge.tsx", "OrbsShopWidget.tsx", "style.css")
    foreach ($File in $PluginFiles) {
        Copy-Item -Force (Join-Path $ScriptDir $File) (Join-Path $TargetDir $File)
    }
    Write-Host "Plugin files copied to $TargetDir"
}

try {
    $PrevEap = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    $LocalSha = (& git -C $ScriptDir rev-parse HEAD 2>$null)
    $ErrorActionPreference = $PrevEap
    if ($LocalSha) {
        $LocalSha = $LocalSha.Trim()
        if ($LocalSha -match "^[0-9a-fA-F]{40}$") {
            $Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
            [System.IO.File]::WriteAllText((Join-Path $TargetDir ".autoquest-version"), "$LocalSha`n", $Utf8NoBom)
        }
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

$BuiltDistFull = [System.IO.Path]::GetFullPath((Join-Path $VencordDir "dist")).TrimEnd('\')

if ($TargetDiscord) {
    Stop-DiscordProcesses

    $DistDirs = Get-DiscordVencordDistDirs
    $Deployed = $false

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

    foreach ($DistDir in $DistDirs) {
        $DistFull = [System.IO.Path]::GetFullPath($DistDir).TrimEnd('\')
        if ($DistFull -ieq $BuiltDistFull) {
            Write-Host "Discord Desktop already uses dev bundle at $DistDir"
            $Deployed = $true
            continue
        }

        foreach ($File in $BundleFiles) {
            $SrcFile = Join-Path $VencordDir "dist\$File"
            if (Test-Path $SrcFile) {
                Copy-Item -Force $SrcFile (Join-Path $DistDir $File)
            }
        }
        Write-Host "Updated Discord Desktop bundle in $DistDir"
        $Deployed = $true
    }

    if (-not $Deployed) {
        $DefaultDist = if ($env:APPDATA) { Join-Path $env:APPDATA "Vencord\dist" } else { "Vencord\dist" }
        Write-Host "No existing Vencord-injected Discord Desktop dist folder found (checked '$DefaultDist' and Discord app.asar)."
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
}

if ($TargetVesktop) {
    $RequiredVesktopFiles = @(
        "vencordDesktopMain.js",
        "vencordDesktopPreload.js",
        "vencordDesktopRenderer.js",
        "vencordDesktopRenderer.css"
    )
    foreach ($ReqFile in $RequiredVesktopFiles) {
        $ReqPath = Join-Path $BuiltDistFull $ReqFile
        if (-not (Test-Path $ReqPath)) {
            Write-Host "Error: Expected Vesktop build output '$ReqPath' was not found." -ForegroundColor Red
            exit 1
        }
    }

    $VesktopDirs = Get-VesktopDataDirs -OverrideDir $VesktopDir
    if ($VesktopDirs.Count -eq 0) {
        Write-Host "Error: Could not find a Vesktop installation or config folder." -ForegroundColor Red
        Write-Host "Launch Vesktop once so its config folder is created, or pass --vesktop-dir <path>."
        exit 1
    }

    Stop-VesktopProcesses

    $PrevStateFileEnv = $env:STATE_FILE
    $PrevTargetVencordEnv = $env:TARGET_VENCORD_DIR
    try {
        foreach ($VDir in $VesktopDirs) {
            $StatePath = Join-Path $VDir "state.json"
            $env:STATE_FILE = $StatePath
            $env:TARGET_VENCORD_DIR = $BuiltDistFull
            & node -e '
                const fs = require("fs");
                const stateFile = process.env.STATE_FILE;
                const vencordDir = process.env.TARGET_VENCORD_DIR;
                let state = {};
                if (fs.existsSync(stateFile)) {
                    const raw = fs.readFileSync(stateFile, "utf8").replace(/^\uFEFF/, "").trim();
                    if (raw.length > 0) {
                        const parsed = JSON.parse(raw);
                        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                            state = parsed;
                        }
                    }
                }
                state.vencordDir = vencordDir;
                const tmpFile = stateFile + ".tmp";
                fs.writeFileSync(tmpFile, JSON.stringify(state, null, 4) + "\n", "utf8");
                fs.renameSync(tmpFile, stateFile);
            '
            if ($LASTEXITCODE -ne 0) {
                throw "Failed to update Vesktop state.json at '$StatePath'."
            }
            Write-Host "Configured Vesktop in $VDir (vencordDir=$BuiltDistFull)"
        }
    } finally {
        $env:STATE_FILE = $PrevStateFileEnv
        $env:TARGET_VENCORD_DIR = $PrevTargetVencordEnv
    }
}

Write-Host ""
if ($TargetDiscord -and $TargetVesktop) {
    Write-Host "Build complete! Launch Discord Desktop and Vesktop, then enable AutoQuest in Settings -> Vencord -> Plugins." -ForegroundColor Green
} elseif ($TargetVesktop) {
    Write-Host "Vesktop setup complete! Launch Vesktop and enable AutoQuest in Settings -> Vencord -> Plugins." -ForegroundColor Green
} else {
    Write-Host "Build complete! Launch Discord Desktop and enable AutoQuest in Settings -> Vencord -> Plugins." -ForegroundColor Green
}
