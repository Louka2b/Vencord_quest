/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { execFile } from "child_process";
import type { IpcMainInvokeEvent } from "electron";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "fs";
import { homedir } from "os";
import { delimiter, dirname, join, resolve } from "path";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

const GITHUB_REPO = "Louka2b/Vencord_quest";
const GITHUB_BRANCH = "main";
const PLUGIN_FILES = [
    "index.tsx",
    "native.ts",
    "types.ts",
    "questRunner.ts",
    "orbsShop.ts",
    "QuestBadge.tsx",
    "OrbsShopWidget.tsx",
    "style.css",
] as const;
const DISCORD_BUNDLE_FILES = [
    "patcher.js",
    "patcher.js.LEGAL.txt",
    "patcher.js.map",
    "preload.js",
    "preload.js.map",
    "renderer.js",
    "renderer.js.LEGAL.txt",
    "renderer.js.map",
    "renderer.css",
    "renderer.css.map",
] as const;
const VESKTOP_BUNDLE_FILES = [
    "vencordDesktopMain.js",
    "vencordDesktopMain.js.LEGAL.txt",
    "vencordDesktopMain.js.map",
    "vencordDesktopPreload.js",
    "vencordDesktopPreload.js.map",
    "vencordDesktopRenderer.js",
    "vencordDesktopRenderer.js.LEGAL.txt",
    "vencordDesktopRenderer.js.map",
    "vencordDesktopRenderer.css",
    "vencordDesktopRenderer.css.map",
] as const;
const VERSION_FILE = ".autoquest-version";
let updateInProgress = false;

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

function buildAugmentedEnv(): NodeJS.ProcessEnv {
    const env = { ...process.env };
    const home = homedir();
    const extraPaths: string[] = [];

    if (process.platform === "win32") {
        if (process.env.APPDATA) extraPaths.push(join(process.env.APPDATA, "npm"));
        if (process.env.LOCALAPPDATA) extraPaths.push(join(process.env.LOCALAPPDATA, "pnpm"));
        if (process.env.ProgramFiles) {
            extraPaths.push(join(process.env.ProgramFiles, "nodejs"));
            extraPaths.push(join(process.env.ProgramFiles, "Git", "cmd"));
        }
        if (process.env["ProgramFiles(x86)"]) {
            extraPaths.push(join(process.env["ProgramFiles(x86)"], "nodejs"));
        }
        if (process.env.NVM_SYMLINK) extraPaths.push(process.env.NVM_SYMLINK);
        extraPaths.push(join(home, ".volta", "bin"));
        if (process.env.LOCALAPPDATA) extraPaths.push(join(process.env.LOCALAPPDATA, "Volta", "bin"));
        extraPaths.push(join(home, ".bun", "bin"));
        extraPaths.push(join(home, "scoop", "shims"));
    } else {
        extraPaths.push(
            "/home/linuxbrew/.linuxbrew/bin",
            "/home/linuxbrew/.linuxbrew/sbin",
            join(home, ".linuxbrew", "bin"),
            "/opt/homebrew/bin",
            "/usr/local/bin",
            join(home, ".local", "share", "pnpm"),
            join(home, ".volta", "bin"),
            join(home, ".local", "share", "fnm", "aliases", "default", "bin"),
            join(home, ".local", "share", "mise", "shims"),
            join(home, ".asdf", "shims"),
            join(home, ".bun", "bin"),
            join(home, ".npm-global", "bin"),
            join(home, ".local", "bin"),
            "/usr/bin",
            "/bin",
        );

        const nvmDir = join(home, ".nvm", "versions", "node");
        if (existsSync(nvmDir)) {
            try {
                const parseSemver = (v: string) =>
                    v.replace(/^v/, "").split(".").map(part => Number.parseInt(part, 10) || 0);
                const versions = readdirSync(nvmDir).sort((a, b) => {
                    const pa = parseSemver(a);
                    const pb = parseSemver(b);
                    for (let i = 0; i < 3; i++) {
                        if ((pb[i] ?? 0) !== (pa[i] ?? 0)) return (pb[i] ?? 0) - (pa[i] ?? 0);
                    }
                    return 0;
                });
                if (versions[0]) {
                    extraPaths.unshift(join(nvmDir, versions[0], "bin"));
                }
            } catch {
                // Ignore nvm directory read errors
            }
        }
    }

    const currentPath = env.PATH ?? env.Path ?? "";
    const merged = [...extraPaths, ...currentPath.split(delimiter).filter(Boolean)];
    const unique = Array.from(new Set(merged)).join(delimiter);
    env.PATH = unique;
    if (process.platform === "win32") {
        env.Path = unique;
    }
    return env;
}

function getVesktopConfigDirs(): string[] {
    const home = homedir();
    const candidates: string[] = [];

    if (process.env.VENCORD_USER_DATA_DIR) {
        candidates.push(process.env.VENCORD_USER_DATA_DIR);
    }

    if (process.platform === "darwin") {
        candidates.push(join(home, "Library", "Application Support", "vesktop"));
    } else if (process.platform === "linux") {
        const xdgConfig = process.env.XDG_CONFIG_HOME || join(home, ".config");
        candidates.push(
            join(xdgConfig, "vesktop"),
            join(home, ".config", "vesktop"),
            join(home, ".var", "app", "dev.vencord.Vesktop", "config", "vesktop"),
            join(home, "snap", "vesktop", "current", ".config", "vesktop"),
        );
    } else if (process.platform === "win32") {
        if (process.env.APPDATA) {
            candidates.push(join(process.env.APPDATA, "vesktop"));
        }
    }

    return Array.from(new Set(candidates)).filter(dir => existsSync(dir));
}

function getVesktopCustomVencordDirs(): string[] {
    const dirs: string[] = [];
    for (const configDir of getVesktopConfigDirs()) {
        const statePath = join(configDir, "state.json");
        if (!existsSync(statePath)) continue;
        try {
            const raw = readFileSync(statePath, "utf8").replace(/^\uFEFF/, "");
            const parsed = JSON.parse(raw) as { vencordDir?: unknown };
            if (typeof parsed?.vencordDir === "string" && parsed.vencordDir.trim() !== "" && existsSync(parsed.vencordDir)) {
                dirs.push(parsed.vencordDir);
            }
        } catch {
            // Ignore malformed or unreadable Vesktop state files
        }
    }
    return Array.from(new Set(dirs));
}

function findVencordSourceDir(): string | null {
    const home = homedir();
    const candidates: string[] = [];
    if (process.env.VENCORD_DIR) candidates.push(process.env.VENCORD_DIR);
    for (const customDir of getVesktopCustomVencordDirs()) {
        candidates.push(dirname(customDir));
    }
    candidates.push(
        join(home, "Vencord"),
        join(home, "vencord"),
        join(home, "Documents", "Vencord"),
        join(home, "src", "Vencord"),
        join(home, ".local", "share", "Vencord-src"),
    );
    if (process.platform === "win32") {
        candidates.push(join(home, "Desktop", "Vencord"), "C:\\Vencord");
        if (process.env.LOCALAPPDATA) {
            candidates.push(join(process.env.LOCALAPPDATA, "Vencord-src"));
            candidates.push(join(process.env.LOCALAPPDATA, "VencordSrc"));
            candidates.push(join(process.env.LOCALAPPDATA, "Vencord"));
        }
    }

    const unique = Array.from(new Set(candidates));
    const withAutoQuest = unique.find(dir =>
        existsSync(join(dir, "package.json")) && existsSync(join(dir, "src", "userplugins", "autoQuest"))
    );
    if (withAutoQuest) return withAutoQuest;

    return unique.find(dir =>
        existsSync(join(dir, "package.json")) && existsSync(join(dir, "src", "plugins"))
    ) ?? null;
}

function getDiscordVencordDistDirs(): string[] {
    const home = homedir();
    const candidates: string[] = [];

    if (process.platform === "darwin") {
        candidates.push(join(home, "Library", "Application Support", "Vencord", "dist"));
    } else if (process.platform === "linux") {
        const xdgConfig = process.env.XDG_CONFIG_HOME || join(home, ".config");
        candidates.push(
            join(xdgConfig, "Vencord", "dist"),
            join(home, ".config", "Vencord", "dist"),
            join(home, ".config", "VencordData", "dist"),
            join(home, ".var", "app", "com.discordapp.Discord", "config", "Vencord", "dist"),
            join(home, ".var", "app", "com.discordapp.DiscordPTB", "config", "Vencord", "dist"),
            join(home, ".var", "app", "com.discordapp.DiscordCanary", "config", "Vencord", "dist"),
            join(home, "snap", "discord", "current", ".config", "Vencord", "dist"),
        );

        const scanLinuxAsar = (asarPath: string) => {
            if (!existsSync(asarPath)) return;
            try {
                const content = readFileSync(asarPath, "utf8");
                const match = content.match(/require\("([^"\r\n]+patcher\.js)"\)/);
                if (match?.[1]) {
                    candidates.push(dirname(match[1]));
                }
            } catch {
                // Ignore unreadable asar files
            }
        };

        for (const flatpakRoot of [
            join(home, ".local", "share", "flatpak", "app"),
            "/var/lib/flatpak/app",
        ]) {
            for (const appId of [
                "com.discordapp.Discord",
                "com.discordapp.DiscordPTB",
                "com.discordapp.DiscordCanary",
            ]) {
                const filesDir = join(flatpakRoot, appId, "current", "active", "files");
                if (!existsSync(filesDir)) continue;
                try {
                    for (const sub of readdirSync(filesDir)) {
                        scanLinuxAsar(join(filesDir, sub, "resources", "app.asar"));
                    }
                } catch {
                    // Ignore unreadable Flatpak app directories
                }
            }
        }

        for (const baseDir of ["/opt", "/usr/share", "/usr/lib64", "/usr/lib"]) {
            if (!existsSync(baseDir)) continue;
            try {
                for (const entry of readdirSync(baseDir)) {
                    if (/^discord/i.test(entry)) {
                        scanLinuxAsar(join(baseDir, entry, "resources", "app.asar"));
                    }
                }
            } catch {
                // Ignore unreadable Linux system directories
            }
        }
    } else if (process.platform === "win32") {
        if (process.env.APPDATA) {
            candidates.push(join(process.env.APPDATA, "Vencord", "dist"));
            candidates.push(join(process.env.APPDATA, "VencordData", "dist"));
        }
        if (process.env.LOCALAPPDATA) {
            candidates.push(join(process.env.LOCALAPPDATA, "Vencord", "dist"));
            for (const channel of ["Discord", "DiscordPTB", "DiscordCanary"]) {
                const channelRoot = join(process.env.LOCALAPPDATA, channel);
                if (!existsSync(channelRoot)) continue;
                try {
                    for (const entry of readdirSync(channelRoot)) {
                        if (!/^app-/i.test(entry)) continue;
                        const asarPath = join(channelRoot, entry, "resources", "app.asar");
                        if (!existsSync(asarPath)) continue;
                        const content = readFileSync(asarPath, "utf8");
                        const match = content.match(/require\("([^"\r\n]+patcher\.js)"\)/);
                        if (match?.[1]) {
                            const patcherPath = match[1].replace(/\\\\/g, "\\");
                            candidates.push(dirname(patcherPath));
                        }
                    }
                } catch {
                    // Ignore unreadable Windows app directories
                }
            }
        }
    }

    return Array.from(new Set(candidates)).filter(dir => existsSync(dir));
}

async function runPnpmCommand(vencordDir: string, pnpmArgs: string[], timeoutMs: number): Promise<void> {
    const env = buildAugmentedEnv();
    const attempts: Array<{ cmd: string; args: string[] }> = process.platform === "win32"
        ? [
            { cmd: "pnpm", args: pnpmArgs },
            { cmd: "npx", args: ["--yes", "pnpm", ...pnpmArgs] },
            { cmd: "corepack", args: ["pnpm", ...pnpmArgs] },
        ]
        : [
            { cmd: "pnpm", args: pnpmArgs },
            { cmd: "corepack", args: ["pnpm", ...pnpmArgs] },
            { cmd: "npx", args: ["--yes", "pnpm", ...pnpmArgs] },
        ];

    let lastError = "pnpm not found.";
    for (const attempt of attempts) {
        try {
            await execFileAsync(attempt.cmd, attempt.args, {
                cwd: vencordDir,
                env,
                timeout: timeoutMs,
                windowsHide: true,
                shell: process.platform === "win32",
            });
            return;
        } catch (err) {
            const e = err as { message?: string; stderr?: string };
            const msg = e.stderr?.trim() || e.message || String(err);
            lastError = msg;
            if (!/ENOENT|not recognized|command not found/i.test(msg)) {
                throw new Error(`Vencord ${pnpmArgs.join(" ")} failed: ${msg}`);
            }
        }
    }

    throw new Error(`Could not run pnpm ${pnpmArgs.join(" ")}: ${lastError}`);
}

async function runPnpmBuild(vencordDir: string): Promise<void> {
    if (!existsSync(join(vencordDir, "node_modules"))) {
        await runPnpmCommand(vencordDir, ["install"], 180_000);
    }
    await runPnpmCommand(vencordDir, ["build"], 120_000);
}

export async function checkAndUpdatePlugin(
    event: IpcMainInvokeEvent,
    options?: { autoInstall?: boolean }
): Promise<{
    status: "up_to_date" | "update_available" | "updated" | "busy" | "error";
    currentSha?: string;
    latestSha?: string;
    message?: string;
    error?: string;
}> {
    if (!isTrustedSender(event)) {
        return { status: "error", error: "Untrusted request sender." };
    }

    if (updateInProgress) {
        return { status: "busy" };
    }

    updateInProgress = true;
    try {
        const commitRes = await fetch(
            `https://api.github.com/repos/${GITHUB_REPO}/commits/${GITHUB_BRANCH}`,
            {
                headers: {
                    "Accept": "application/vnd.github+json",
                    "User-Agent": "AutoQuest-Vencord-Plugin",
                },
                redirect: "error",
                signal: AbortSignal.timeout(15_000),
            }
        );

        if (!commitRes.ok) {
            await commitRes.body?.cancel();
            return { status: "error", error: `GitHub API HTTP ${commitRes.status}.` };
        }

        const commitData = await commitRes.json() as {
            sha?: unknown;
            commit?: { message?: unknown };
        };
        const remoteSha = typeof commitData?.sha === "string" ? commitData.sha.trim() : "";
        if (!/^[0-9a-f]{40}$/i.test(remoteSha)) {
            return { status: "error", error: "Invalid commit SHA returned by GitHub." };
        }
        const commitMessage = typeof commitData?.commit?.message === "string"
            ? commitData.commit.message.split("\n")[0].slice(0, 120)
            : undefined;

        const inFlatpak = Boolean(process.env.FLATPAK_ID) || existsSync("/.flatpak-info");
        const vencordDir = findVencordSourceDir();
        if (!vencordDir) {
            return {
                status: "error",
                error: inFlatpak
                    ? "Running inside a Flatpak sandbox. Update from your host terminal using ./install.sh --vesktop (or ./install.sh for Discord)."
                    : "Vencord source folder not found (expected ~/Vencord).",
            };
        }

        const pluginDir = join(vencordDir, "src", "userplugins", "autoQuest");
        const versionPath = join(pluginDir, VERSION_FILE);
        const localSha = existsSync(versionPath)
            ? readFileSync(versionPath, "utf8").replace(/^\uFEFF/, "").trim()
            : undefined;

        if (localSha === remoteSha) {
            return { status: "up_to_date", currentSha: localSha, latestSha: remoteSha };
        }

        const downloaded = new Map<string, string>();
        for (const file of PLUGIN_FILES) {
            const rawRes = await fetch(
                `https://raw.githubusercontent.com/${GITHUB_REPO}/${remoteSha}/${file}`,
                {
                    headers: { "User-Agent": "AutoQuest-Vencord-Plugin" },
                    redirect: "error",
                    signal: AbortSignal.timeout(20_000),
                }
            );
            if (!rawRes.ok) {
                await rawRes.body?.cancel();
                return { status: "error", error: `Failed to download ${file} (HTTP ${rawRes.status}).` };
            }
            const text = await rawRes.text();
            if (!text) {
                return { status: "error", error: `Downloaded ${file} was empty.` };
            }
            downloaded.set(file, text);
        }

        mkdirSync(pluginDir, { recursive: true });

        let allIdentical = true;
        const backups = new Map<string, string | null>();
        const normalizeEol = (s: string) => s.replace(/\r\n/g, "\n");
        for (const file of PLUGIN_FILES) {
            const targetPath = join(pluginDir, file);
            const existing = existsSync(targetPath) ? readFileSync(targetPath, "utf8") : null;
            backups.set(file, existing);
            if (existing === null || normalizeEol(existing) !== normalizeEol(downloaded.get(file)!)) {
                allIdentical = false;
            }
        }

        if (allIdentical) {
            writeFileSync(versionPath, `${remoteSha}\n`, "utf8");
            return { status: "up_to_date", currentSha: remoteSha, latestSha: remoteSha };
        }

        if (options?.autoInstall === false) {
            return {
                status: "update_available",
                currentSha: localSha,
                latestSha: remoteSha,
                message: commitMessage,
            };
        }

        for (const [file, content] of downloaded.entries()) {
            writeFileSync(join(pluginDir, file), content, "utf8");
        }

        try {
            await runPnpmBuild(vencordDir);
        } catch (buildErr) {
            // Restore previous plugin files if build fails so Vencord stays healthy
            for (const [file, prevContent] of backups.entries()) {
                if (prevContent !== null) {
                    writeFileSync(join(pluginDir, file), prevContent, "utf8");
                }
            }
            const errMsg = buildErr instanceof Error ? buildErr.message : String(buildErr);
            return {
                status: "error",
                error: inFlatpak && /Could not run pnpm/i.test(errMsg)
                    ? `${errMsg} (Flatpak sandbox cannot access host pnpm — run ./install.sh --vesktop or ./install.sh from your host terminal to update.)`
                    : errMsg,
            };
        }

        const builtDist = join(vencordDir, "dist");
        for (const distDir of getDiscordVencordDistDirs()) {
            if (resolve(distDir) === resolve(builtDist)) continue;
            for (const bundleFile of DISCORD_BUNDLE_FILES) {
                const src = join(builtDist, bundleFile);
                const dst = join(distDir, bundleFile);
                if (existsSync(src) && resolve(src) !== resolve(dst)) {
                    copyFileSync(src, dst);
                }
            }
        }
        for (const vesktopDistDir of getVesktopCustomVencordDirs()) {
            if (resolve(vesktopDistDir) === resolve(builtDist)) continue;
            for (const bundleFile of VESKTOP_BUNDLE_FILES) {
                const src = join(builtDist, bundleFile);
                const dst = join(vesktopDistDir, bundleFile);
                if (existsSync(src) && resolve(src) !== resolve(dst)) {
                    copyFileSync(src, dst);
                }
            }
        }

        writeFileSync(versionPath, `${remoteSha}\n`, "utf8");
        return {
            status: "updated",
            currentSha: localSha,
            latestSha: remoteSha,
            message: commitMessage,
        };
    } catch (err) {
        return {
            status: "error",
            error: err instanceof Error ? err.message : String(err),
        };
    } finally {
        updateInProgress = false;
    }
}
