# AutoQuest — Vencord Plugin

A **100% standalone** Vencord plugin (zero dependencies on other plugins) based on [`aamiaa/204cd9d42013ded9faf646fae7f89fbb`](https://gist.github.com/aamiaa/204cd9d42013ded9faf646fae7f89fbb) that automatically accepts and completes Discord quests on **macOS, Linux, and Windows** (official Discord Desktop client), and shows a DM-style notification badge when a reward is ready to claim.

> [!CAUTION]
> **Important Warning (Discord Terms of Service):**
> As noted in the original gist, Discord detects and suspends quest access for accounts caught automating quest completion (especially since August 2026). Auto-enrolling may also trigger a captcha on some accounts. **Use this plugin at your own risk.**

## Features

- **Auto-accept** newly available quests (detected on login, quest refreshes, and configurable polling).
- **Cross-platform auto-completion (macOS, Linux, Windows)** for supported task types:
  - `WATCH_VIDEO` & `WATCH_VIDEO_ON_MOBILE`
  - `ACHIEVEMENT_IN_ACTIVITY` (interactive Launch Quest / mini-game quests via native Electron IPC)
  - `PLAY_ON_DESKTOP` & `PLAY_ON_DESKTOP_V2` (requires Discord Desktop; automatically matches `darwin`, `linux`, or `win32` executable paths)
  - `STREAM_ON_DESKTOP` (optional, disabled by default — requires streaming any window in a voice channel with 1+ other person)
  - `PLAY_ACTIVITY`
- **Live active indicator (green dot)**:
  - A **pulsing green dot** appears next to the **Quests** entry in the DM sidebar and on the server-list **Quests** button whenever AutoQuest is actively completing a quest.
- **Force Quests button at the top of the Quests page (`/quest-home`)**:
  - Displays a **Force Quests** button directly at the top of `/quest-home` to immediately enroll and run all currently available quests (or shows live progress with a **Stop** button while running).
- **DM-style reward notification**:
  - **Quests** icon in the server list with a white unread pill and red numeric badge (`1`, `2`, ...) as soon as rewards are ready to claim (clicking opens `/quest-home`).
  - Red numeric badge on the **Quests** link in the DM sidebar.
  - Clickable Vencord notification + DM sound when a quest finishes (toggleable in settings).

## Settings

In **Discord Settings → Vencord → Plugins → AutoQuest**:

- `autoAccept`: Automatically accept newly available quests (default: `true`)
- `autoComplete`: Automatically complete accepted quests (default: `true`)
- `orbsOnly`: Only accept and complete quests that reward Discord Orbs (default: `false`)
- `completeStreamQuests`: Include `STREAM_ON_DESKTOP` quests (default: `false`)
- `activityStepDelaySeconds`: Average delay in seconds between mini-game quest progress steps (`0` = instant, default: `15`)
- `pollIntervalMinutes`: Quest check interval in minutes (default: `30`)
- `badgeVisibility`: Show Quests icon in the server list (`unclaimed` / `active` [default] / `always`)
- `desktopNotification`: Show a Vencord notification when a quest is ready to claim (default: `true`)
- `playNotificationSound`: Play a DM notification sound when a quest is ready to claim (default: `true`)
- `autoUpdate`: Automatically check for and install AutoQuest updates from GitHub (`Louka2b/Vencord_quest`) on startup, rebuild Vencord, and redeploy to Discord Desktop (default: `true`)
- **Check for Updates Now**: Manual update button in plugin settings

## Installation (Discord Desktop only, not Vesktop)

The install scripts automatically detect an existing Vencord clone (or clone `Vendicated/Vencord` into `~/Vencord` if missing), install dependencies, build, and deploy to Discord Desktop's standard config folder (including Fedora native/Flatpak, Ubuntu/Arch, macOS, and Windows).

### macOS & Linux (Fedora, Ubuntu, Arch, Flatpak, Snap)

```bash
chmod +x install.sh
./install.sh
```

Optionally override the Vencord path with `VENCORD_DIR=/path/to/Vencord ./install.sh`.

### Windows

**Easiest (1-click):** Double-click **`install.bat`** in File Explorer.

Or in **PowerShell**:

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

(Optionally pass `-VencordDir C:\path\to\Vencord`, or run `./install.sh` via Git Bash.)

---

If Vencord was not injected into your Discord Desktop client yet, the installer will offer to run `pnpm inject` automatically.
Finally, **fully quit Discord** (`Cmd+Q` on macOS, system tray right-click → *Quit Discord* on Windows/Linux), relaunch Discord, and enable **AutoQuest** in **Settings → Vencord → Plugins**.
