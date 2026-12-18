/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./style.css";

import { isPluginEnabled } from "@api/PluginManager";
import { addServerListElement, removeServerListElement, ServerListRenderPosition } from "@api/ServerList";
import { definePluginSettings } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import definePlugin, { OptionType } from "@utils/types";
import { React, useState } from "@webpack/common";

import { orbsShopManager } from "./orbsShop";
import {
    type BadgeVisibility,
    QuestHomeActionButton,
    ServerListQuestButton,
    startQuestUiObservers,
    stopQuestUiObservers,
    syncSidebarQuestBadge,
} from "./QuestBadge";
import { fetchCurrentQuests, questRunner, runAutoQuestUpdateCheck } from "./questRunner";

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
    activityStepDelaySeconds: {
        type: OptionType.SLIDER,
        description: "Average delay per step for mini-game quests in seconds (0 = instant, higher = more human-like)",
        markers: [0, 10, 15, 30, 45],
        default: 15,
        stickToMarkers: false,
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
    autoUpdate: {
        type: OptionType.BOOLEAN,
        description: "Automatically check for and install AutoQuest updates from GitHub on startup",
        default: true,
    },
    updateNow: {
        type: OptionType.COMPONENT,
        component: function UpdateNowButton() {
            const [checking, setChecking] = useState(false);
            return (
                <button
                    type="button"
                    className="vc-autoquest-force-btn"
                    disabled={checking}
                    onClick={async () => {
                        if (checking) return;
                        setChecking(true);
                        try {
                            await runAutoQuestUpdateCheck(true);
                        } finally {
                            setChecking(false);
                        }
                    }}
                >
                    {checking ? "Checking..." : "Check for Updates Now"}
                </button>
            );
        },
    },
});

let pollTimer: ReturnType<typeof setInterval> | null = null;
let initialScanTimer: ReturnType<typeof setTimeout> | null = null;
let autoUpdateTimer: ReturnType<typeof setTimeout> | null = null;
let isStarted = false;
let usingServerListApi = false;

function getRunnerOptions() {
    return {
        autoAccept: settings.store.autoAccept,
        autoComplete: settings.store.autoComplete,
        orbsOnly: settings.store.orbsOnly,
        completeStreamQuests: settings.store.completeStreamQuests,
        activityStepDelaySeconds: settings.store.activityStepDelaySeconds,
        desktopNotification: settings.store.desktopNotification,
        playNotificationSound: settings.store.playNotificationSound,
    };
}

function triggerScan() {
    if (!isStarted) return;
    syncSidebarQuestBadge();
    if (questRunner.isAutoScanSuppressed()) return;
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

const renderServerListQuestButton = ErrorBoundary.wrap(QuestServerListWrapper, { noop: true });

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
        VIRTUAL_CURRENCY_BALANCE_UPDATE(data: { balance?: number }) {
            if (typeof data?.balance === "number") {
                orbsShopManager.handleBalanceUpdate(data.balance);
            }
        },
    },

    start() {
        isStarted = true;
        questRunner.start();
        usingServerListApi = isPluginEnabled("ServerListAPI");
        if (usingServerListApi) {
            addServerListElement(ServerListRenderPosition.Above, renderServerListQuestButton);
            startQuestUiObservers(null, QuestHomeActionWrapper);
        } else {
            startQuestUiObservers(QuestServerListWrapper, QuestHomeActionWrapper);
        }
        restartPollingTimer();

        initialScanTimer = setTimeout(async () => {
            if (!isStarted) return;
            await fetchCurrentQuests();
            triggerScan();
        }, 2500);

        if (settings.store.autoUpdate) {
            autoUpdateTimer = setTimeout(() => {
                if (!isStarted || !settings.store.autoUpdate) return;
                void runAutoQuestUpdateCheck(false);
            }, 10_000);
        }
    },

    stop() {
        isStarted = false;
        if (initialScanTimer) {
            clearTimeout(initialScanTimer);
            initialScanTimer = null;
        }
        if (autoUpdateTimer) {
            clearTimeout(autoUpdateTimer);
            autoUpdateTimer = null;
        }
        if (pollTimer) {
            clearInterval(pollTimer);
            pollTimer = null;
        }
        questRunner.stop();
        orbsShopManager.stop();
        if (usingServerListApi) {
            removeServerListElement(ServerListRenderPosition.Above, renderServerListQuestButton);
            usingServerListApi = false;
        }
        stopQuestUiObservers();
    },
});
