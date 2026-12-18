/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { showNotification } from "@api/Notifications";
import { Logger } from "@utils/Logger";
import type { PluginNative } from "@utils/types";
import { findByCodeLazy, findStoreLazy } from "@webpack";
import {
    ApplicationStreamingStore,
    ChannelStore,
    FluxDispatcher,
    GuildChannelStore,
    NavigationRouter,
    RestAPI,
    RunningGameStore,
    showToast,
} from "@webpack/common";

import {
    type Quest,
    type QuestProgressState,
    type QuestRunnerOptions,
    type QuestsStoreType,
    SUPPORTED_TASKS,
    type SupportedTaskName,
} from "./types";

const logger = new Logger("AutoQuest", "#f23f42");

export const QUEST_PAGE = "/quest-home";
const ENROLL_COOLDOWN_MS = 10 * 60 * 1000;
const FAILED_COOLDOWN_MS = 15 * 60 * 1000;

const AutoQuestNative = (
    typeof VencordNative !== "undefined"
        ? VencordNative?.pluginHelpers?.AutoQuest
        : undefined
) as PluginNative<typeof import("./native")> | undefined;

export const QuestsStore = findStoreLazy("QuestStore") as QuestsStoreType;

let questStoreCache: QuestsStoreType | null | undefined;

export function getQuestStore(): QuestsStoreType | null {
    if (questStoreCache) return questStoreCache;
    try {
        const wp = Vencord.Webpack;
        const found =
            (wp.findStore("QuestStore") as QuestsStoreType | undefined)
            ?? (wp.findStore("QuestsStore") as QuestsStoreType | undefined)
            ?? (wp.find(m => typeof m?.getQuest === "function" && m?.quests instanceof Map) as QuestsStoreType | undefined)
            ?? null;
        if (found) {
            questStoreCache = found;
        }
        return found;
    } catch {
        return null;
    }
}

const fetchCurrentQuestsNative = findByCodeLazy('type:"QUESTS_FETCH_CURRENT_QUESTS_BEGIN"') as () => Promise<unknown>;
const enrollInQuestNative = findByCodeLazy('type:"QUESTS_ENROLL_BEGIN",') as (
    questId: string,
    options: {
        questContent: number;
        questContentCTA: string;
        sourceQuestContent: number;
    }
) => Promise<{ type?: string } | undefined>;

function getQuestCTA(): { START_QUEST?: string; ACCEPT_QUEST?: string } | null {
    try {
        return Vencord.Webpack.find(m => !!m?.START_QUEST && !!m?.ACCEPT_QUEST) ?? null;
    } catch {
        return null;
    }
}

async function getActivityProxyTicket(appId: string): Promise<string | undefined> {
    try {
        const fn = Vencord.Webpack.findByCode(".expiresAt>", ".ticket;") as ((id: string) => Promise<unknown>) | undefined;
        if (typeof fn !== "function") return undefined;
        const result = await fn(appId);
        if (typeof result === "string" && result.length > 0) return result;
        if (result && typeof result === "object" && "ticket" in result) {
            const ticket = (result as { ticket?: unknown }).ticket;
            if (typeof ticket === "string" && ticket.length > 0) return ticket;
        }
        return undefined;
    } catch (err) {
        logger.warn(`Failed to get proxy ticket for ${appId}`, err);
        return undefined;
    }
}

async function getApplicationGrantId(appId: string): Promise<string | null> {
    const response = await RestAPI.get({ url: "/oauth2/tokens" });
    const grants: unknown = response.body;
    if (!Array.isArray(grants)) return null;
    const match = grants.find(
        (grant: { id?: unknown; application?: { id?: unknown } } | null) =>
            grant && typeof grant.id === "string" && grant.application?.id === appId
    ) as { id: string } | undefined;
    return match?.id ?? null;
}

let soundModuleCache: { playSound?: (name: string, volume?: number) => void } | null | undefined;

function getDiscordSoundModule() {
    if (soundModuleCache !== undefined) return soundModuleCache;
    try {
        // Lazy lookup via Vencord webpack module cache at runtime
        const { findByProps } = Vencord.Webpack;
        soundModuleCache = findByProps("playSound", "createSound") ?? null;
    } catch {
        soundModuleCache = null;
    }
    return soundModuleCache;
}

function playFallbackChime() {
    try {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        const now = ctx.currentTime;

        const playTone = (freq: number, startOffset: number, duration: number) => {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = "sine";
            osc.frequency.setValueAtTime(freq, now + startOffset);
            gain.gain.setValueAtTime(0.001, now + startOffset);
            gain.gain.exponentialRampToValueAtTime(0.08, now + startOffset + 0.015);
            gain.gain.exponentialRampToValueAtTime(0.001, now + startOffset + duration);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(now + startOffset);
            osc.stop(now + startOffset + duration + 0.02);
        };

        playTone(659.25, 0, 0.14);
        playTone(880, 0.11, 0.18);
        setTimeout(() => {
            ctx.close().catch(() => {});
        }, 500);
    } catch {
        // Ignore audio errors when autoplay is restricted
    }
}

export function playDmSound() {
    const mod = getDiscordSoundModule();
    if (mod?.playSound) {
        try {
            mod.playSound("message1", 0.6);
            return;
        } catch {
            // Fall through to Web Audio chime
        }
    }
    playFallbackChime();
}

export function getTaskConfig(quest: Quest) {
    return quest.config.taskConfig ?? quest.config.taskConfigV2;
}

export function getSupportedTask(quest: Quest): SupportedTaskName | null {
    const taskConfig = getTaskConfig(quest);
    if (!taskConfig?.tasks) return null;
    return SUPPORTED_TASKS.find(task => taskConfig.tasks[task] != null) ?? null;
}

export function isQuestExpired(quest: Quest): boolean {
    return new Date(quest.config.expiresAt).getTime() <= Date.now();
}

export function isQuestClaimable(quest: Quest): boolean {
    return Boolean(quest.userStatus?.completedAt && !quest.userStatus?.claimedAt);
}

export function getAllQuests(): Quest[] {
    const store = getQuestStore();
    const questsMap = store?.quests;
    if (!questsMap) return [];
    return Array.from(questsMap.values());
}

export function getClaimableQuests(): Quest[] {
    return getAllQuests().filter(isQuestClaimable);
}

export function hasOrbsReward(quest: Quest): boolean {
    const rewards = quest.config.rewardsConfig?.rewards ?? quest.config.rewards ?? [];
    return rewards.some(reward =>
        reward?.type === 4
        || (reward?.orbQuantity ?? 0) > 0
        || (reward?.orb_quantity ?? 0) > 0
        || (reward?.premiumOrbQuantity ?? 0) > 0
        || (reward?.premium_orb_quantity ?? 0) > 0
    );
}

function isTaskRunnableNow(task: SupportedTaskName, completeStreamQuests: boolean): boolean {
    const isApp = typeof (window as unknown as { DiscordNative?: unknown }).DiscordNative !== "undefined";
    if (task === "STREAM_ON_DESKTOP" && (!completeStreamQuests || !isApp)) return false;
    if (
        task === "ACHIEVEMENT_IN_ACTIVITY"
        && !(AutoQuestNative?.authorizeActivityAchievement && AutoQuestNative?.submitActivityAchievementProgress)
        && !AutoQuestNative?.completeActivityAchievement
    ) {
        return false;
    }
    return true;
}

export function getAvailableRunnableQuests(completeStreamQuests: boolean, orbsOnly = false): Quest[] {
    return getAllQuests().filter(quest => {
        if (quest.userStatus?.completedAt) return false;
        if (isQuestExpired(quest)) return false;
        if (orbsOnly && !hasOrbsReward(quest)) return false;
        const task = getSupportedTask(quest);
        if (!task) return false;
        return isTaskRunnableNow(task, completeStreamQuests);
    });
}

export async function fetchCurrentQuests(): Promise<void> {
    try {
        if (typeof fetchCurrentQuestsNative !== "function") {
            throw new TypeError("fetchCurrentQuestsNative is not a function");
        }
        await fetchCurrentQuestsNative();
    } catch (err) {
        logger.warn("fetchCurrentQuestsNative failed, falling back to RestAPI", err);
        try {
            await RestAPI.get({ url: "/quests/@me" });
        } catch (apiErr) {
            logger.warn("Fallback RestAPI /quests/@me failed", apiErr);
        }
    }
}

type StateListener = (state: QuestProgressState | null) => void;
export type ScanResult = { started: boolean; reason?: string };

class QuestRunner {
    private runningQuestId: string | null = null;
    private activeState: QuestProgressState | null = null;
    private aborted = false;
    private scanning = false;
    private suppressAutoScan = false;
    private activeScanPromise: Promise<ScanResult> | null = null;
    private cleanupFns: Array<() => void> = [];
    private attemptedEnrollAt = new Map<string, number>();
    private failedQuestAt = new Map<string, number>();
    private notifiedQuestIds = new Set<string>();
    private listeners = new Set<StateListener>();

    public subscribe(listener: StateListener): () => void {
        this.listeners.add(listener);
        listener(this.activeState);
        return () => {
            this.listeners.delete(listener);
        };
    }

    public isAutoScanSuppressed(): boolean {
        return this.suppressAutoScan;
    }

    public getState(): QuestProgressState | null {
        return this.activeState;
    }

    private setState(state: QuestProgressState | null) {
        this.activeState = state;
        for (const listener of this.listeners) {
            try {
                listener(state);
            } catch (err) {
                logger.error("State listener error", err);
            }
        }
    }

    private registerCleanup(fn: () => void): () => void {
        this.cleanupFns.push(fn);
        return () => {
            const idx = this.cleanupFns.indexOf(fn);
            if (idx !== -1) this.cleanupFns.splice(idx, 1);
        };
    }

    private abortableSleep(ms: number): Promise<boolean> {
        if (this.aborted || ms <= 0) return Promise.resolve(!this.aborted);
        return new Promise<boolean>(resolve => {
            let done = false;
            let timer: ReturnType<typeof setTimeout>;
            const finish = (ok: boolean) => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                const idx = this.cleanupFns.indexOf(onAbort);
                if (idx !== -1) this.cleanupFns.splice(idx, 1);
                resolve(ok);
            };
            const onAbort = () => finish(false);
            this.cleanupFns.push(onAbort);
            timer = setTimeout(() => finish(true), ms);
        });
    }

    public notifyClaimableQuests(options: Pick<QuestRunnerOptions, "desktopNotification" | "playNotificationSound">) {
        for (const quest of getClaimableQuests()) {
            this.notifyQuestReadyToClaim(quest, options);
        }
    }

    private notifyQuestReadyToClaim(
        quest: Quest,
        options: Pick<QuestRunnerOptions, "desktopNotification" | "playNotificationSound">
    ) {
        if (this.notifiedQuestIds.has(quest.id)) return;
        this.notifiedQuestIds.add(quest.id);

        const questName = quest.config.messages.questName;
        if (options.playNotificationSound) {
            playDmSound();
        }
        if (options.desktopNotification) {
            showNotification({
                title: "Quest Completed!",
                body: `"${questName}" is ready to claim.`,
                dismissOnClick: true,
                onClick: () => NavigationRouter.transitionTo(QUEST_PAGE),
            });
        }
    }

    private async enrollInQuest(
        quest: Quest,
        taskName: SupportedTaskName
    ): Promise<{ ok: boolean; usedRestFallback?: boolean; reason?: string }> {
        const now = Date.now();
        const lastAttempt = this.attemptedEnrollAt.get(quest.id);
        if (lastAttempt && now - lastAttempt < ENROLL_COOLDOWN_MS) {
            return { ok: false, reason: "enrollment on cooldown" };
        }
        this.attemptedEnrollAt.set(quest.id, now);

        const questName = quest.config.messages.questName;
        logger.info(`Auto-accepting quest "${questName}" (${quest.id}, ${taskName})`);

        let nativeType: string | undefined;
        let nativeThrew = false;

        try {
            const questCTA = getQuestCTA();
            const cta =
                taskName === "WATCH_VIDEO"
                || taskName === "WATCH_VIDEO_ON_MOBILE"
                || taskName === "PLAY_ACTIVITY"
                || taskName === "ACHIEVEMENT_IN_ACTIVITY"
                    ? (questCTA?.START_QUEST ?? "START_QUEST")
                    : (questCTA?.ACCEPT_QUEST ?? "ACCEPT_QUEST");

            const result = await enrollInQuestNative(quest.id, {
                questContent: 11,
                questContentCTA: cta,
                sourceQuestContent: 11,
            });
            nativeType = result?.type;

            if (nativeType === "cancelled") {
                logger.warn(`Enrollment cancelled for "${questName}" (possible captcha prompt).`);
                return { ok: false, reason: "enrollment cancelled (possible captcha)" };
            }
            if (nativeType === "previous_in_flight_request") {
                const ok = await this.abortableSleep(1000);
                if (!ok) return { ok: false, reason: "aborted" };
                const inFlightUpdated = getQuestStore()?.getQuest(quest.id) ?? quest;
                if (inFlightUpdated.userStatus?.enrolledAt) {
                    return { ok: true };
                }
            }
        } catch (err) {
            nativeThrew = true;
            logger.warn(`enrollInQuestNative failed for "${questName}", trying RestAPI fallback`, err);
        }

        const afterNative = getQuestStore()?.getQuest(quest.id) ?? quest;
        if (nativeType === "success" || afterNative.userStatus?.enrolledAt) {
            return { ok: true };
        }

        if (nativeThrew || nativeType !== undefined) {
            logger.warn(`enrollInQuestNative did not enroll "${questName}" (type=${nativeType ?? "threw"}), trying RestAPI fallback`);
        }

        try {
            await RestAPI.post({
                url: `/quests/${quest.id}/enroll`,
                body: { location: 11, is_targeted: false },
            });
            return { ok: true, usedRestFallback: true };
        } catch (apiErr) {
            const e = apiErr as { status?: number; body?: { message?: string }; message?: string } | undefined;
            const detail =
                typeof e?.body?.message === "string" && e.body.message.trim().length > 0
                    ? e.body.message.trim()
                    : e?.status
                        ? `HTTP ${e.status}`
                        : e?.message || "enroll failed";
            logger.warn(`RestAPI enroll failed for "${questName}": ${detail}`, apiErr);
            return { ok: false, reason: detail };
        }
    }

    public async scanAndProcess(
        options: QuestRunnerOptions,
        { manual = false }: { manual?: boolean } = {}
    ): Promise<ScanResult> {
        if (this.aborted) return { started: false, reason: "aborted" };
        if (this.scanning && this.activeScanPromise) {
            return await this.activeScanPromise;
        }
        if (this.scanning) return { started: false, reason: "scan already in progress" };

        const runScan = async (): Promise<ScanResult> => {
            const quests = getAllQuests();
            if (quests.length === 0) {
                logger.info("scanAndProcess: 0 quests in QuestStore.");
                return { started: false, reason: "no quests loaded in QuestStore" };
            }

            this.notifyClaimableQuests(options);

            const skippedTasks: string[] = [];
            const enrollable = options.autoAccept
                ? quests.filter(quest => {
                    if (quest.userStatus?.enrolledAt || quest.userStatus?.completedAt) return false;
                    if (isQuestExpired(quest)) return false;
                    if (options.orbsOnly && !hasOrbsReward(quest)) return false;
                    const task = getSupportedTask(quest);
                    if (!task) {
                        const rawTasks = Object.keys(getTaskConfig(quest)?.tasks ?? {});
                        skippedTasks.push(`${quest.config.messages.questName}(${rawTasks.join(",")})`);
                        return false;
                    }
                    if (task === "STREAM_ON_DESKTOP" && !options.completeStreamQuests) return false;
                    const lastAttempt = this.attemptedEnrollAt.get(quest.id);
                    if (lastAttempt && Date.now() - lastAttempt < ENROLL_COOLDOWN_MS) return false;
                    return true;
                })
                : [];

            logger.info(`scanAndProcess: total=${quests.length}, enrollable=${enrollable.length}${skippedTasks.length ? `, unsupported=[${skippedTasks.join("; ")}]` : ""}`);

            let usedRestFallback = false;
            let enrolledCount = 0;
            let lastEnrollError: string | undefined;

            if (options.autoAccept) {
                for (const [index, quest] of enrollable.entries()) {
                    if (this.aborted) return { started: false, reason: "aborted" };
                    if (index > 0) {
                        const ok = await this.abortableSleep(1500);
                        if (!ok) return { started: false, reason: "aborted" };
                    }
                    const task = getSupportedTask(quest);
                    if (task) {
                        const res = await this.enrollInQuest(quest, task);
                        if (res.ok) {
                            enrolledCount++;
                            if (res.usedRestFallback) usedRestFallback = true;
                        } else if (res.reason) {
                            lastEnrollError = res.reason;
                        }
                    }
                }
            }

            if (!options.autoComplete || this.runningQuestId !== null || this.aborted) {
                return {
                    started: this.runningQuestId !== null,
                    reason: this.aborted ? "aborted" : this.runningQuestId !== null ? undefined : "autoComplete disabled",
                };
            }

            const hasPendingStoreSync = enrollable.some(q => {
                const updated = getQuestStore()?.getQuest(q.id);
                return Boolean(updated && !updated.userStatus?.enrolledAt);
            });
            if (usedRestFallback || (enrolledCount > 0 && hasPendingStoreSync)) {
                await fetchCurrentQuests();
                if (this.aborted) return { started: false, reason: "aborted" };
            }

            const refreshed = getAllQuests();

            const runnable = refreshed.filter(quest => {
                if (!quest.userStatus?.enrolledAt || quest.userStatus?.completedAt) return false;
                if (isQuestExpired(quest)) return false;
                if (options.orbsOnly && !hasOrbsReward(quest)) return false;
                const failedAt = this.failedQuestAt.get(quest.id);
                if (failedAt && Date.now() - failedAt < FAILED_COOLDOWN_MS) return false;
                const task = getSupportedTask(quest);
                if (!task) return false;
                return isTaskRunnableNow(task, options.completeStreamQuests);
            });

            logger.info(`scanAndProcess: runnable=${runnable.length}`);
            if (runnable.length === 0) {
                return {
                    started: false,
                    reason: lastEnrollError ?? "no enrolled runnable quests available",
                };
            }

            // Prioritize automatic non-stream quests before STREAM_ON_DESKTOP
            runnable.sort((a, b) => {
                const ta = getSupportedTask(a);
                const tb = getSupportedTask(b);
                if (ta === "STREAM_ON_DESKTOP" && tb !== "STREAM_ON_DESKTOP") return 1;
                if (ta !== "STREAM_ON_DESKTOP" && tb === "STREAM_ON_DESKTOP") return -1;
                return 0;
            });

            const nextQuest = runnable[0];
            void this.runQuest(nextQuest, options, manual);
            return { started: true };
        };

        this.scanning = true;
        const promise = runScan().finally(() => {
            this.scanning = false;
            if (this.activeScanPromise === promise) {
                this.activeScanPromise = null;
            }
        });
        this.activeScanPromise = promise;
        return await promise;
    }

    private async runQuest(quest: Quest, options: QuestRunnerOptions, manual = false): Promise<void> {
        if (this.aborted || this.runningQuestId !== null) return;
        const taskName = getSupportedTask(quest);
        const taskConfig = getTaskConfig(quest);
        if (!taskName || !taskConfig?.tasks[taskName]) return;

        const taskData = taskConfig.tasks[taskName]!;
        const questName = quest.config.messages.questName;
        const applicationId = quest.config.application?.id ?? taskData.applications?.[0]?.id;
        const secondsNeeded = taskData.target;
        const initialSecondsDone = quest.userStatus?.progress?.[taskName]?.value ?? 0;

        this.runningQuestId = quest.id;
        this.setState({
            questId: quest.id,
            questName,
            taskName,
            secondsDone: initialSecondsDone,
            secondsNeeded,
        });

        let completed = false;

        try {
            if (taskName === "WATCH_VIDEO" || taskName === "WATCH_VIDEO_ON_MOBILE") {
                completed = await this.completeVideoQuest(quest, taskName, initialSecondsDone, secondsNeeded);
            } else if (taskName === "ACHIEVEMENT_IN_ACTIVITY") {
                if (!applicationId) {
                    logger.warn(`Missing applicationId for ACHIEVEMENT_IN_ACTIVITY quest "${questName}"`);
                } else {
                    completed = await this.completeActivityAchievementQuest(
                        quest,
                        applicationId,
                        secondsDoneOrZero(initialSecondsDone),
                        secondsNeeded,
                        options.activityStepDelaySeconds
                    );
                }
            } else if (taskName === "PLAY_ON_DESKTOP" || taskName === "PLAY_ON_DESKTOP_V2") {
                if (!applicationId) {
                    logger.warn(`Missing applicationId for ${taskName} quest "${questName}"`);
                } else {
                    completed = await this.completePlayOnDesktopQuest(quest, taskName, applicationId, secondsDoneOrZero(initialSecondsDone), secondsNeeded);
                }
            } else if (taskName === "STREAM_ON_DESKTOP") {
                if (!applicationId) {
                    logger.warn(`Missing applicationId for STREAM_ON_DESKTOP quest "${questName}"`);
                } else {
                    completed = await this.completeStreamOnDesktopQuest(quest, applicationId, secondsDoneOrZero(initialSecondsDone), secondsNeeded);
                }
            } else if (taskName === "PLAY_ACTIVITY") {
                completed = await this.completePlayActivityQuest(quest, secondsNeeded);
            }
        } catch (err) {
            logger.error(`Failed while running quest "${questName}"`, err);
        } finally {
            this.runningQuestId = null;
            this.setState(null);
        }

        if (!completed && !this.aborted) {
            this.failedQuestAt.set(quest.id, Date.now());
            if (manual) {
                showToast({
                    text: `AutoQuest: "${questName}" failed to start or complete — check DevTools console for details.`,
                    variant: "critical",
                });
            }
        }

        if (completed && !this.aborted) {
            this.failedQuestAt.delete(quest.id);
            const latestQuest = getQuestStore()?.getQuest(quest.id) ?? quest;
            this.notifyQuestReadyToClaim(latestQuest, options);
            await fetchCurrentQuests();
            if (!this.aborted) {
                if (options.activityStepDelaySeconds > 0) {
                    const cooldownMs = 5000 + Math.floor(Math.random() * 5000);
                    const ok = await this.abortableSleep(cooldownMs);
                    if (!ok) return;
                }
                void this.scanAndProcess(options);
            }
        }
    }

    private async completeVideoQuest(
        quest: Quest,
        taskName: SupportedTaskName,
        initialSecondsDone: number,
        secondsNeeded: number
    ): Promise<boolean> {
        const questName = quest.config.messages.questName;
        const speed = 7;
        let secondsDone = initialSecondsDone;
        let completed = false;

        logger.info(`Spoofing video for "${questName}" (${secondsDone}/${secondsNeeded}s).`);

        while (!this.aborted) {
            const remaining = Math.min(speed, secondsNeeded - secondsDone);
            if (remaining > 0) {
                const ok = await this.abortableSleep(remaining * 1000);
                if (!ok) return false;
            }

            const timestamp = secondsDone + speed;
            const res = await RestAPI.post({
                url: `/quests/${quest.id}/video-progress`,
                body: { timestamp: Math.min(secondsNeeded, timestamp + Math.random()) },
            });

            completed = res.body?.completed_at != null;
            secondsDone = Math.min(secondsNeeded, timestamp);
            this.setState({
                questId: quest.id,
                questName,
                taskName,
                secondsDone,
                secondsNeeded,
            });

            if (timestamp >= secondsNeeded || completed) {
                break;
            }
        }

        if (this.aborted) return false;

        if (!completed) {
            await RestAPI.post({
                url: `/quests/${quest.id}/video-progress`,
                body: { timestamp: secondsNeeded },
            });
        }

        logger.info(`Video quest "${questName}" completed!`);
        return true;
    }

    private async completeActivityAchievementQuest(
        quest: Quest,
        applicationId: string,
        initialSecondsDone: number,
        secondsNeeded: number,
        stepDelaySeconds: number
    ): Promise<boolean> {
        const questName = quest.config.messages.questName;
        const canStep = Boolean(
            AutoQuestNative?.authorizeActivityAchievement
            && AutoQuestNative?.submitActivityAchievementProgress
        );
        if (!canStep && !AutoQuestNative?.completeActivityAchievement) {
            logger.warn(`AutoQuestNative achievement helpers unavailable for "${questName}"`);
            return false;
        }

        const safeTarget = Math.max(1, Math.round(secondsNeeded));
        const safeStart = Math.max(0, Math.min(safeTarget - 1, Math.floor(initialSecondsDone)));
        const usePacing = stepDelaySeconds > 0;

        const milestones: number[] = [];
        if (!usePacing || safeTarget - safeStart <= 1) {
            milestones.push(safeTarget);
        } else {
            const steps = Math.min(6, safeTarget - safeStart);
            for (let i = 1; i <= steps; i++) {
                const value = i === steps
                    ? safeTarget
                    : Math.min(safeTarget, safeStart + Math.ceil(((safeTarget - safeStart) * i) / steps));
                if (milestones[milestones.length - 1] !== value) {
                    milestones.push(value);
                }
            }
        }

        const nextDelayMs = () => {
            if (!usePacing) return 0;
            const baseMs = Math.max(2000, stepDelaySeconds * 1000);
            const jitter = 0.65 + Math.random() * 0.7; // 65%..135%
            return Math.max(2000, Math.round(baseMs * jitter));
        };

        let hadGrant = true;
        let authorizationSucceeded = false;

        try {
            try {
                hadGrant = (await getApplicationGrantId(applicationId)) !== null;
            } catch {
                hadGrant = true;
            }
            if (this.aborted) return false;

            const query = new URLSearchParams({
                client_id: applicationId,
                response_type: "code",
                scope: "identify applications.entitlements",
                state: "",
            });
            const authRes = await RestAPI.post({
                url: `/oauth2/authorize?${query}`,
                body: { authorize: true },
            });

            const location: unknown = authRes?.body?.location;
            const authCode = typeof location === "string"
                ? new URL(location).searchParams.get("code")
                : null;
            authorizationSucceeded = Boolean(authCode);

            if (this.aborted || !authCode) {
                if (!authCode) {
                    logger.warn(`Missing OAuth2 code for ACHIEVEMENT_IN_ACTIVITY quest "${questName}"`);
                }
                return false;
            }

            const proxyTicket = await getActivityProxyTicket(applicationId);
            if (this.aborted) return false;

            logger.info(
                `Completing ACHIEVEMENT_IN_ACTIVITY quest "${questName}" (app=${applicationId}, milestones=[${milestones.join(",")}], avgStepDelay=${stepDelaySeconds}s, hasTicket=${Boolean(proxyTicket)})...`
            );

            if (canStep) {
                const authResult = await AutoQuestNative!.authorizeActivityAchievement(
                    applicationId,
                    authCode,
                    quest.id,
                    proxyTicket
                );

                if (!authResult?.token) {
                    logger.warn(`ACHIEVEMENT_IN_ACTIVITY auth failed for "${questName}": ${authResult?.error ?? "unknown error"}`);
                    return false;
                }

                for (const stepValue of milestones) {
                    const delayMs = nextDelayMs();
                    if (delayMs > 0) {
                        const ok = await this.abortableSleep(delayMs);
                        if (!ok) return false;
                    }

                    const stepResult = await AutoQuestNative!.submitActivityAchievementProgress(
                        applicationId,
                        authResult.token,
                        stepValue,
                        quest.id,
                        proxyTicket
                    );

                    if (!stepResult?.success) {
                        if (stepValue < safeTarget) {
                            logger.warn(`Intermediate progress ${stepValue}/${safeTarget} failed for "${questName}": ${stepResult?.error ?? "unknown"}`);
                            continue;
                        }
                        logger.warn(`ACHIEVEMENT_IN_ACTIVITY failed for "${questName}": ${stepResult?.error ?? "unknown error"}`);
                        return false;
                    }

                    this.setState({
                        questId: quest.id,
                        questName,
                        taskName: "ACHIEVEMENT_IN_ACTIVITY",
                        secondsDone: stepValue,
                        secondsNeeded: safeTarget,
                    });
                }
            } else {
                const delayMs = nextDelayMs();
                if (delayMs > 0) {
                    const ok = await this.abortableSleep(delayMs);
                    if (!ok) return false;
                }

                const result = await AutoQuestNative!.completeActivityAchievement(
                    applicationId,
                    authCode,
                    safeTarget,
                    quest.id,
                    proxyTicket
                );

                if (!result?.success) {
                    logger.warn(`ACHIEVEMENT_IN_ACTIVITY failed for "${questName}": ${result?.error ?? "unknown error"}`);
                    return false;
                }

                this.setState({
                    questId: quest.id,
                    questName,
                    taskName: "ACHIEVEMENT_IN_ACTIVITY",
                    secondsDone: safeTarget,
                    secondsNeeded: safeTarget,
                });
            }

            logger.info(`ACHIEVEMENT_IN_ACTIVITY quest "${questName}" completed!`);
            return true;
        } catch (err) {
            logger.error(`ACHIEVEMENT_IN_ACTIVITY error for "${questName}"`, err);
            return false;
        } finally {
            if (authorizationSucceeded && !hadGrant) {
                try {
                    const grantId = await getApplicationGrantId(applicationId);
                    if (grantId) {
                        await RestAPI.del({ url: `/oauth2/tokens/${encodeURIComponent(grantId)}` });
                    }
                } catch (deauthErr) {
                    logger.warn(`Failed to revoke temporary OAuth2 grant for ${applicationId}`, deauthErr);
                }
            }
        }
    }

    private async completePlayOnDesktopViaHeartbeat(
        quest: Quest,
        taskName: "PLAY_ON_DESKTOP" | "PLAY_ON_DESKTOP_V2",
        applicationId: string,
        initialSecondsDone: number,
        secondsNeeded: number
    ): Promise<boolean> {
        const questName = quest.config.messages.questName;
        let secondsDone = initialSecondsDone;

        logger.info(`Completing ${taskName} quest "${questName}" via direct API heartbeat (DiscordNative unavailable, ~${Math.ceil((secondsNeeded - initialSecondsDone) / 60)} min left).`);

        while (!this.aborted) {
            const res = await RestAPI.post({
                url: `/quests/${quest.id}/heartbeat`,
                body: { application_id: applicationId, terminal: false },
            });

            const progress = quest.config.configVersion === 1
                ? (res.body?.stream_progress_seconds ?? secondsDone)
                : Math.floor(res.body?.progress?.[taskName]?.value ?? secondsDone);
            secondsDone = progress;

            this.setState({
                questId: quest.id,
                questName,
                taskName,
                secondsDone: progress,
                secondsNeeded,
            });

            if (progress >= secondsNeeded || res.body?.completed_at != null) {
                try {
                    await RestAPI.post({
                        url: `/quests/${quest.id}/heartbeat`,
                        body: { application_id: applicationId, terminal: true },
                    });
                } catch {
                    // Ignore terminal heartbeat errors if the quest is already marked completed
                }
                break;
            }

            const ok = await this.abortableSleep(20 * 1000);
            if (!ok) return false;
        }

        if (this.aborted) return false;
        logger.info(`${taskName} quest "${questName}" completed!`);
        return true;
    }

    private async completePlayOnDesktopQuest(
        quest: Quest,
        taskName: "PLAY_ON_DESKTOP" | "PLAY_ON_DESKTOP_V2",
        applicationId: string,
        initialSecondsDone: number,
        secondsNeeded: number
    ): Promise<boolean> {
        const questName = quest.config.messages.questName;
        if (initialSecondsDone >= secondsNeeded) return true;

        const hasDiscordNative = typeof (window as unknown as { DiscordNative?: unknown }).DiscordNative !== "undefined";
        if (!hasDiscordNative) {
            return await this.completePlayOnDesktopViaHeartbeat(
                quest,
                taskName,
                applicationId,
                initialSecondsDone,
                secondsNeeded
            );
        }

        const pid = Math.floor(Math.random() * 30000) + 1000;
        const res = await RestAPI.get({ url: `/applications/public?application_ids=${applicationId}` });
        const appData = res.body?.[0];
        if (!appData) {
            logger.warn(`No application data returned for ${applicationId}`);
            return false;
        }

        const currentPlatform = (window as unknown as {
            DiscordNative?: { process?: { platform?: string } };
        }).DiscordNative?.process?.platform;
        const currentOs: "win32" | "darwin" | "linux" =
            currentPlatform === "darwin" || currentPlatform === "linux" || currentPlatform === "win32"
                ? currentPlatform
                : /mac/i.test(navigator.userAgent)
                    ? "darwin"
                    : /linux/i.test(navigator.userAgent)
                        ? "linux"
                        : "win32";

        const executables: Array<{ os?: string; name?: string }> = Array.isArray(appData.executables)
            ? appData.executables
            : [];
        const matchedExe =
            executables.find(x => x.os === currentOs)
            ?? executables.find(x => x.os === "win32")
            ?? executables[0];
        const exeOs = matchedExe?.os ?? currentOs;
        const safeAppName = String(appData.name ?? applicationId).replace(/[\/\\:*?"<>|]/g, "");
        let exeName: string = matchedExe?.name?.replace(/>/g, "")
            ?? (exeOs === "win32" ? `${safeAppName}.exe` : safeAppName);

        let cmdLine: string;
        let exePath: string;
        if (exeOs === "darwin") {
            cmdLine = `/Applications/${safeAppName}.app/Contents/MacOS/${exeName}`;
            exePath = cmdLine;
        } else if (exeOs === "linux") {
            cmdLine = `/usr/bin/${exeName}`;
            exePath = cmdLine;
        } else {
            if (!/\.[a-z0-9]+$/i.test(exeName)) {
                exeName = `${exeName}.exe`;
            }
            const winExe = exeName.replace(/\//g, "\\");
            const posixExe = exeName.replace(/\\/g, "/");
            cmdLine = `C:\\Program Files\\${safeAppName}\\${winExe}`;
            exePath = `c:/program files/${safeAppName.toLowerCase()}/${posixExe}`;
        }

        const fakeGame = {
            cmdLine,
            exeName,
            exePath,
            hidden: false,
            isLauncher: false,
            id: applicationId,
            name: appData.name,
            pid,
            pidPath: [pid],
            processName: appData.name,
            start: Date.now(),
        };

        const rgs = RunningGameStore as unknown as {
            getRunningGames: () => Array<Record<string, unknown>>;
            getGameForPID: (pid: number) => Record<string, unknown> | undefined;
        };

        const realGames = rgs.getRunningGames();
        const fakeGames = [fakeGame];
        const realGetRunningGames = rgs.getRunningGames;
        const realGetGameForPID = rgs.getGameForPID;

        rgs.getRunningGames = () => fakeGames;
        rgs.getGameForPID = (targetPid: number) => fakeGames.find(x => x.pid === targetPid);
        FluxDispatcher.dispatch({ type: "RUNNING_GAMES_CHANGE", removed: realGames, added: [fakeGame], games: fakeGames });

        logger.info(`Spoofed game "${appData.name}" for "${questName}" (~${Math.ceil((secondsNeeded - initialSecondsDone) / 60)} min left).`);

        return await new Promise<boolean>(resolve => {
            let settled = false;

            const unregisterCleanup = this.registerCleanup(() => {
                if (settled) return;
                settled = true;
                rgs.getRunningGames = realGetRunningGames;
                rgs.getGameForPID = realGetGameForPID;
                FluxDispatcher.dispatch({ type: "RUNNING_GAMES_CHANGE", removed: [fakeGame], added: realGames, games: realGames });
                FluxDispatcher.unsubscribe("QUESTS_SEND_HEARTBEAT_SUCCESS", onHeartbeat);
                resolve(false);
            });

            const onHeartbeat = (data: {
                questId?: string;
                userStatus?: Quest["userStatus"];
            }) => {
                if (data?.questId && data.questId !== quest.id) return;
                if (data?.userStatus?.questId && data.userStatus.questId !== quest.id) return;

                const progress = quest.config.configVersion === 1
                    ? (data?.userStatus?.streamProgressSeconds ?? 0)
                    : Math.floor(data?.userStatus?.progress?.[taskName]?.value ?? 0);

                this.setState({
                    questId: quest.id,
                    questName,
                    taskName,
                    secondsDone: progress,
                    secondsNeeded,
                });

                if (progress >= secondsNeeded || data?.userStatus?.completedAt) {
                    logger.info(`${taskName} quest "${questName}" completed!`);
                    if (!settled) {
                        settled = true;
                        rgs.getRunningGames = realGetRunningGames;
                        rgs.getGameForPID = realGetGameForPID;
                        FluxDispatcher.dispatch({ type: "RUNNING_GAMES_CHANGE", removed: [fakeGame], added: realGames, games: realGames });
                        FluxDispatcher.unsubscribe("QUESTS_SEND_HEARTBEAT_SUCCESS", onHeartbeat);
                        unregisterCleanup();
                        resolve(true);
                    }
                }
            };

            FluxDispatcher.subscribe("QUESTS_SEND_HEARTBEAT_SUCCESS", onHeartbeat);
        });
    }

    private async completeStreamOnDesktopQuest(
        quest: Quest,
        applicationId: string,
        initialSecondsDone: number,
        secondsNeeded: number
    ): Promise<boolean> {
        const questName = quest.config.messages.questName;
        if (initialSecondsDone >= secondsNeeded) return true;

        const pid = Math.floor(Math.random() * 30000) + 1000;
        const ass = ApplicationStreamingStore as unknown as {
            getStreamerActiveStreamMetadata: () => { id: string; pid: number; sourceName: string | null } | null;
        };

        const realFunc = ass.getStreamerActiveStreamMetadata;
        ass.getStreamerActiveStreamMetadata = () => ({
            id: applicationId,
            pid,
            sourceName: null,
        });

        const minutesLeft = Math.ceil((secondsNeeded - initialSecondsDone) / 60);
        logger.info(`Spoofed stream for "${questName}". Stream any window in VC with 1+ person for ~${minutesLeft} min.`);
        showToast({
            text: `AutoQuest: stream any window in a voice channel (~${minutesLeft} min) for "${questName}"`,
            variant: "default",
        });

        return await new Promise<boolean>(resolve => {
            let settled = false;

            const unregisterCleanup = this.registerCleanup(() => {
                if (settled) return;
                settled = true;
                ass.getStreamerActiveStreamMetadata = realFunc;
                FluxDispatcher.unsubscribe("QUESTS_SEND_HEARTBEAT_SUCCESS", onHeartbeat);
                resolve(false);
            });

            const onHeartbeat = (data: {
                questId?: string;
                userStatus?: Quest["userStatus"];
            }) => {
                if (data?.questId && data.questId !== quest.id) return;
                if (data?.userStatus?.questId && data.userStatus.questId !== quest.id) return;

                const progress = quest.config.configVersion === 1
                    ? (data?.userStatus?.streamProgressSeconds ?? 0)
                    : Math.floor(data?.userStatus?.progress?.STREAM_ON_DESKTOP?.value ?? 0);

                this.setState({
                    questId: quest.id,
                    questName,
                    taskName: "STREAM_ON_DESKTOP",
                    secondsDone: progress,
                    secondsNeeded,
                });

                if (progress >= secondsNeeded || data?.userStatus?.completedAt) {
                    logger.info(`STREAM_ON_DESKTOP quest "${questName}" completed!`);
                    if (!settled) {
                        settled = true;
                        ass.getStreamerActiveStreamMetadata = realFunc;
                        FluxDispatcher.unsubscribe("QUESTS_SEND_HEARTBEAT_SUCCESS", onHeartbeat);
                        unregisterCleanup();
                        resolve(true);
                    }
                }
            };

            FluxDispatcher.subscribe("QUESTS_SEND_HEARTBEAT_SUCCESS", onHeartbeat);
        });
    }

    private async completePlayActivityQuest(quest: Quest, secondsNeeded: number): Promise<boolean> {
        const questName = quest.config.messages.questName;
        const guilds = Object.values(GuildChannelStore.getAllGuilds() as Record<string, { VOCAL?: Array<{ channel?: { id: string } }> } | null>);
        const channelId =
            ChannelStore.getSortedPrivateChannels()[0]?.id
            ?? guilds.find(x => x != null && (x.VOCAL?.length ?? 0) > 0)?.VOCAL?.[0]?.channel?.id;

        if (!channelId) {
            logger.warn(`No private or voice channel found for PLAY_ACTIVITY quest "${questName}"`);
            return false;
        }

        const streamKey = `call:${channelId}:1`;
        logger.info(`Completing PLAY_ACTIVITY quest "${questName}" via channel ${channelId}.`);

        while (!this.aborted) {
            const res = await RestAPI.post({
                url: `/quests/${quest.id}/heartbeat`,
                body: { stream_key: streamKey, terminal: false },
            });
            const progress: number = res.body?.progress?.PLAY_ACTIVITY?.value ?? 0;

            this.setState({
                questId: quest.id,
                questName,
                taskName: "PLAY_ACTIVITY",
                secondsDone: progress,
                secondsNeeded,
            });

            if (progress >= secondsNeeded) {
                await RestAPI.post({
                    url: `/quests/${quest.id}/heartbeat`,
                    body: { stream_key: streamKey, terminal: true },
                });
                break;
            }

            const ok = await this.abortableSleep(20 * 1000);
            if (!ok) return false;
        }

        if (this.aborted) return false;
        logger.info(`PLAY_ACTIVITY quest "${questName}" completed!`);
        return true;
    }

    public start() {
        this.aborted = false;
    }

    public cancelActiveQuest() {
        this.stop();
        this.aborted = false;
        showToast({
            text: "AutoQuest: stopped active quest.",
            variant: "default",
        });
    }

    public async forceRunAvailableQuests(options: QuestRunnerOptions): Promise<void> {
        if (this.activeScanPromise) {
            await this.activeScanPromise;
        }

        if (this.runningQuestId !== null && this.activeState) {
            const pct = this.activeState.secondsNeeded > 0
                ? Math.min(100, Math.floor((this.activeState.secondsDone / this.activeState.secondsNeeded) * 100))
                : 0;
            showToast({
                text: `AutoQuest: "${this.activeState.questName}" is already running (${pct}%).`,
                variant: "default",
            });
            return;
        }

        this.aborted = false;
        this.attemptedEnrollAt.clear();
        this.failedQuestAt.clear();

        showToast({
            text: "AutoQuest: checking for available quests...",
            variant: "default",
        });

        this.suppressAutoScan = true;
        let scanResult: ScanResult = { started: false };
        try {
            await fetchCurrentQuests();
            if (this.aborted) return;

            const available = getAvailableRunnableQuests(options.completeStreamQuests, options.orbsOnly);
            if (available.length === 0) {
                showToast({
                    text: options.orbsOnly
                        ? "AutoQuest: no available Orbs quests to run right now."
                        : "AutoQuest: no available quests to run right now.",
                    variant: "default",
                });
                return;
            }

            showToast({
                text: `AutoQuest: starting ${available.length} available quest${available.length > 1 ? "s" : ""}...`,
                variant: "success",
            });

            scanResult = await this.scanAndProcess(
                {
                    ...options,
                    autoAccept: true,
                    autoComplete: true,
                },
                { manual: true }
            );
        } finally {
            this.suppressAutoScan = false;
        }

        if (!scanResult.started && this.runningQuestId === null && !this.aborted) {
            showToast({
                text: `AutoQuest: could not start quest (${scanResult.reason ?? "unknown error"}).`,
                variant: "critical",
            });
        }
    }

    public stop() {
        this.aborted = true;
        const fns = this.cleanupFns.splice(0);
        for (const fn of fns) {
            try {
                fn();
            } catch (err) {
                logger.error("Cleanup error", err);
            }
        }
        this.runningQuestId = null;
        this.scanning = false;
        this.setState(null);
    }
}

function secondsDoneOrZero(val: number): number {
    return Number.isFinite(val) && val > 0 ? val : 0;
}

export const questRunner = new QuestRunner();

export async function runAutoQuestUpdateCheck(manual: boolean): Promise<void> {
    const clientName = typeof IS_VESKTOP !== "undefined" && IS_VESKTOP ? "Vesktop" : "Discord";

    if (!AutoQuestNative?.checkAndUpdatePlugin) {
        if (manual) {
            showToast({
                text: `AutoQuest: native updater unavailable (restart ${clientName} completely).`,
                variant: "critical",
            });
        }
        return;
    }

    if (manual) {
        showToast({
            text: "AutoQuest: checking for updates...",
            variant: "default",
        });
    }

    try {
        const res = await AutoQuestNative.checkAndUpdatePlugin({ autoInstall: true });
        if (res.status === "updated") {
            const shortSha = res.latestSha ? res.latestSha.slice(0, 7) : "latest";
            const summary = res.message ? ` (${res.message})` : "";
            logger.info(`AutoQuest updated to ${shortSha}${summary}. Restart ${clientName} to apply.`);
            showNotification({
                title: "AutoQuest Updated!",
                body: `Updated to ${shortSha}${summary}. Fully quit and relaunch ${clientName} to apply.`,
                dismissOnClick: true,
            });
            showToast({
                text: `AutoQuest updated (${shortSha})! Quit & relaunch ${clientName} to apply.`,
                variant: "success",
            });
        } else if (res.status === "up_to_date") {
            if (manual) {
                showToast({
                    text: "AutoQuest is already up to date!",
                    variant: "success",
                });
            }
        } else if (res.status === "busy") {
            if (manual) {
                showToast({
                    text: "AutoQuest: update check already in progress...",
                    variant: "default",
                });
            }
        } else if (res.status === "error") {
            logger.warn("AutoQuest update check failed:", res.error);
            if (manual) {
                showToast({
                    text: `AutoQuest update failed: ${res.error ?? "unknown error"}`,
                    variant: "critical",
                });
            }
        }
    } catch (err) {
        logger.warn("AutoQuest update check error:", err);
        if (manual) {
            showToast({
                text: `AutoQuest update failed: ${err instanceof Error ? err.message : String(err)}`,
                variant: "critical",
            });
        }
    }
}
