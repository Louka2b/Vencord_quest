/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { showNotification } from "@api/Notifications";
import { Logger } from "@utils/Logger";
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

const fetchCurrentQuestsNative = findByCodeLazy("QUESTS_FETCH_CURRENT_QUESTS_BEGIN") as () => Promise<unknown>;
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

export function getAvailableRunnableQuests(completeStreamQuests: boolean, orbsOnly = false): Quest[] {
    const isApp = typeof (window as unknown as { DiscordNative?: unknown }).DiscordNative !== "undefined";
    return getAllQuests().filter(quest => {
        if (quest.userStatus?.completedAt) return false;
        if (isQuestExpired(quest)) return false;
        if (orbsOnly && !hasOrbsReward(quest)) return false;
        const task = getSupportedTask(quest);
        if (!task) return false;
        if (task === "STREAM_ON_DESKTOP" && !completeStreamQuests) return false;
        if ((task === "PLAY_ON_DESKTOP" || task === "STREAM_ON_DESKTOP") && !isApp) return false;
        return true;
    });
}

export async function fetchCurrentQuests(): Promise<void> {
    try {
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

class QuestRunner {
    private runningQuestId: string | null = null;
    private activeState: QuestProgressState | null = null;
    private aborted = false;
    private scanning = false;
    private cleanupFns: Array<() => void> = [];
    private attemptedEnrollAt = new Map<string, number>();
    private notifiedQuestIds = new Set<string>();
    private listeners = new Set<StateListener>();

    public subscribe(listener: StateListener): () => void {
        this.listeners.add(listener);
        listener(this.activeState);
        return () => {
            this.listeners.delete(listener);
        };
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

    private async enrollInQuest(quest: Quest, taskName: SupportedTaskName): Promise<boolean> {
        const now = Date.now();
        const lastAttempt = this.attemptedEnrollAt.get(quest.id);
        if (lastAttempt && now - lastAttempt < ENROLL_COOLDOWN_MS) {
            return false;
        }
        this.attemptedEnrollAt.set(quest.id, now);

        const questName = quest.config.messages.questName;
        logger.info(`Auto-accepting quest "${questName}" (${quest.id}, ${taskName})`);

        try {
            const questCTA = getQuestCTA();
            const cta = taskName === "WATCH_VIDEO" || taskName === "WATCH_VIDEO_ON_MOBILE" || taskName === "PLAY_ACTIVITY"
                ? (questCTA?.START_QUEST ?? "START_QUEST")
                : (questCTA?.ACCEPT_QUEST ?? "ACCEPT_QUEST");

            const result = await enrollInQuestNative(quest.id, {
                questContent: 11,
                questContentCTA: cta,
                sourceQuestContent: 11,
            });

            if (result?.type === "cancelled") {
                logger.warn(`Enrollment cancelled for "${questName}" (possible captcha prompt).`);
                return false;
            }
        } catch (err) {
            logger.warn(`enrollInQuestNative failed for "${questName}", trying RestAPI fallback`, err);
            try {
                await RestAPI.post({
                    url: `/quests/${quest.id}/enroll`,
                    body: { location: 11, is_targeted: false },
                });
            } catch (apiErr) {
                logger.warn(`RestAPI enroll failed for "${questName}"`, apiErr);
                return false;
            }
        }

        const updated = getQuestStore()?.getQuest(quest.id) ?? quest;
        return Boolean(updated.userStatus?.enrolledAt);
    }

    public async scanAndProcess(options: QuestRunnerOptions): Promise<void> {
        if (this.aborted || this.scanning) return;
        const quests = getAllQuests();
        if (quests.length === 0) {
            logger.info("scanAndProcess: 0 quests in QuestStore.");
            return;
        }

        this.scanning = true;
        try {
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

            if (options.autoAccept) {
                for (const [index, quest] of enrollable.entries()) {
                    if (this.aborted) return;
                    if (index > 0) {
                        const ok = await this.abortableSleep(1500);
                        if (!ok) return;
                    }
                    const task = getSupportedTask(quest);
                    if (task) {
                        await this.enrollInQuest(quest, task);
                    }
                }
            }

            if (!options.autoComplete || this.runningQuestId !== null || this.aborted) {
                return;
            }

            const refreshed = getAllQuests();
            const isApp = typeof (window as unknown as { DiscordNative?: unknown }).DiscordNative !== "undefined";

            const runnable = refreshed.filter(quest => {
                if (!quest.userStatus?.enrolledAt || quest.userStatus?.completedAt) return false;
                if (isQuestExpired(quest)) return false;
                if (options.orbsOnly && !hasOrbsReward(quest)) return false;
                const task = getSupportedTask(quest);
                if (!task) return false;
                if (task === "STREAM_ON_DESKTOP" && !options.completeStreamQuests) return false;
                if ((task === "PLAY_ON_DESKTOP" || task === "STREAM_ON_DESKTOP") && !isApp) return false;
                return true;
            });

            logger.info(`scanAndProcess: runnable=${runnable.length}`);
            if (runnable.length === 0) return;

            // Prioritize automatic non-stream quests before STREAM_ON_DESKTOP
            runnable.sort((a, b) => {
                const ta = getSupportedTask(a);
                const tb = getSupportedTask(b);
                if (ta === "STREAM_ON_DESKTOP" && tb !== "STREAM_ON_DESKTOP") return 1;
                if (ta !== "STREAM_ON_DESKTOP" && tb === "STREAM_ON_DESKTOP") return -1;
                return 0;
            });

            const nextQuest = runnable[0];
            void this.runQuest(nextQuest, options);
        } finally {
            this.scanning = false;
        }
    }

    private async runQuest(quest: Quest, options: QuestRunnerOptions): Promise<void> {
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
            } else if (taskName === "PLAY_ON_DESKTOP") {
                if (!applicationId) {
                    logger.warn(`Missing applicationId for PLAY_ON_DESKTOP quest "${questName}"`);
                } else {
                    completed = await this.completePlayOnDesktopQuest(quest, applicationId, secondsDoneOrZero(initialSecondsDone), secondsNeeded);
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

        if (completed && !this.aborted) {
            const latestQuest = getQuestStore()?.getQuest(quest.id) ?? quest;
            this.notifyQuestReadyToClaim(latestQuest, options);
            await fetchCurrentQuests();
            if (!this.aborted) {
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

    private async completePlayOnDesktopQuest(
        quest: Quest,
        applicationId: string,
        initialSecondsDone: number,
        secondsNeeded: number
    ): Promise<boolean> {
        const questName = quest.config.messages.questName;
        if (initialSecondsDone >= secondsNeeded) return true;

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
        const exeName: string = matchedExe?.name?.replace(">", "") ?? safeAppName;

        let cmdLine: string;
        let exePath: string;
        if (exeOs === "darwin") {
            cmdLine = `/Applications/${safeAppName}.app/Contents/MacOS/${exeName}`;
            exePath = cmdLine;
        } else if (exeOs === "linux") {
            cmdLine = `/usr/bin/${exeName}`;
            exePath = cmdLine;
        } else {
            cmdLine = `C:\\Program Files\\${appData.name}\\${exeName}`;
            exePath = `c:/program files/${String(appData.name ?? applicationId).toLowerCase()}/${exeName}`;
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
                FluxDispatcher.dispatch({ type: "RUNNING_GAMES_CHANGE", removed: [fakeGame], added: [], games: [] });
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
                    : Math.floor(data?.userStatus?.progress?.PLAY_ON_DESKTOP?.value ?? 0);

                this.setState({
                    questId: quest.id,
                    questName,
                    taskName: "PLAY_ON_DESKTOP",
                    secondsDone: progress,
                    secondsNeeded,
                });

                if (progress >= secondsNeeded || data?.userStatus?.completedAt) {
                    logger.info(`PLAY_ON_DESKTOP quest "${questName}" completed!`);
                    if (!settled) {
                        settled = true;
                        rgs.getRunningGames = realGetRunningGames;
                        rgs.getGameForPID = realGetGameForPID;
                        FluxDispatcher.dispatch({ type: "RUNNING_GAMES_CHANGE", removed: [fakeGame], added: [], games: [] });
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

        showToast({
            text: "AutoQuest: checking for available quests...",
            variant: "default",
        });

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

        await this.scanAndProcess({
            ...options,
            autoAccept: true,
            autoComplete: true,
        });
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
