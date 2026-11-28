/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./style.css";

import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";
import { React } from "@webpack/common";

import {
    type BadgeVisibility,
    QuestHomeActionButton,
    ServerListQuestButton,
    startQuestUiObservers,
    stopQuestUiObservers,
    syncSidebarQuestBadge,
} from "./QuestBadge";
import { fetchCurrentQuests, questRunner } from "./questRunner";

const settings = definePluginSettings({
    autoAccept: {
        type: OptionType.BOOLEAN,
        description: "Accepter automatiquement les nouvelles quêtes disponibles",
        default: true,
    },
    autoComplete: {
        type: OptionType.BOOLEAN,
        description: "Lancer automatiquement le script pour compléter les quêtes acceptées",
        default: true,
    },
    completeStreamQuests: {
        type: OptionType.BOOLEAN,
        description: "Inclure les quêtes STREAM_ON_DESKTOP (nécessite d'être en vocal et de streamer une fenêtre)",
        default: false,
    },
    pollIntervalMinutes: {
        type: OptionType.SLIDER,
        description: "Intervalle de vérification des nouvelles quêtes (en minutes)",
        markers: [5, 15, 30, 60],
        default: 30,
        stickToMarkers: false,
        onChange: () => {
            restartPollingTimer();
        },
    },
    badgeVisibility: {
        type: OptionType.SELECT,
        description: "Affichage de l'icône Quêtes dans la barre des serveurs",
        options: [
            { label: "Uniquement si une quête est à récupérer", value: "unclaimed" },
            { label: "Pendant la progression et si à récupérer", value: "active", default: true },
            { label: "Toujours visible", value: "always" },
        ],
    },
    desktopNotification: {
        type: OptionType.BOOLEAN,
        description: "Afficher une notification Vencord lorsqu'une quête est prête à être récupérée",
        default: true,
    },
    playNotificationSound: {
        type: OptionType.BOOLEAN,
        description: "Jouer le son de message privé lorsqu'une quête est prête à être récupérée",
        default: true,
    },
});

let pollTimer: ReturnType<typeof setInterval> | null = null;
let initialScanTimer: ReturnType<typeof setTimeout> | null = null;
let isStarted = false;

function getRunnerOptions() {
    return {
        autoAccept: settings.store.autoAccept,
        autoComplete: settings.store.autoComplete,
        completeStreamQuests: settings.store.completeStreamQuests,
        desktopNotification: settings.store.desktopNotification,
        playNotificationSound: settings.store.playNotificationSound,
    };
}

function triggerScan() {
    if (!isStarted) return;
    syncSidebarQuestBadge();
    void questRunner.scanAndProcess(getRunnerOptions());
}

function restartPollingTimer() {
    if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
    }
    if (!isStarted) return;
    const minutes = Math.max(1, Number(settings.store.pollIntervalMinutes) || 30);
    pollTimer = setInterval(async () => {
        if (!isStarted) return;
        await fetchCurrentQuests();
        triggerScan();
    }, minutes * 60 * 1000);
}

function QuestServerListWrapper() {
    const { badgeVisibility } = settings.use(["badgeVisibility"]);
    return <ServerListQuestButton visibility={badgeVisibility as BadgeVisibility} />;
}

function QuestHomeActionWrapper() {
    const { completeStreamQuests } = settings.use(["completeStreamQuests"]);
    return (
        <QuestHomeActionButton
            completeStreamQuests={completeStreamQuests}
            onForceRun={() => questRunner.forceRunAvailableQuests(getRunnerOptions())}
        />
    );
}

export default definePlugin({
    name: "AutoQuest",
    description: "Accepte et complète automatiquement les quêtes Discord et affiche un badge style MP dès qu'une récompense est prête à être récupérée.",
    authors: [{ name: "Louka2b", id: 1405537729986560133n }],
    settings,

    flux: {
        CONNECTION_OPEN() {
            void fetchCurrentQuests().then(() => triggerScan());
        },
        QUESTS_FETCH_CURRENT_QUESTS_SUCCESS() {
            triggerScan();
        },
        QUESTS_ENROLL_SUCCESS() {
            triggerScan();
        },
        QUESTS_USER_STATUS_UPDATE() {
            syncSidebarQuestBadge();
            questRunner.notifyClaimableQuests(getRunnerOptions());
        },
    },

    start() {
        isStarted = true;
        questRunner.start();
        startQuestUiObservers(QuestServerListWrapper, QuestHomeActionWrapper);
        restartPollingTimer();

        initialScanTimer = setTimeout(async () => {
            if (!isStarted) return;
            await fetchCurrentQuests();
            triggerScan();
        }, 2500);
    },

    stop() {
        isStarted = false;
        if (initialScanTimer) {
            clearTimeout(initialScanTimer);
            initialScanTimer = null;
        }
        if (pollTimer) {
            clearInterval(pollTimer);
            pollTimer = null;
        }
        questRunner.stop();
        stopQuestUiObservers();
    },
});
