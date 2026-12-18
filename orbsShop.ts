/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Logger } from "@utils/Logger";
import { FluxDispatcher, RestAPI, showToast } from "@webpack/common";

const logger = new Logger("AutoQuest:OrbsShop", "#f23f42");

export const ORBS_SHOP_PATH = "/shop";
export const NITRO_ORBS_SKU_ID = "1298745361602449479";
export const DEFAULT_NITRO_ORBS_PRICE = 500;
export const DEFAULT_NITRO_DAYS_PER_UNIT = 1;
export const DEFAULT_BUY_DELAY_MS = 500;
export const MAX_BUY_DELAY_MS = 2000;
const BUY_DELAY_STORAGE_KEY = "vc-autoquest-orbs-delay-ms";

const ORDER_PURCHASE_TYPE_ONE_TIME = 1;
const PAYMENT_GATEWAY_VIRTUAL_CURRENCY = 8;
const ORDER_STATUS_SIGNED = 2;
const CONSTRAINT_INSUFFICIENT_ORB_BALANCE = 1000;

export interface OrbsShopState {
    balance: number | null;
    unitPrice: number;
    productName: string;
    buyDelayMs: number;
    loading: boolean;
    buying: boolean;
    boughtCount: number;
    targetCount: number;
    lastError: string | null;
}

type OrbsStateListener = (state: OrbsShopState) => void;

function readInitialBuyDelayMs(): number {
    try {
        const raw = window.localStorage?.getItem(BUY_DELAY_STORAGE_KEY);
        if (raw == null) return DEFAULT_BUY_DELAY_MS;
        const parsed = Number(raw);
        if (!Number.isFinite(parsed)) return DEFAULT_BUY_DELAY_MS;
        return Math.max(0, Math.min(MAX_BUY_DELAY_MS, Math.round(parsed / 100) * 100));
    } catch {
        return DEFAULT_BUY_DELAY_MS;
    }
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
    orderId?: string;
    status?: number;
    retryAfterSec?: number;
    captcha?: boolean;
    error?: string;
}

interface OrderConstraint {
    reason_code?: number;
    message?: string;
}

interface OrderPayload {
    id?: string;
    revision?: number;
    status?: number;
    error?: { code?: number; message?: string };
    unsatisfied_constraints?: OrderConstraint[];
    captcha_key?: unknown;
    captcha_service?: unknown;
}

function extractOrderError(errOrOrder: unknown): {
    status?: number;
    retryAfterSec?: number;
    captcha?: boolean;
    message: string;
} {
    const obj = errOrOrder as {
        status?: number;
        body?: OrderPayload & { message?: string; retry_after?: number };
        message?: string;
    } & OrderPayload | undefined;

    const status = obj?.status;
    const payload = obj?.body ?? obj;

    if (payload?.captcha_key || payload?.captcha_service) {
        return { status, captcha: true, message: "Captcha required." };
    }

    const retryAfterSec =
        typeof (payload as { retry_after?: unknown } | undefined)?.retry_after === "number"
            ? (payload as { retry_after: number }).retry_after
            : undefined;

    const constraints = payload?.unsatisfied_constraints;
    if (Array.isArray(constraints) && constraints.length > 0) {
        if (constraints.some(c => c?.reason_code === CONSTRAINT_INSUFFICIENT_ORB_BALANCE)) {
            return { status, retryAfterSec, message: "Insufficient Orb balance." };
        }
        const constraintMsg = constraints.find(c => typeof c?.message === "string" && c.message.trim().length > 0)?.message?.trim();
        if (constraintMsg) {
            return { status, retryAfterSec, message: constraintMsg };
        }
    }

    if (typeof payload?.error?.message === "string" && payload.error.message.trim().length > 0) {
        return { status, retryAfterSec, message: payload.error.message.trim() };
    }

    if (typeof (payload as { message?: unknown } | undefined)?.message === "string") {
        const msg = (payload as { message: string }).message.trim();
        if (msg.length > 0) {
            return { status, retryAfterSec, message: msg };
        }
    }

    if (typeof obj?.message === "string" && obj.message.trim().length > 0) {
        return { status, retryAfterSec, message: obj.message.trim() };
    }

    return {
        status,
        retryAfterSec,
        message: status ? `HTTP ${status}` : "Unknown order error",
    };
}

class OrbsShopManager {
    private state: OrbsShopState = {
        balance: null,
        unitPrice: DEFAULT_NITRO_ORBS_PRICE,
        productName: "1-Day Nitro Credit",
        buyDelayMs: readInitialBuyDelayMs(),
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

    public setBuyDelayMs(delayMs: number) {
        if (!Number.isFinite(delayMs)) return;
        const normalized = Math.max(0, Math.min(MAX_BUY_DELAY_MS, Math.round(delayMs / 100) * 100));
        try {
            window.localStorage?.setItem(BUY_DELAY_STORAGE_KEY, String(normalized));
        } catch {
            // Ignore localStorage quota/privacy errors
        }
        this.setState({ buyDelayMs: normalized });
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

    private async discardOrderQuietly(orderId: string): Promise<void> {
        try {
            await RestAPI.post({
                url: `/billing/orders/${orderId}/discard`,
                body: {},
            });
        } catch {
            // Best-effort cleanup for un-signed draft orders
        }
    }

    private async redeemSingleUnit(skuId: string): Promise<RedeemResult> {
        let draftOrder: OrderPayload | undefined;
        try {
            const createRes = await RestAPI.post({
                url: "/billing/orders",
                body: {
                    order_line_items: [
                        {
                            sku_id: skuId,
                            quantity: 1,
                            purchase_type: ORDER_PURCHASE_TYPE_ONE_TIME,
                        },
                    ],
                    billing_facet: {
                        payment_gateway: PAYMENT_GATEWAY_VIRTUAL_CURRENCY,
                    },
                },
            });

            draftOrder = createRes?.body as OrderPayload | undefined;
            if (draftOrder?.captcha_key || draftOrder?.captcha_service) {
                return { ok: false, status: createRes?.status, captcha: true };
            }
            if (!draftOrder?.id) {
                return { ok: false, status: createRes?.status, error: "Invalid order response." };
            }

            const signBody = draftOrder.revision != null ? { expected_revision: draftOrder.revision } : {};
            const signRes = await RestAPI.post({
                url: `/billing/orders/${draftOrder.id}/sign`,
                body: signBody,
            });

            const signedOrder = signRes?.body as OrderPayload | undefined;
            if (signedOrder?.captcha_key || signedOrder?.captcha_service) {
                return { ok: false, status: signRes?.status, captcha: true };
            }

            if (signedOrder?.status !== ORDER_STATUS_SIGNED) {
                const parsed = extractOrderError(signedOrder);
                void this.discardOrderQuietly(draftOrder.id);
                return {
                    ok: false,
                    status: signRes?.status,
                    retryAfterSec: parsed.retryAfterSec,
                    error: parsed.message,
                };
            }

            return { ok: true, status: signRes?.status, orderId: draftOrder.id };
        } catch (err) {
            const parsed = extractOrderError(err);
            if (draftOrder?.id && !parsed.captcha) {
                void this.discardOrderQuietly(draftOrder.id);
            }
            return {
                ok: false,
                status: parsed.status,
                retryAfterSec: parsed.retryAfterSec,
                captcha: parsed.captcha,
                error: parsed.message,
            };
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
        let lastOrderId: string | undefined;
        let adaptiveDelayMs = 0;

        try {
            for (let i = 0; i < targetCount; i++) {
                if (this.aborted) break;

                let result = await this.redeemSingleUnit(NITRO_ORBS_SKU_ID);

                for (let attempt = 0; attempt < 3 && !result.ok && result.status === 429 && !this.aborted; attempt++) {
                    const waitMs = Math.min(15_000, Math.max(500, Math.ceil((result.retryAfterSec ?? 1.5) * 1000)));
                    adaptiveDelayMs = Math.min(1000, adaptiveDelayMs + 250);
                    logger.warn(`Rate limited redeeming Nitro Credit (unit ${i + 1}/${targetCount}, attempt ${attempt + 1}/3), waiting ${waitMs}ms...`);
                    const okSleep = await this.abortableSleep(waitMs);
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
                if (result.orderId) {
                    lastOrderId = result.orderId;
                }
                const nextBalance = this.state.balance !== null
                    ? Math.max(0, this.state.balance - this.state.unitPrice)
                    : null;
                this.setState({
                    boughtCount: bought,
                    balance: nextBalance,
                });

                const effectiveDelayMs = Math.max(this.state.buyDelayMs, adaptiveDelayMs);
                if (i < targetCount - 1 && effectiveDelayMs > 0 && !this.aborted) {
                    const okSleep = await this.abortableSleep(effectiveDelayMs);
                    if (!okSleep) break;
                }
            }
        } finally {
            if (bought > 0) {
                if (lastOrderId) {
                    void RestAPI.get({ url: `/billing/orders/${lastOrderId}/entitlements` })
                        .then(entRes => {
                            FluxDispatcher.dispatch({
                                type: "VIRTUAL_CURRENCY_REDEEM_SUCCESS",
                                skuId: NITRO_ORBS_SKU_ID,
                                entitlements: Array.isArray(entRes?.body) ? entRes.body : [],
                            });
                        })
                        .catch(() => {
                            FluxDispatcher.dispatch({
                                type: "VIRTUAL_CURRENCY_REDEEM_SUCCESS",
                                skuId: NITRO_ORBS_SKU_ID,
                                entitlements: [],
                            });
                        });
                } else {
                    FluxDispatcher.dispatch({
                        type: "VIRTUAL_CURRENCY_REDEEM_SUCCESS",
                        skuId: NITRO_ORBS_SKU_ID,
                        entitlements: [],
                    });
                }
            }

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
