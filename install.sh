#!/usr/bin/env bash
if [ -z "${BASH_VERSION:-}" ] || [ "${POSIXLY_CORRECT+set}" = "set" ]; then
    if command -v bash >/dev/null 2>&1; then
        exec bash "$0" "$@"
    fi
fi

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

TARGET_DISCORD=0
TARGET_VESKTOP=0
ARG_VENCORD_DIR=""
ARG_VESKTOP_DIR=""

print_usage() {
    cat <<'EOF'
Usage: ./install.sh [options]

Options:
  --vesktop               Configure Vesktop to load this Vencord + AutoQuest build
  --discord               Deploy to official Discord Desktop (default when no target flag is set)
  --all                   Deploy to both Discord Desktop and Vesktop
  --vencord-dir <path>    Override Vencord source directory (or set VENCORD_DIR)
  --vesktop-dir <path>    Override Vesktop config directory (or set VESKTOP_DIR)
  -h, --help              Show this help message
EOF
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --vesktop)
            TARGET_VESKTOP=1
            shift
            ;;
        --discord)
            TARGET_DISCORD=1
            shift
            ;;
        --all)
            TARGET_DISCORD=1
            TARGET_VESKTOP=1
            shift
            ;;
        --vencord-dir)
            if [ "$#" -lt 2 ] || [ -z "$2" ]; then
                echo "Error: --vencord-dir requires a path argument." >&2
                exit 1
            fi
            ARG_VENCORD_DIR="$2"
            shift 2
            ;;
        --vencord-dir=*)
            ARG_VENCORD_DIR="${1#*=}"
            if [ -z "$ARG_VENCORD_DIR" ]; then
                echo "Error: --vencord-dir requires a non-empty path." >&2
                exit 1
            fi
            shift
            ;;
        --vesktop-dir)
            if [ "$#" -lt 2 ] || [ -z "$2" ]; then
                echo "Error: --vesktop-dir requires a path argument." >&2
                exit 1
            fi
            ARG_VESKTOP_DIR="$2"
            shift 2
            ;;
        --vesktop-dir=*)
            ARG_VESKTOP_DIR="${1#*=}"
            if [ -z "$ARG_VESKTOP_DIR" ]; then
                echo "Error: --vesktop-dir requires a non-empty path." >&2
                exit 1
            fi
            shift
            ;;
        -h|--help)
            print_usage
            exit 0
            ;;
        *)
            echo "Error: Unknown option '$1'." >&2
            print_usage >&2
            exit 1
            ;;
    esac
done

if [ "$TARGET_DISCORD" -eq 0 ] && [ "$TARGET_VESKTOP" -eq 0 ]; then
    TARGET_DISCORD=1
fi

prepend_path_if_exists() {
    local dir="$1"
    if [ -n "$dir" ] && [ -d "$dir" ]; then
        case ":$PATH:" in
            *":$dir:"*) ;;
            *) PATH="$dir:$PATH" ;;
        esac
    fi
}

# Augment PATH so tools installed via Homebrew (Bazzite/macOS), nvm, fnm, volta, mise, asdf, or pnpm are detected
prepend_path_if_exists "$HOME/.local/bin"
prepend_path_if_exists "$HOME/.npm-global/bin"
prepend_path_if_exists "$HOME/.bun/bin"
prepend_path_if_exists "$HOME/.asdf/shims"
prepend_path_if_exists "$HOME/.local/share/mise/shims"
prepend_path_if_exists "$HOME/.local/share/fnm/aliases/default/bin"
prepend_path_if_exists "$HOME/.volta/bin"
prepend_path_if_exists "$HOME/.local/share/pnpm"
prepend_path_if_exists "/usr/local/bin"
prepend_path_if_exists "/opt/homebrew/bin"
prepend_path_if_exists "$HOME/.linuxbrew/bin"
prepend_path_if_exists "/home/linuxbrew/.linuxbrew/sbin"
prepend_path_if_exists "/home/linuxbrew/.linuxbrew/bin"

if [ -d "$HOME/.nvm/versions/node" ]; then
    BEST_NVM_BIN=""
    BEST_NVM_SCORE=-1
    for nvm_ver_dir in "$HOME/.nvm/versions/node"/v*; do
        if [ -d "$nvm_ver_dir/bin" ]; then
            ver_str="${nvm_ver_dir##*/v}"
            IFS=. read -r maj min pat _ <<< "$ver_str"
            maj="${maj:-0}"; min="${min:-0}"; pat="${pat:-0}"
            if [[ "$maj" =~ ^[0-9]+$ ]] && [[ "$min" =~ ^[0-9]+$ ]] && [[ "$pat" =~ ^[0-9]+$ ]]; then
                score=$((maj * 1000000 + min * 1000 + pat))
                if [ "$score" -gt "$BEST_NVM_SCORE" ]; then
                    BEST_NVM_SCORE="$score"
                    BEST_NVM_BIN="$nvm_ver_dir/bin"
                fi
            fi
        fi
    done
    if [ -n "$BEST_NVM_BIN" ]; then
        prepend_path_if_exists "$BEST_NVM_BIN"
    fi
fi
export PATH

if ! command -v git >/dev/null 2>&1; then
    echo "Error: git is required." >&2
    echo "Install it first (Bazzite: brew install git | Fedora: sudo dnf install git | Ubuntu/Debian: sudo apt install git | Arch: sudo pacman -S git)" >&2
    exit 1
fi

print_node_install_help() {
    echo "Install Node.js >= 22 first:" >&2
    echo "  - Bazzite / Fedora Atomic: brew install node pnpm" >&2
    echo "  - Fedora:                  sudo dnf install nodejs npm" >&2
    echo "  - Ubuntu / Debian:         curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs" >&2
    echo "  - Arch Linux:              sudo pacman -S nodejs npm" >&2
}

if ! command -v node >/dev/null 2>&1; then
    echo "Error: Node.js (>= 22) is required." >&2
    print_node_install_help
    exit 1
fi

NODE_VERSION_RAW="$(node -p "process.versions.node" 2>/dev/null || true)"
NODE_MAJOR="${NODE_VERSION_RAW%%.*}"
if ! [[ "$NODE_MAJOR" =~ ^[0-9]+$ ]] || [ "$NODE_MAJOR" -lt 22 ]; then
    echo "Error: Node.js >= 22 is required (found '${NODE_VERSION_RAW:-unknown}')." >&2
    print_node_install_help
    exit 1
fi

if command -v pnpm >/dev/null 2>&1; then
    PNPM_CMD=(pnpm)
elif command -v corepack >/dev/null 2>&1; then
    PNPM_CMD=(corepack pnpm)
elif command -v npx >/dev/null 2>&1; then
    PNPM_CMD=(npx --yes pnpm)
else
    echo "Error: pnpm (or corepack/npx) is required." >&2
    echo "Install pnpm: npm install -g pnpm (or on Bazzite: brew install pnpm)" >&2
    exit 1
fi

resolve_vencord_dir() {
    if [ -n "$ARG_VENCORD_DIR" ]; then
        printf '%s\n' "$ARG_VENCORD_DIR"
        return 0
    fi

    if [ -n "${VENCORD_DIR:-}" ]; then
        printf '%s\n' "$VENCORD_DIR"
        return 0
    fi

    # If the user cloned this repo directly inside Vencord/src/userplugins/...
    local parent_candidate
    parent_candidate="$(cd "$SCRIPT_DIR/../../.." 2>/dev/null && pwd || true)"
    if [ -n "$parent_candidate" ] && [ -f "$parent_candidate/package.json" ] && [ -d "$parent_candidate/src/plugins" ]; then
        printf '%s\n' "$parent_candidate"
        return 0
    fi

    local candidates=(
        "$HOME/Vencord"
        "$HOME/vencord"
        "$HOME/Documents/Vencord"
        "$HOME/src/Vencord"
        "${XDG_DATA_HOME:-$HOME/.local/share}/Vencord-src"
    )

    for dir in "${candidates[@]}"; do
        if [ -d "$dir/src" ] && [ -f "$dir/package.json" ]; then
            printf '%s\n' "$dir"
            return 0
        fi
    done

    printf '%s\n' "$HOME/Vencord"
}

VENCORD_DIR="$(resolve_vencord_dir)"

if [ ! -d "$VENCORD_DIR/src" ]; then
    echo "Vencord source not found — cloning Vendicated/Vencord into '$VENCORD_DIR'..."
    mkdir -p "$(dirname "$VENCORD_DIR")"
    git clone --depth 1 https://github.com/Vendicated/Vencord.git "$VENCORD_DIR"
fi

TARGET_DIR="$VENCORD_DIR/src/userplugins/autoQuest"
mkdir -p "$TARGET_DIR"

TARGET_REAL="$(cd "$TARGET_DIR" && pwd -P)"
SCRIPT_REAL="$(cd "$SCRIPT_DIR" && pwd -P)"

if [ "$SCRIPT_REAL" != "$TARGET_REAL" ]; then
    cp "$SCRIPT_DIR/index.tsx" \
       "$SCRIPT_DIR/native.ts" \
       "$SCRIPT_DIR/types.ts" \
       "$SCRIPT_DIR/questRunner.ts" \
       "$SCRIPT_DIR/orbsShop.ts" \
       "$SCRIPT_DIR/QuestBadge.tsx" \
       "$SCRIPT_DIR/OrbsShopWidget.tsx" \
       "$SCRIPT_DIR/style.css" \
       "$TARGET_DIR/"
    echo "Plugin files copied to $TARGET_DIR"
fi

if LOCAL_SHA="$(git -C "$SCRIPT_DIR" rev-parse HEAD 2>/dev/null || true)" && [[ "$LOCAL_SHA" =~ ^[0-9a-fA-F]{40}$ ]]; then
    printf '%s\n' "$LOCAL_SHA" > "$TARGET_DIR/.autoquest-version"
fi

cd "$VENCORD_DIR"

if [ ! -d "$VENCORD_DIR/node_modules" ]; then
    echo "Installing Vencord dependencies..."
    "${PNPM_CMD[@]}" install
fi

"${PNPM_CMD[@]}" build

OS_NAME="$(uname -s)"

add_candidate_dist() {
    local d="$1"
    for existing in "${CANDIDATE_DISTS[@]+"${CANDIDATE_DISTS[@]}"}"; do
        if [ "$existing" = "$d" ]; then
            return 0
        fi
    done
    CANDIDATE_DISTS+=("$d")
}

add_vesktop_dir() {
    local d="$1"
    for existing in "${VESKTOP_DIRS[@]+"${VESKTOP_DIRS[@]}"}"; do
        if [ "$existing" = "$d" ]; then
            return 0
        fi
    done
    VESKTOP_DIRS+=("$d")
}

ensure_flatpak_discord_override() {
    local dist_dir="$1"
    if [ "$OS_NAME" != "Linux" ] || ! command -v flatpak >/dev/null 2>&1; then
        return 0
    fi
    if [ ! -d "$dist_dir" ]; then
        return 0
    fi

    local dist_logical
    dist_logical="$(cd "$dist_dir" && pwd)"

    for app_id in com.discordapp.Discord com.discordapp.DiscordPTB com.discordapp.DiscordCanary; do
        if [ -d "$HOME/.var/app/$app_id" ] || flatpak info "$app_id" >/dev/null 2>&1; then
            case "$dist_logical" in
                "$HOME/.var/app/$app_id/"*) ;;
                *)
                    if flatpak override --user --filesystem="$dist_logical:ro" "$app_id" >/dev/null 2>&1; then
                        echo "Granted Flatpak filesystem read access for $app_id -> $dist_logical"
                    fi
                    ;;
            esac
        fi
    done
}

scan_linux_discord_asar_dists() {
    local asar_files=()
    local candidate_pattern
    for candidate_pattern in \
        "/var/lib/flatpak/app/com.discordapp.Discord"/current/active/files/*/resources/app.asar \
        "/var/lib/flatpak/app/com.discordapp.DiscordPTB"/current/active/files/*/resources/app.asar \
        "/var/lib/flatpak/app/com.discordapp.DiscordCanary"/current/active/files/*/resources/app.asar \
        "$HOME/.local/share/flatpak/app/com.discordapp.Discord"/current/active/files/*/resources/app.asar \
        "$HOME/.local/share/flatpak/app/com.discordapp.DiscordPTB"/current/active/files/*/resources/app.asar \
        "$HOME/.local/share/flatpak/app/com.discordapp.DiscordCanary"/current/active/files/*/resources/app.asar \
        /opt/discord*/resources/app.asar \
        /usr/share/discord*/resources/app.asar \
        /usr/lib64/discord*/resources/app.asar \
        /usr/lib/discord*/resources/app.asar
    do
        if [ -f "$candidate_pattern" ]; then
            asar_files+=("$candidate_pattern")
        fi
    done

    if [ "${#asar_files[@]}" -eq 0 ]; then
        return 0
    fi

    local extracted_output
    extracted_output="$(node -e '
        const fs = require("fs");
        const path = require("path");
        for (const asar of process.argv.slice(1)) {
            try {
                const text = fs.readFileSync(asar, "utf8");
                const m = text.match(/require\("([^"\r\n]+patcher\.js)"\)/);
                if (m && m[1]) console.log(path.dirname(m[1]));
            } catch {}
        }
    ' "${asar_files[@]}")"

    while IFS= read -r extracted_dir; do
        if [ -n "$extracted_dir" ] && [ -d "$extracted_dir" ]; then
            add_candidate_dist "$extracted_dir"
        fi
    done <<EOF
$extracted_output
EOF
}

if [ "$TARGET_DISCORD" -eq 1 ]; then
    CANDIDATE_DISTS=()

    case "$OS_NAME" in
        Darwin)
            add_candidate_dist "$HOME/Library/Application Support/Vencord/dist"
            ;;
        Linux)
            add_candidate_dist "${XDG_CONFIG_HOME:-$HOME/.config}/Vencord/dist"
            add_candidate_dist "$HOME/.config/Vencord/dist"
            add_candidate_dist "$HOME/.config/VencordData/dist"
            add_candidate_dist "$HOME/.var/app/com.discordapp.Discord/config/Vencord/dist"
            add_candidate_dist "$HOME/.var/app/com.discordapp.DiscordPTB/config/Vencord/dist"
            add_candidate_dist "$HOME/.var/app/com.discordapp.DiscordCanary/config/Vencord/dist"
            add_candidate_dist "$HOME/snap/discord/current/.config/Vencord/dist"
            scan_linux_discord_asar_dists
            ;;
        MINGW*|MSYS*|CYGWIN*)
            if [ -n "${APPDATA:-}" ]; then
                WIN_APPDATA="$(cygpath -u "$APPDATA")"
                add_candidate_dist "$WIN_APPDATA/Vencord/dist"
            fi
            ;;
    esac

    BUILT_DIST_REAL="$(cd "$VENCORD_DIR/dist" && pwd -P)"
    DEPLOYED=0
    for DIST_DIR in "${CANDIDATE_DISTS[@]}"; do
        if [ -d "$DIST_DIR" ]; then
            DIST_REAL="$(cd "$DIST_DIR" && pwd -P)"
            if [ "$DIST_REAL" = "$BUILT_DIST_REAL" ]; then
                echo "Discord Desktop already uses dev bundle at $DIST_DIR"
            else
                cp "$VENCORD_DIR/dist/patcher.js" \
                   "$VENCORD_DIR/dist/patcher.js.LEGAL.txt" \
                   "$VENCORD_DIR/dist/patcher.js.map" \
                   "$VENCORD_DIR/dist/preload.js" \
                   "$VENCORD_DIR/dist/preload.js.map" \
                   "$VENCORD_DIR/dist/renderer.js" \
                   "$VENCORD_DIR/dist/renderer.js.LEGAL.txt" \
                   "$VENCORD_DIR/dist/renderer.js.map" \
                   "$VENCORD_DIR/dist/renderer.css" \
                   "$VENCORD_DIR/dist/renderer.css.map" \
                   "$DIST_DIR/"
                echo "Updated Discord Desktop bundle in $DIST_DIR"
            fi
            ensure_flatpak_discord_override "$DIST_DIR"
            DEPLOYED=1
        fi
    done

    if [ "$DEPLOYED" -eq 0 ]; then
        echo "No existing Vencord-injected Discord Desktop dist folder found."
        if [ -t 0 ]; then
            read -r -p "Run Vencord installer now to inject into Discord Desktop? [Y/n] " REPLY
            case "${REPLY:-Y}" in
                [Yy]*|"")
                    "${PNPM_CMD[@]}" inject
                    ensure_flatpak_discord_override "$VENCORD_DIR/dist"
                    ;;
                *)
                    echo "Skipped injection. Run later: (cd \"$VENCORD_DIR\" && ${PNPM_CMD[*]} inject)"
                    ;;
            esac
        else
            echo "Run: (cd \"$VENCORD_DIR\" && ${PNPM_CMD[*]} inject)"
        fi

        if [ "$TARGET_VESKTOP" -eq 0 ]; then
            if [ -d "$HOME/.var/app/dev.vencord.Vesktop" ] \
                || [ -d "$HOME/.config/vesktop" ] \
                || [ -d "$HOME/Library/Application Support/vesktop" ] \
                || (command -v flatpak >/dev/null 2>&1 && flatpak info dev.vencord.Vesktop >/dev/null 2>&1) \
                || command -v vesktop >/dev/null 2>&1; then
                echo "Tip: Vesktop was detected on this machine. Run './install.sh --vesktop' to install AutoQuest for Vesktop."
            fi
        fi
    fi
fi

if [ "$TARGET_VESKTOP" -eq 1 ]; then
    REQUIRED_VESKTOP_FILES=(
        "vencordDesktopMain.js"
        "vencordDesktopPreload.js"
        "vencordDesktopRenderer.js"
        "vencordDesktopRenderer.css"
    )
    ALL_VESKTOP_FILES=(
        "vencordDesktopMain.js"
        "vencordDesktopMain.js.LEGAL.txt"
        "vencordDesktopMain.js.map"
        "vencordDesktopPreload.js"
        "vencordDesktopPreload.js.map"
        "vencordDesktopRenderer.js"
        "vencordDesktopRenderer.js.LEGAL.txt"
        "vencordDesktopRenderer.js.map"
        "vencordDesktopRenderer.css"
        "vencordDesktopRenderer.css.map"
    )

    for req_file in "${REQUIRED_VESKTOP_FILES[@]}"; do
        if [ ! -f "$VENCORD_DIR/dist/$req_file" ]; then
            echo "Error: Expected Vesktop build output '$VENCORD_DIR/dist/$req_file' was not found." >&2
            exit 1
        fi
    done

    VESKTOP_DIRS=()
    VESKTOP_OVERRIDE="${ARG_VESKTOP_DIR:-${VESKTOP_DIR:-${VENCORD_USER_DATA_DIR:-}}}"

    if [ -n "$VESKTOP_OVERRIDE" ]; then
        mkdir -p "$VESKTOP_OVERRIDE"
        add_vesktop_dir "$VESKTOP_OVERRIDE"
    else
        case "$OS_NAME" in
            Darwin)
                DARWIN_VESKTOP="$HOME/Library/Application Support/vesktop"
                if [ -d "$DARWIN_VESKTOP" ] || [ -d "/Applications/Vesktop.app" ] || [ -d "$HOME/Applications/Vesktop.app" ]; then
                    mkdir -p "$DARWIN_VESKTOP"
                    add_vesktop_dir "$DARWIN_VESKTOP"
                fi
                ;;
            Linux)
                LINUX_CANDIDATES=(
                    "${XDG_CONFIG_HOME:-$HOME/.config}/vesktop"
                    "$HOME/.config/vesktop"
                    "$HOME/.var/app/dev.vencord.Vesktop/config/vesktop"
                    "$HOME/snap/vesktop/current/.config/vesktop"
                )
                for vdir in "${LINUX_CANDIDATES[@]}"; do
                    if [ -d "$vdir" ]; then
                        add_vesktop_dir "$vdir"
                    fi
                done

                if [ -d "$HOME/.var/app/dev.vencord.Vesktop" ] || { command -v flatpak >/dev/null 2>&1 && flatpak info dev.vencord.Vesktop >/dev/null 2>&1; }; then
                    mkdir -p "$HOME/.var/app/dev.vencord.Vesktop/config/vesktop"
                    add_vesktop_dir "$HOME/.var/app/dev.vencord.Vesktop/config/vesktop"
                fi
                if command -v snap >/dev/null 2>&1 && snap list vesktop >/dev/null 2>&1; then
                    mkdir -p "$HOME/snap/vesktop/current/.config/vesktop"
                    add_vesktop_dir "$HOME/snap/vesktop/current/.config/vesktop"
                fi
                if command -v vesktop >/dev/null 2>&1 || [ -x "/usr/bin/vesktop" ] || [ -x "/opt/Vesktop/vesktop" ] || [ -x "$HOME/.local/bin/vesktop" ]; then
                    mkdir -p "${XDG_CONFIG_HOME:-$HOME/.config}/vesktop"
                    add_vesktop_dir "${XDG_CONFIG_HOME:-$HOME/.config}/vesktop"
                fi
                ;;
            MINGW*|MSYS*|CYGWIN*)
                if [ -n "${APPDATA:-}" ]; then
                    WIN_APPDATA="$(cygpath -u "$APPDATA")"
                    WIN_VESKTOP="$WIN_APPDATA/vesktop"
                    if [ -d "$WIN_VESKTOP" ] || { [ -n "${LOCALAPPDATA:-}" ] && { [ -f "$(cygpath -u "$LOCALAPPDATA")/Programs/vesktop/Vesktop.exe" ] || [ -f "$(cygpath -u "$LOCALAPPDATA")/vesktop/Vesktop.exe" ]; }; }; then
                        mkdir -p "$WIN_VESKTOP"
                        add_vesktop_dir "$WIN_VESKTOP"
                    fi
                fi
                if [ -n "${LOCALAPPDATA:-}" ]; then
                    WIN_LOCALAPPDATA="$(cygpath -u "$LOCALAPPDATA")"
                    for pdir in "$WIN_LOCALAPPDATA/Programs/vesktop/Data" "$WIN_LOCALAPPDATA/vesktop/Data"; do
                        if [ -d "$pdir" ]; then
                            add_vesktop_dir "$pdir"
                        fi
                    done
                fi
                ;;
        esac
    fi

    if [ "${#VESKTOP_DIRS[@]}" -eq 0 ]; then
        echo "Error: Could not find a Vesktop installation or config directory." >&2
        echo "Launch Vesktop once so its config folder is created, or pass --vesktop-dir <path>." >&2
        exit 1
    fi

    # Close running Vesktop cleanly before updating state.json so it does not overwrite our changes on exit.
    # Never use `pkill -f vesktop` here because our own script command line contains `--vesktop`.
    case "$OS_NAME" in
        Darwin)
            if command -v osascript >/dev/null 2>&1; then
                osascript -e 'if application "Vesktop" is running then quit application "Vesktop"' >/dev/null 2>&1 || true
            fi
            if command -v pgrep >/dev/null 2>&1 && pgrep -x Vesktop >/dev/null 2>&1; then
                sleep 1
                pkill -x Vesktop >/dev/null 2>&1 || true
                sleep 1
            fi
            ;;
        Linux)
            if command -v pgrep >/dev/null 2>&1 && { pgrep -x vesktop >/dev/null 2>&1 || pgrep -x Vesktop >/dev/null 2>&1; }; then
                echo "Closing running Vesktop instance(s)..."
                pkill -x vesktop >/dev/null 2>&1 || true
                pkill -x Vesktop >/dev/null 2>&1 || true
                sleep 1
            fi
            if command -v flatpak >/dev/null 2>&1; then
                flatpak kill dev.vencord.Vesktop >/dev/null 2>&1 || true
            fi
            ;;
        MINGW*|MSYS*|CYGWIN*)
            taskkill //F //IM Vesktop.exe >/dev/null 2>&1 || true
            ;;
    esac

    for vdir in "${VESKTOP_DIRS[@]}"; do
        # Keep logical path (`pwd`, not `pwd -P`) so Bazzite/Silverblue `/home -> /var/home` symlinks remain Flatpak-safe
        VDIR_ABS="$(cd "$vdir" && pwd)"
        IS_SANDBOXED=0
        case "$VDIR_ABS" in
            */.var/app/dev.vencord.Vesktop/*|*/snap/vesktop/*)
                IS_SANDBOXED=1
                ;;
        esac

        if [ "$IS_SANDBOXED" -eq 1 ]; then
            VESKTOP_DIST_DIR="$VDIR_ABS/vencord-dist"
            mkdir -p "$VESKTOP_DIST_DIR"
            for bfile in "${ALL_VESKTOP_FILES[@]}"; do
                if [ -f "$VENCORD_DIR/dist/$bfile" ]; then
                    cp "$VENCORD_DIR/dist/$bfile" "$VESKTOP_DIST_DIR/$bfile"
                fi
            done
            TARGET_VENCORD_DIR="$VESKTOP_DIST_DIR"
            echo "Copied Vesktop Vencord bundle to sandbox-accessible $VESKTOP_DIST_DIR"
        else
            TARGET_VENCORD_DIR="$(cd "$VENCORD_DIR/dist" && pwd)"
        fi

        STATE_FILE_PATH="$VDIR_ABS/state.json"
        if [[ "$OS_NAME" == MINGW* || "$OS_NAME" == MSYS* || "$OS_NAME" == CYGWIN* ]] && command -v cygpath >/dev/null 2>&1; then
            STATE_FILE_PATH="$(cygpath -w "$STATE_FILE_PATH")"
            TARGET_VENCORD_DIR="$(cygpath -w "$TARGET_VENCORD_DIR")"
        fi

        STATE_FILE="$STATE_FILE_PATH" TARGET_VENCORD_DIR="$TARGET_VENCORD_DIR" node -e '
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
        echo "Configured Vesktop in $VDIR_ABS (vencordDir=$TARGET_VENCORD_DIR)"
    done
fi

if [ "$TARGET_DISCORD" -eq 1 ] && [ "$TARGET_VESKTOP" -eq 1 ]; then
    echo "Vencord build complete for Discord Desktop and Vesktop. Relaunch them and enable AutoQuest in Vencord settings."
elif [ "$TARGET_VESKTOP" -eq 1 ]; then
    echo "Vesktop build complete. Launch Vesktop and enable AutoQuest in Settings -> Vencord -> Plugins."
else
    echo "Vencord build complete. Fully quit Discord and relaunch it, then enable AutoQuest in Vencord settings."
fi
