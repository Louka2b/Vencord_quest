# AutoQuest — Vencord Plugin

A **100% standalone** Vencord plugin (zero dependencies on other plugins) based on [`aamiaa/204cd9d42013ded9faf646fae7f89fbb`](https://gist.github.com/aamiaa/204cd9d42013ded9faf646fae7f89fbb) that automatically accepts and completes Discord quests on **macOS, Linux, and Windows** (both **Discord Desktop** and **Vesktop**), and shows a DM-style notification badge when a reward is ready to claim.

> [!CAUTION]
> **Important Warning (Discord Terms of Service):**
> As noted in the original gist, Discord detects and suspends quest access for accounts caught automating quest completion (especially since August 2026). Auto-enrolling may also trigger a captcha on some accounts. **Use this plugin at your own risk.**

## Features

- **Auto-accept** newly available quests (detected on login, quest refreshes, and configurable polling).
- **Cross-platform auto-completion (macOS, Linux, Windows — Discord Desktop & Vesktop)** for supported task types:
  - `WATCH_VIDEO` & `WATCH_VIDEO_ON_MOBILE`
  - `ACHIEVEMENT_IN_ACTIVITY` (interactive Launch Quest / mini-game quests via native Electron IPC)
  - `PLAY_ON_DESKTOP` & `PLAY_ON_DESKTOP_V2` (uses native game spoofing on Discord Desktop, or direct API heartbeat fallback on Vesktop)
  - `STREAM_ON_DESKTOP` (optional, disabled by default — requires Discord Desktop and streaming any window in a voice channel with 1+ other person)
  - `PLAY_ACTIVITY`
- **Live active indicator (green dot)**:
  - A **pulsing green dot** appears next to the **Quests** entry in the DM sidebar and on the server-list **Quests** button whenever AutoQuest is actively completing a quest.
- **Force Quests button at the top of the Quests page (`/quest-home`)**:
  - Displays a **Force Quests** button directly at the top of `/quest-home` to immediately enroll and run all currently available quests (or shows live progress with a **Stop** button while running).
- **Orbs Shop Nitro Bulk Buyer (`/shop?tab=orbs` & `#itemSkuId=1298745361602449479`)**:
  - Adds a **Buy Nitro (Orbs)** control with a quantity slider (`1..max` affordable) and **Buy All** button in the Orbs Shop top bar and inside the 1-Day Nitro Credit (500 Orbs) modal to redeem multiple credits cleanly with progress tracking, rate-limit handling, and a **Stop** button.
- **DM-style reward notification**:
  - **Quests** icon in the server list with a white unread pill and red numeric badge (`1`, `2`, ...) as soon as rewards are ready to claim (clicking opens `/quest-home`).
  - Red numeric badge on the **Quests** link in the DM sidebar.
  - Clickable Vencord notification + DM sound when a quest finishes (toggleable in settings).

## Settings

In **Settings → Vencord → Plugins → AutoQuest**:

- `autoAccept`: Automatically accept newly available quests (default: `true`)
- `autoComplete`: Automatically complete accepted quests (default: `true`)
- `orbsOnly`: Only accept and complete quests that reward Discord Orbs (default: `false`)
- `completeStreamQuests`: Include `STREAM_ON_DESKTOP` quests (default: `false`)
- `activityStepDelaySeconds`: Average delay in seconds between mini-game quest progress steps (`0` = instant, default: `15`)
- `pollIntervalMinutes`: Quest check interval in minutes (default: `30`)
- `badgeVisibility`: Show Quests icon in the server list (`unclaimed` / `active` [default] / `always`)
- `desktopNotification`: Show a Vencord notification when a quest is ready to claim (default: `true`)
- `playNotificationSound`: Play a DM notification sound when a quest is ready to claim (default: `true`)
- `autoUpdate`: Automatically check for and install AutoQuest updates from GitHub (`Louka2b/Vencord_quest`) on startup, rebuild Vencord, and redeploy to Discord Desktop / Vesktop (default: `true`)
- **Check for Updates Now**: Manual update button in plugin settings

## Installation

The install scripts automatically detect an existing Vencord clone (or clone `Vendicated/Vencord` into `~/Vencord` if missing), install dependencies, and build Vencord with AutoQuest.

By default (without flags), the installer targets **Discord Desktop only**. Pass `--vesktop` to configure **Vesktop** (or `--all` for both).

### macOS & Linux (Bazzite, Fedora, Ubuntu, Arch, Flatpak, Snap)

Prerequisites: `git`, `Node.js >= 22`, and `pnpm`:

- **Bazzite / Fedora Atomic (Silverblue/Kinoite):** `brew install node pnpm` (Homebrew paths are detected automatically)
- **Fedora:** `sudo dnf install git nodejs npm && npm install -g pnpm`
- **Ubuntu / Debian:** Ubuntu's default `apt` Node package is older than 22, so install Node 22+ first (e.g. via NodeSource `setup_22.x` or `nvm install 22`), then `npm install -g pnpm`

```bash
chmod +x install.sh

# Discord Desktop only (default — supports native and Flatpak Discord)
./install.sh

# Vesktop (auto-detects native, Flatpak dev.vencord.Vesktop, and Snap)
./install.sh --vesktop

# Both Discord Desktop and Vesktop
./install.sh --all
```

> [!NOTE]
> **Flatpak Notes (Bazzite / Fedora / Ubuntu):**
> - **Flatpak Vesktop (`dev.vencord.Vesktop`):** `./install.sh --vesktop` automatically copies the built `vencordDesktop*` bundle into `~/.var/app/dev.vencord.Vesktop/config/vesktop/vencord-dist` (inside the sandbox) and configures `state.json`.
> - **Flatpak Discord (`com.discordapp.Discord`):** `./install.sh` automatically grants read-only Flatpak filesystem access (`flatpak override --user --filesystem=<dist>:ro`) if the Vencord bundle lives outside `~/.var/app/...`.
> - **Updating inside Flatpak:** Because Flatpak sandboxes cannot invoke host `pnpm`, update Flatpak installs by re-running `./install.sh --vesktop` (or `./install.sh`) from your host terminal after `git pull`.

Optional overrides: `--vencord-dir /path/to/Vencord` (or `VENCORD_DIR=...`) and `--vesktop-dir /path/to/vesktop`.

### Windows

**Discord Desktop (1-click):** Double-click **`install.bat`** in File Explorer, or run in **PowerShell**:

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

**Vesktop:** Run from PowerShell or Command Prompt (or via Git Bash `./install.sh --vesktop`):

```powershell
.\install.bat --vesktop
```

Or in **PowerShell**:

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1 --vesktop
```

(Pass `--all` to deploy to both Discord Desktop and Vesktop, or `--vencord-dir C:\path\to\Vencord` / `--vesktop-dir C:\path\to\vesktop` to override paths.)

---

If targeting Discord Desktop and Vencord was not injected yet, the installer will offer to run `pnpm inject` automatically.
Finally, **fully quit Discord / Vesktop** (`Cmd+Q` on macOS, system tray right-click → *Quit* on Windows/Linux), relaunch, and enable **AutoQuest** in **Settings → Vencord → Plugins**.
