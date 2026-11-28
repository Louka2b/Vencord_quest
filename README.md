# AutoQuest — Plugin Vencord

Plugin Vencord **100% autonome** (aucun autre plugin requis) inspiré du script [`aamiaa/204cd9d42013ded9faf646fae7f89fbb`](https://gist.github.com/aamiaa/204cd9d42013ded9faf646fae7f89fbb) qui automatise l'acceptation et la complétion des quêtes Discord sur **macOS, Linux et Windows** (client officiel Discord Desktop), puis affiche une notification et un badge style message privé (MP) dès qu'une quête est prête à être récupérée.

> [!CAUTION]
> **Avertissement important (Conditions d'Utilisation Discord) :**
> Comme indiqué dans le gist d'origine, Discord détecte et suspend l'accès aux quêtes des comptes pris en train d'automatiser la complétion de quêtes (notamment depuis août 2026). L'acceptation automatique peut également déclencher un captcha sur certains comptes. **Utilisez ce plugin à vos propres risques.**

## Fonctionnalités

- **Acceptation automatique** des nouvelles quêtes disponibles (détectées à la connexion, lors des rafraîchissements et via un polling configurable).
- **Complétion automatique multi-plateforme (macOS, Linux, Windows)** des tâches supportées par le script d'origine :
  - `WATCH_VIDEO` & `WATCH_VIDEO_ON_MOBILE`
  - `PLAY_ON_DESKTOP` (client desktop Discord requis ; sélectionne automatiquement l'exécutable `darwin`, `linux` ou `win32`)
  - `STREAM_ON_DESKTOP` (optionnel, désactivé par défaut — nécessite d'être en vocal avec au moins 1 autre personne et de streamer une fenêtre)
  - `PLAY_ACTIVITY`
- **Indicateur de progression en direct (point vert)** :
  - Un **petit point vert animé** apparaît à côté de l'entrée **Quêtes** dans la barre latérale des MP et sur l'icône **Quêtes** de la barre des serveurs dès qu'AutoQuest est en train de compléter une quête.
- **Bouton « Forcer les quêtes » en haut du menu Quêtes** :
  - Affiche un bouton directement en haut de la page **Quêtes** (`/quest-home`) pour lancer immédiatement toutes les quêtes disponibles (ou suivre la progression en direct avec un bouton **Stop**).
- **Notification style MP** dès qu'une quête est terminée et prête à être réclamée :
  - Icône **Quêtes** dans la barre des serveurs avec pastille blanche latérale et badge rouge numérique (`1`, `2`, ...) comme un MP non lu (clic = ouverture directe de `/quest-home`).
  - Badge rouge numérique sur l'entrée **Quêtes** dans la barre latérale des MP.
  - Notification Vencord cliquable + son de notification MP (désactivables dans les paramètres).

## Paramètres du plugin

Dans **Paramètres Discord → Vencord → Plugins → AutoQuest** :

- `autoAccept` : Accepter automatiquement les nouvelles quêtes disponibles (défaut : activé)
- `autoComplete` : Lancer automatiquement la complétion des quêtes acceptées (défaut : activé)
- `completeStreamQuests` : Inclure les quêtes `STREAM_ON_DESKTOP` (défaut : désactivé)
- `pollIntervalMinutes` : Intervalle de vérification en minutes (défaut : `30`)
- `badgeVisibility` : Affichage de l'icône dans la barre des serveurs (`unclaimed` / `active` [défaut] / `always`)
- `desktopNotification` : Notification Vencord lorsqu'une quête est prête à être récupérée
- `playNotificationSound` : Son de MP lorsqu'une quête est prête à être récupérée

## Installation (Discord Desktop uniquement, pas Vesktop)

### macOS & Linux (standard, Flatpak, Snap)

```bash
chmod +x install.sh
./install.sh
```

Si votre clone Vencord est dans un autre dossier que `~/Vencord` :

```bash
VENCORD_DIR=/chemin/vers/Vencord ./install.sh
```

### Windows

Dans **PowerShell** :

```powershell
.\install.ps1
```

(Ou `.\install.ps1 -VencordDir C:\chemin\vers\Vencord` si Vencord n'est pas dans `%USERPROFILE%\Vencord` ; ou `./install.sh` depuis Git Bash.)

---

Si Vencord n'était pas encore injecté dans votre client Discord Desktop, exécutez `pnpm inject` dans votre dossier Vencord.
Enfin, **quittez complètement Discord** (`Cmd+Q` sur macOS, clic droit sur l'icône de la barre des tâches → *Quitter Discord* sur Windows/Linux), relancez Discord et activez **AutoQuest** dans **Paramètres → Vencord → Plugins**.
