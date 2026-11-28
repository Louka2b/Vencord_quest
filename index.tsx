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
        description: "Automatically accept newly available quests",
        default: true,
    },
    autoComplete: {
        type: OptionType.BOOLEAN,
        description: "Automatically complete accepted quests",
        default: true,
    },
    orbsOnly: {
        type: OptionType.BOOLEAN,
        description: "Only accept and complete quests that reward Discord Orbs",
        default: false,
    },
    completeStreamQuests: {
        type: OptionType.BOOLEAN,
        description: "Include STREAM_ON_DESKTOP quests (requires streaming any window in a voice channel with 1+ person)",
        default: false,
    },
    pollIntervalMinutes: {
        type: OptionType.SLIDER,
        description: "Quest check interval (minutes)",
        markers: [5, 15, 30, 60],
        default: 30,
        stickToMarkers: false,
        onChange: () => {
            restartPollingTimer();
        },
    },
    badgeVisibility: {
        type: OptionType.SELECT,
        description: "Show Quests icon in the server list",
        options: [
            { label: "Only when a reward is ready to claim", value: "unclaimed" },
            { label: "While running and when ready to claim", value: "active", default: true },
            { label: "Always visible", value: "always" },
        ],
    },
    desktopNotification: {
        type: OptionType.BOOLEAN,
        description: "Show a Vencord notification when a quest is ready to claim",
        default: true,
    },
    playNotificationSound: {
        type: OptionType.BOOLEAN,
        description: "Play a DM notification sound when a quest is ready to claim",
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
        orbsOnly: settings.store.orbsOnly,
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
    const { completeStreamQuests, orbsOnly } = settings.use(["completeStreamQuests", "orbsOnly"]);
    return (
        <QuestHomeActionButton
            completeStreamQuests={completeStreamQuests}
            orbsOnly={orbsOnly}
            onForceRun={() => questRunner.forceRunAvailableQuests(getRunnerOptions())}
        />
    );
}

export default definePlugin({
    name: "AutoQuest",
    description: "Automatically accepts and completes available Discord quests, showing a DM-style notification badge when rewards are ready to claim.",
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
