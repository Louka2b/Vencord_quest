/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { IpcMainInvokeEvent } from "electron";

const ALLOWED_ORIGINS = new Set([
    "https://discord.com",
    "https://canary.discord.com",
    "https://ptb.discord.com",
]);
const REQUEST_TIMEOUT_MS = 30_000;

function isTrustedSender(event: IpcMainInvokeEvent): boolean {
    if (event.sender.isDestroyed()) return false;
    const frame = event.senderFrame;
    return frame != null && frame === event.sender.mainFrame && ALLOWED_ORIGINS.has(frame.origin);
}

function isSnowflake(value: unknown): value is string {
    return typeof value === "string" && /^[1-9]\d{0,19}$/.test(value) && BigInt(value) <= 0xffffffffffffffffn;
}

function isAuthCode(value: unknown): value is string {
    return typeof value === "string" && value.length > 0 && value.length <= 512 && /^[A-Za-z0-9._~-]+$/.test(value);
}

function isAuthToken(value: unknown): value is string {
    return typeof value === "string" && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value);
}

function isQuestTarget(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
}

function isProxyTicket(value: unknown): value is string | undefined | null {
    return value == null
        || value === ""
        || (typeof value === "string" && value.length <= 4096 && /^[A-Za-z0-9+/=._-]+$/.test(value));
}

function getActivityReferrer(origin: URL, proxyTicket?: string): string | undefined {
    if (!proxyTicket) return undefined;
    const referrer = new URL(origin);
    referrer.searchParams.set("instance_id", "example-cl-instance");
    referrer.searchParams.set("platform", "desktop");
    referrer.searchParams.set("discord_proxy_ticket", proxyTicket);
    return referrer.toString();
}

function getActivityHeaders(questId: string, authToken = "", activityReferrer?: string): Record<string, string> {
    const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "X-Auth-Token": authToken,
        "X-Discord-Quest-ID": questId,
    };
    if (activityReferrer) {
        headers.Referer = activityReferrer;
    }
    return headers;
}

async function authorizeActivity(
    origin: URL,
    authCode: string,
    questId: string,
    activityReferrer: string | undefined,
    signal: AbortSignal
): Promise<{ token: string | null; error: string | null }> {
    try {
        const response = await fetch(new URL("/.proxy/acf/authorize", origin), {
            method: "POST",
            headers: getActivityHeaders(questId, "", activityReferrer),
            body: JSON.stringify({ code: authCode }),
            redirect: "error",
            signal,
        });

        if (!response.ok) {
            await response.body?.cancel();
            return { token: null, error: `HTTP ${response.status}.` };
        }

        const data: unknown = await response.json();
        if (data == null || typeof data !== "object" || !("token" in data) || !isAuthToken((data as { token: unknown }).token)) {
            return { token: null, error: "Invalid authorization response." };
        }

        return { token: (data as { token: string }).token, error: null };
    } catch {
        return { token: null, error: "Request failed or timed out." };
    }
}

async function submitActivityProgress(
    origin: URL,
    authToken: string,
    questTarget: number,
    questId: string,
    activityReferrer: string | undefined,
    signal: AbortSignal
): Promise<{ success: boolean; error: string | null }> {
    try {
        const response = await fetch(new URL("/.proxy/acf/quest/progress", origin), {
            method: "POST",
            headers: getActivityHeaders(questId, authToken, activityReferrer),
            body: JSON.stringify({ progress: questTarget, quest_id: questId }),
            redirect: "error",
            signal,
        });

        let detail = await response.text();
        let data: unknown = null;
        try {
            data = JSON.parse(detail);
        } catch {
            // Ignore non-JSON error payloads
        }

        if (response.ok && data != null && typeof data === "object" && "status" in data && (data as { status: unknown }).status === "ok") {
            return { success: true, error: null };
        }

        const proxyTicket = activityReferrer
            ? new URL(activityReferrer).searchParams.get("discord_proxy_ticket")
            : null;
        for (const secret of [authToken, activityReferrer, proxyTicket]) {
            if (secret) {
                detail = detail.replaceAll(secret, "[redacted]").replaceAll(encodeURIComponent(secret), "[redacted]");
            }
        }

        return { success: false, error: `HTTP ${response.status}. ${detail || "Empty progress response."}` };
    } catch {
        return { success: false, error: "Request failed or timed out." };
    }
}

export async function authorizeActivityAchievement(
    event: IpcMainInvokeEvent,
    appId: string,
    authCode: string,
    questId: string,
    proxyTicket?: string
): Promise<{ token: string | null; error: string | null }> {
    if (!isTrustedSender(event)) {
        return { token: null, error: "Untrusted request sender." };
    }

    const badFields: string[] = [];
    if (!isSnowflake(appId)) badFields.push("appId");
    if (!isSnowflake(questId)) badFields.push("questId");
    if (!isAuthCode(authCode)) badFields.push("authCode");
    if (!isProxyTicket(proxyTicket)) badFields.push(`proxyTicket:${typeof proxyTicket}`);

    if (badFields.length > 0) {
        return { token: null, error: `Invalid authorization arguments (${badFields.join(", ")}).` };
    }

    const normalizedTicket = typeof proxyTicket === "string" && proxyTicket.length > 0
        ? proxyTicket
        : undefined;
    const origin = new URL(`https://${appId}.discordsays.com/`);
    const activityReferrer = getActivityReferrer(origin, normalizedTicket);
    const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);

    return await authorizeActivity(origin, authCode, questId, activityReferrer, signal);
}

export async function submitActivityAchievementProgress(
    event: IpcMainInvokeEvent,
    appId: string,
    authToken: string,
    progressValue: number,
    questId: string,
    proxyTicket?: string
): Promise<{ success: boolean; error: string | null }> {
    if (!isTrustedSender(event)) {
        return { success: false, error: "Untrusted request sender." };
    }

    const badFields: string[] = [];
    if (!isSnowflake(appId)) badFields.push("appId");
    if (!isSnowflake(questId)) badFields.push("questId");
    if (!isAuthToken(authToken)) badFields.push("authToken");
    if (!isQuestTarget(progressValue)) badFields.push("progressValue");
    if (!isProxyTicket(proxyTicket)) badFields.push(`proxyTicket:${typeof proxyTicket}`);

    if (badFields.length > 0) {
        return { success: false, error: `Invalid progress arguments (${badFields.join(", ")}).` };
    }

    const normalizedTicket = typeof proxyTicket === "string" && proxyTicket.length > 0
        ? proxyTicket
        : undefined;
    const origin = new URL(`https://${appId}.discordsays.com/`);
    const activityReferrer = getActivityReferrer(origin, normalizedTicket);
    const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);

    return await submitActivityProgress(origin, authToken, progressValue, questId, activityReferrer, signal);
}

export async function completeActivityAchievement(
    event: IpcMainInvokeEvent,
    appId: string,
    authCode: string,
    questTarget: number,
    questId: string,
    proxyTicket?: string
): Promise<{ success: boolean; error: string | null }> {
    if (!isTrustedSender(event)) {
        return { success: false, error: "Untrusted request sender." };
    }

    const badFields: string[] = [];
    if (!isSnowflake(appId)) badFields.push("appId");
    if (!isSnowflake(questId)) badFields.push("questId");
    if (!isAuthCode(authCode)) badFields.push("authCode");
    if (!isQuestTarget(questTarget)) badFields.push("questTarget");
    if (!isProxyTicket(proxyTicket)) badFields.push(`proxyTicket:${typeof proxyTicket}`);

    if (badFields.length > 0) {
        return { success: false, error: `Invalid completion arguments (${badFields.join(", ")}).` };
    }

    const normalizedTicket = typeof proxyTicket === "string" && proxyTicket.length > 0
        ? proxyTicket
        : undefined;
    const origin = new URL(`https://${appId}.discordsays.com/`);
    const activityReferrer = getActivityReferrer(origin, normalizedTicket);
    const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);

    const authorization = await authorizeActivity(origin, authCode, questId, activityReferrer, signal);
    if (!authorization.token) {
        return { success: false, error: `AUTH: ${authorization.error}` };
    }

    if (!isTrustedSender(event)) {
        return { success: false, error: "Request sender is no longer available." };
    }

    const progressResult = await submitActivityProgress(origin, authorization.token, questTarget, questId, activityReferrer, signal);
    if (!progressResult.success) {
        return { success: false, error: `PROGRESS: ${progressResult.error}` };
    }

    return { success: true, error: null };
}
