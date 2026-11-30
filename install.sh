#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if ! command -v git >/dev/null 2>&1; then
    echo "Error: git is required." >&2
    echo "Install it first (Fedora: sudo dnf install git | Ubuntu/Debian: sudo apt install git | Arch: sudo pacman -S git)" >&2
    exit 1
fi

if ! command -v node >/dev/null 2>&1; then
    echo "Error: Node.js (>= 22) is required." >&2
    echo "Install it first (Fedora: sudo dnf install nodejs | Ubuntu/Debian: sudo apt install nodejs npm | Arch: sudo pacman -S nodejs npm)" >&2
    exit 1
fi

if command -v pnpm >/dev/null 2>&1; then
    PNPM_CMD=(pnpm)
elif command -v corepack >/dev/null 2>&1; then
    PNPM_CMD=(corepack pnpm)
elif command -v npx >/dev/null 2>&1; then
    PNPM_CMD=(npx --yes pnpm)
else
    echo "Error: pnpm (or corepack/npx) is required. Install pnpm: npm install -g pnpm" >&2
    exit 1
fi

resolve_vencord_dir() {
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
       "$SCRIPT_DIR/QuestBadge.tsx" \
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
CANDIDATE_DISTS=()

add_candidate() {
    local d="$1"
    for existing in "${CANDIDATE_DISTS[@]+"${CANDIDATE_DISTS[@]}"}"; do
        if [ "$existing" = "$d" ]; then
            return
        fi
    done
    CANDIDATE_DISTS+=("$d")
}

case "$OS_NAME" in
    Darwin)
        add_candidate "$HOME/Library/Application Support/Vencord/dist"
        ;;
    Linux)
        add_candidate "${XDG_CONFIG_HOME:-$HOME/.config}/Vencord/dist"
        add_candidate "$HOME/.config/Vencord/dist"
        add_candidate "$HOME/.config/VencordData/dist"
        add_candidate "$HOME/.var/app/com.discordapp.Discord/config/Vencord/dist"
        add_candidate "$HOME/.var/app/com.discordapp.DiscordPTB/config/Vencord/dist"
        add_candidate "$HOME/.var/app/com.discordapp.DiscordCanary/config/Vencord/dist"
        add_candidate "$HOME/snap/discord/current/.config/Vencord/dist"
        ;;
    MINGW*|MSYS*|CYGWIN*)
        if [ -n "${APPDATA:-}" ]; then
            WIN_APPDATA="$(cygpath -u "$APPDATA")"
            add_candidate "$WIN_APPDATA/Vencord/dist"
        fi
        ;;
esac

DEPLOYED=0
for DIST_DIR in "${CANDIDATE_DISTS[@]}"; do
    if [ -d "$DIST_DIR" ]; then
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
                ;;
            *)
                echo "Skipped injection. Run later: (cd \"$VENCORD_DIR\" && ${PNPM_CMD[*]} inject)"
                ;;
        esac
    else
        echo "Run: (cd \"$VENCORD_DIR\" && ${PNPM_CMD[*]} inject)"
    fi
fi

echo "Vencord build complete. Fully quit Discord and relaunch it, then enable AutoQuest in Vencord settings."
