#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VENCORD_DIR="${VENCORD_DIR:-$HOME/Vencord}"
TARGET_DIR="$VENCORD_DIR/src/userplugins/autoQuest"

if [ ! -d "$VENCORD_DIR/src" ]; then
    echo "Erreur : dossier Vencord introuvable dans '$VENCORD_DIR'." >&2
    echo "Définissez VENCORD_DIR=/chemin/vers/Vencord avant de relancer le script." >&2
    exit 1
fi

mkdir -p "$TARGET_DIR"
cp "$SCRIPT_DIR/index.tsx" \
   "$SCRIPT_DIR/types.ts" \
   "$SCRIPT_DIR/questRunner.ts" \
   "$SCRIPT_DIR/QuestBadge.tsx" \
   "$SCRIPT_DIR/style.css" \
   "$TARGET_DIR/"

echo "Fichiers copiés dans $TARGET_DIR"

cd "$VENCORD_DIR"
pnpm build

OS_NAME="$(uname -s)"
CANDIDATE_DISTS=()

case "$OS_NAME" in
    Darwin)
        CANDIDATE_DISTS+=("$HOME/Library/Application Support/Vencord/dist")
        ;;
    Linux)
        CANDIDATE_DISTS+=(
            "${XDG_CONFIG_HOME:-$HOME/.config}/Vencord/dist"
            "$HOME/.var/app/com.discordapp.Discord/config/Vencord/dist"
            "$HOME/.var/app/com.discordapp.DiscordCanary/config/Vencord/dist"
            "$HOME/snap/discord/current/.config/Vencord/dist"
        )
        ;;
    MINGW*|MSYS*|CYGWIN*)
        if [ -n "${APPDATA:-}" ]; then
            WIN_APPDATA="$(cygpath -u "$APPDATA")"
            CANDIDATE_DISTS+=("$WIN_APPDATA/Vencord/dist")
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
        echo "Bundle Discord Desktop mis à jour dans $DIST_DIR"
        DEPLOYED=1
    fi
done

if [ "$DEPLOYED" -eq 0 ]; then
    echo "Aucun dossier Vencord injecté trouvé pour Discord Desktop."
    echo "Si Vencord n'est pas encore injecté dans votre client Discord, lancez : (cd \"$VENCORD_DIR\" && pnpm inject)"
fi

echo "Build Vencord terminé. Quittez complètement Discord et relancez-le, puis activez le plugin AutoQuest."
