/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Logger } from "@utils/Logger";
import { RestAPI, showToast } from "@webpack/common";

const logger = new Logger("AutoQuest:OrbsShop", "#f23f42");

export const ORBS_SHOP_PATH = "/shop";
export const NITRO_ORBS_SKU_ID = "1298745361602449479";
export const DEFAULT_NITRO_ORBS_PRICE = 500;
export const DEFAULT_NITRO_DAYS_PER_UNIT = 1;

export interface OrbsShopState {
    balance: number | null;
    unitPrice: number;
    productName: string;
    loading: boolean;
    buying: boolean;
    boughtCount: number;
    targetCount: number;
    lastError: string | null;
}

type OrbsStateListener = (state: OrbsShopState) => void;

function createCheckoutUuid(): string {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        return crypto.randomUUID();
    }
    const bytes = new Uint8Array(16);
    if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
        crypto.getRandomValues(bytes);
    } else {
        for (let i = 0; i < bytes.length; i++) {
            bytes[i] = Math.floor(Math.random() * 256);
        }
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function readVirtualCurrencyStoreBalance(): number | null {
    try {
        const store = Vencord.Webpack.findStore("VirtualCurrencyStore") as {
            getCurrentBalance?: () => number;
            getBalance?: () => number;
            balance?: number;
        } | undefined;
        if (!store) return null;
        const candidate =
            typeof store.getCurrentBalance === "function"
                ? store.getCurrentBalance()
                : typeof store.getBalance === "function"
                    ? store.getBalance()
                    : store.balance;
        return typeof candidate === "number" && Number.isFinite(candidate) && candidate >= 0
            ? candidate
            : null;
    } catch {
        return null;
    }
}

function findDiscordOrbPrice(value: unknown, depth = 0): number | null {
    if (value == null || depth > 8 || typeof value !== "object") return null;

    if (Array.isArray(value)) {
        for (const item of value) {
            const found = findDiscordOrbPrice(item, depth + 1);
            if (found !== null) return found;
        }
        return null;
    }

    const record = value as Record<string, unknown>;
    if (record.currency === "discord_orb" && typeof record.amount === "number" && Number.isFinite(record.amount) && record.amount > 0) {
        return Math.round(record.amount);
    }

    // Prefer checking `prices` first before scanning sibling properties
    if ("prices" in record) {
        const fromPrices = findDiscordOrbPrice(record.prices, depth + 1);
        if (fromPrices !== null) return fromPrices;
    }

    for (const [key, nested] of Object.entries(record)) {
        if (key === "prices") continue;
        const found = findDiscordOrbPrice(nested, depth + 1);
        if (found !== null) return found;
    }

    return null;
}

interface RedeemResult {
    ok: boolean;
    status?: number;
    retryAfterSec?: number;
    captcha?: boolean;
    error?: string;
}

class OrbsShopManager {
    private state: OrbsShopState = {
        balance: null,
        unitPrice: DEFAULT_NITRO_ORBS_PRICE,
        productName: "1-Day Nitro Credit",
        loading: false,
        buying: false,
        boughtCount: 0,
        targetCount: 0,
        lastError: null,
    };

    private listeners = new Set<OrbsStateListener>();
    private productLoaded = false;
    private refreshPromise: Promise<void> | null = null;
    private aborted = false;
    private sleepCleanup: (() => void) | null = null;

    public subscribe(listener: OrbsStateListener): () => void {
        this.listeners.add(listener);
        listener(this.state);
        return () => {
            this.listeners.delete(listener);
        };
    }

    public getState(): OrbsShopState {
        return this.state;
    }

    private setState(partial: Partial<OrbsShopState>) {
        this.state = { ...this.state, ...partial };
        for (const listener of this.listeners) {
            try {
                listener(this.state);
            } catch (err) {
                logger.error("OrbsShop state listener error", err);
            }
        }
    }

    public handleBalanceUpdate(balance: number) {
        if (!Number.isFinite(balance) || balance < 0) return;
        this.setState({ balance: Math.floor(balance) });
    }

    public getMaxAffordable(): number {
        const { balance, unitPrice } = this.state;
        if (balance == null || !Number.isFinite(balance) || unitPrice <= 0) return 0;
        return Math.max(0, Math.floor(balance / unitPrice));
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
                this.sleepCleanup = null;
                resolve(ok);
            };
            this.sleepCleanup = () => finish(false);
            timer = setTimeout(() => finish(true), ms);
        });
    }

    private async fetchAuthoritativeBalance(): Promise<number | null> {
        try {
            const res = await RestAPI.get({ url: "/users/@me/virtual-currency/balance" });
            const rawBalance: unknown = res?.body?.balance;
            if (typeof rawBalance === "number" && Number.isFinite(rawBalance) && rawBalance >= 0) {
                const normalized = Math.floor(rawBalance);
                this.setState({ balance: normalized });
                return normalized;
            }
        } catch (err) {
            logger.warn("Failed to fetch /users/@me/virtual-currency/balance", err);
        }
        return this.state.balance;
    }

    public async refresh(force = false): Promise<void> {
        if (this.refreshPromise) {
            return await this.refreshPromise;
        }

        const run = async () => {
            const storeBalance = readVirtualCurrencyStoreBalance();
            if (storeBalance !== null && (this.state.balance === null || !this.state.buying)) {
                this.setState({ balance: storeBalance });
            }

            this.setState({ loading: true });
            try {
                await this.fetchAuthoritativeBalance();

                if (!this.productLoaded || force) {
                    try {
                        const prodRes = await RestAPI.get({ url: `/collectibles-products/${NITRO_ORBS_SKU_ID}` });
                        const prodBody = prodRes?.body as { name?: unknown } | undefined;
                        const detectedPrice = findDiscordOrbPrice(prodBody) ?? DEFAULT_NITRO_ORBS_PRICE;
                        const detectedName =
                            typeof prodBody?.name === "string" && prodBody.name.trim().length > 0
                                ? prodBody.name.trim()
                                : "1-Day Nitro Credit";
                        this.productLoaded = true;
                        this.setState({
                            unitPrice: detectedPrice,
                            productName: detectedName,
                        });
                    } catch (err) {
                        logger.warn(`Failed to fetch product metadata for SKU ${NITRO_ORBS_SKU_ID}`, err);
                    }
                }
            } finally {
                this.setState({ loading: false });
                this.refreshPromise = null;
            }
        };

        this.refreshPromise = run();
        return await this.refreshPromise;
    }

    private async redeemSingleUnit(skuId: string): Promise<RedeemResult> {
        try {
            const res = await RestAPI.post({
                url: `/virtual-currency/skus/${skuId}/redeem`,
                body: { checkout_session_id: createCheckoutUuid() },
            });
            const body = res?.body as { captcha_key?: unknown; captcha_service?: unknown } | undefined;
            if (body?.captcha_key || body?.captcha_service) {
                return { ok: false, status: res?.status, captcha: true };
            }
            return { ok: true, status: res?.status };
        } catch (err) {
            const e = err as {
                status?: number;
                body?: {
                    message?: string;
                    retry_after?: number;
                    captcha_key?: unknown;
                    captcha_service?: unknown;
                };
                message?: string;
            } | undefined;

            const status = e?.status;
            const body = e?.body;
            if (body?.captcha_key || body?.captcha_service) {
                return { ok: false, status, captcha: true };
            }

            const retryAfterSec = typeof body?.retry_after === "number" && Number.isFinite(body.retry_after)
                ? body.retry_after
                : undefined;
            const errorMsg =
                typeof body?.message === "string" && body.message.trim().length > 0
                    ? body.message.trim()
                    : e?.message || (status ? `HTTP ${status}` : "Unknown error");

            return { ok: false, status, retryAfterSec, error: errorMsg };
        }
    }

    public async buyNitroBulk(requestedCount: number): Promise<void> {
        if (this.state.buying) return;

        this.aborted = false;
        this.setState({ lastError: null });

        if (this.state.balance === null) {
            await this.refresh(false);
            if (this.aborted) return;
        }

        const maxAffordable = this.getMaxAffordable();
        const targetCount = Math.min(Math.max(1, Math.floor(requestedCount)), maxAffordable);
        if (maxAffordable < 1 || targetCount < 1) {
            const msg = "Not enough Orbs to buy a Nitro Credit.";
            this.setState({ lastError: msg });
            showToast({
                text: `AutoQuest: ${msg.toLowerCase()}`,
                variant: "default",
            });
            return;
        }

        this.setState({
            buying: true,
            boughtCount: 0,
            targetCount,
            lastError: null,
        });

        let bought = 0;

        try {
            for (let i = 0; i < targetCount; i++) {
                if (this.aborted) break;

                let result = await this.redeemSingleUnit(NITRO_ORBS_SKU_ID);

                if (!result.ok && result.status === 429 && !this.aborted) {
                    const waitSec = Math.min(15, Math.max(1, Math.ceil(result.retryAfterSec ?? 3)));
                    logger.warn(`Rate limited redeeming Nitro Credit (unit ${i + 1}/${targetCount}), waiting ${waitSec}s...`);
                    const okSleep = await this.abortableSleep(waitSec * 1000);
                    if (!okSleep || this.aborted) break;
                    result = await this.redeemSingleUnit(NITRO_ORBS_SKU_ID);
                }

                if (result.captcha) {
                    const captchaMsg = "Discord requested a captcha — stopped bulk purchase.";
                    this.setState({ lastError: captchaMsg });
                    showToast({
                        text: `AutoQuest: ${captchaMsg}`,
                        variant: "critical",
                    });
                    break;
                }

                if (!result.ok) {
                    const errMsg = result.error ?? "Failed to redeem Nitro Credit.";
                    this.setState({ lastError: errMsg });
                    showToast({
                        text: `AutoQuest: bought ${bought}/${targetCount} Nitro Credit(s) — stopped: ${errMsg}`,
                        variant: "critical",
                    });
                    break;
                }

                bought++;
                const nextBalance = this.state.balance !== null
                    ? Math.max(0, this.state.balance - this.state.unitPrice)
                    : null;
                this.setState({
                    boughtCount: bought,
                    balance: nextBalance,
                });

                if (i < targetCount - 1 && !this.aborted) {
                    const delayMs = 1000 + Math.floor(Math.random() * 500);
                    const okSleep = await this.abortableSleep(delayMs);
                    if (!okSleep) break;
                }
            }
        } finally {
            await this.fetchAuthoritativeBalance();
            const wasAborted = this.aborted;
            const hadError = this.state.lastError !== null;
            this.setState({
                buying: false,
            });

            if (bought > 0 && !hadError) {
                const days = bought * DEFAULT_NITRO_DAYS_PER_UNIT;
                const spent = bought * this.state.unitPrice;
                const dayLabel = `day${days > 1 ? "s" : ""}`;
                showToast({
                    text: wasAborted
                        ? `AutoQuest: stopped after buying ${bought} Nitro Credit${bought > 1 ? "s" : ""} (+${days} ${dayLabel}).`
                        : `AutoQuest: bought ${bought} Nitro Credit${bought > 1 ? "s" : ""} (+${days} ${dayLabel}) for ${spent.toLocaleString()} Orbs!`,
                    variant: "success",
                });
            } else if (wasAborted && bought === 0) {
                showToast({
                    text: "AutoQuest: bulk purchase stopped.",
                    variant: "default",
                });
            }
        }
    }

    public cancelBulkBuy() {
        this.aborted = true;
        this.sleepCleanup?.();
    }

    public stop() {
        this.aborted = true;
        this.sleepCleanup?.();
        this.setState({
            loading: false,
            buying: false,
        });
    }
}

export const orbsShopManager = new OrbsShopManager();
