/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { FluxStore } from "@vencord/discord-types";

export const SUPPORTED_TASKS = [
    "WATCH_VIDEO",
    "WATCH_VIDEO_ON_MOBILE",
    "ACHIEVEMENT_IN_ACTIVITY",
    "PLAY_ON_DESKTOP",
    "PLAY_ON_DESKTOP_V2",
    "STREAM_ON_DESKTOP",
    "PLAY_ACTIVITY",
] as const;

export type SupportedTaskName = (typeof SUPPORTED_TASKS)[number];

export interface QuestTaskConfigEntry {
    eventName?: string;
    target: number;
    applications?: Array<{ id: string }>;
}

export interface QuestTaskConfig {
    type?: number;
    tasks: Partial<Record<string, QuestTaskConfigEntry>>;
}

export interface QuestUserStatus {
    questId?: string;
    enrolledAt: string | null;
    completedAt: string | null;
    claimedAt: string | null;
    streamProgressSeconds?: number;
    progress?: Record<string, { value: number }>;
}

export interface QuestReward {
    type?: number;
    orbQuantity?: number;
    orb_quantity?: number;
    premiumOrbQuantity?: number | null;
    premium_orb_quantity?: number | null;
    messages?: {
        name?: string;
        nameWithArticle?: string;
    };
}

export interface Quest {
    id: string;
    config: {
        configVersion?: number;
        expiresAt: string;
        application?: {
            id: string;
            name?: string;
        };
        messages: {
            questName: string;
            gameTitle?: string;
        };
        taskConfig?: QuestTaskConfig;
        taskConfigV2?: QuestTaskConfig;
        rewardsConfig?: {
            rewards?: QuestReward[];
        };
        rewards?: QuestReward[];
    };
    userStatus?: QuestUserStatus | null;
}

export interface QuestsStoreType extends FluxStore {
    quests: Map<string, Quest>;
    getQuest(questId: string): Quest | undefined;
}

export interface QuestProgressState {
    questId: string;
    questName: string;
    taskName: SupportedTaskName;
    secondsDone: number;
    secondsNeeded: number;
}

export interface QuestRunnerOptions {
    autoAccept: boolean;
    autoComplete: boolean;
    orbsOnly: boolean;
    completeStreamQuests: boolean;
    activityStepDelaySeconds: number;
    desktopNotification: boolean;
    playNotificationSound: boolean;
}
