/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { React, useEffect, useRef, useState } from "@webpack/common";

import {
    DEFAULT_NITRO_DAYS_PER_UNIT,
    MAX_BUY_DELAY_MS,
    type OrbsShopState,
    orbsShopManager,
} from "./orbsShop";

function formatNumber(n: number): string {
    return n.toLocaleString("en-US");
}

function formatSpeedLabel(delayMs: number): string {
    if (delayMs <= 0) return "Max (0ms)";
    if (delayMs < 1000) return `${delayMs}ms`;
    return `${(delayMs / 1000).toFixed(1)}s`;
}

export function OrbsNitroBulkBuyer({ mode }: { mode: "header" | "modal" }) {
    const [shopState, setShopState] = useState<OrbsShopState>(() => orbsShopManager.getState());
    const [popoverOpen, setPopoverOpen] = useState(false);
    const [popoverPos, setPopoverPos] = useState<{ top: number; left: number; width: number } | null>(null);
    const wrapperRef = useRef<HTMLDivElement | null>(null);
    const triggerRef = useRef<HTMLButtonElement | null>(null);

    const maxAffordable =
        shopState.balance != null && shopState.unitPrice > 0
            ? Math.max(0, Math.floor(shopState.balance / shopState.unitPrice))
            : 0;

    const [quantity, setQuantity] = useState<number>(() => Math.max(1, maxAffordable));
    const prevMaxRef = useRef<number>(maxAffordable);

    useEffect(() => {
        const unsub = orbsShopManager.subscribe(setShopState);
        void orbsShopManager.refresh(false);
        return unsub;
    }, []);

    useEffect(() => {
        const prevMax = prevMaxRef.current;
        prevMaxRef.current = maxAffordable;

        setQuantity(prev => {
            if (maxAffordable <= 0) return 1;
            if (prev === prevMax || prev > maxAffordable || prev < 1) {
                return maxAffordable;
            }
            return prev;
        });
    }, [maxAffordable]);

    useEffect(() => {
        if (mode !== "header" || !popoverOpen) {
            setPopoverPos(null);
            return;
        }

        const updatePopoverPos = () => {
            const btn = triggerRef.current;
            if (!btn) return;
            const rect = btn.getBoundingClientRect();
            const panelWidth = Math.min(320, Math.max(240, window.innerWidth - 24));
            const left = Math.max(12, Math.min(window.innerWidth - panelWidth - 12, rect.right - panelWidth));
            const top = Math.max(12, Math.min(window.innerHeight - 260, rect.bottom + 8));
            setPopoverPos({ top: Math.round(top), left: Math.round(left), width: Math.round(panelWidth) });
        };

        updatePopoverPos();

        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape" && !orbsShopManager.getState().buying) {
                setPopoverOpen(false);
            }
        };

        const onPointerDown = (event: MouseEvent) => {
            if (orbsShopManager.getState().buying) return;
            const target = event.target as Node | null;
            if (wrapperRef.current && target && !wrapperRef.current.contains(target)) {
                setPopoverOpen(false);
            }
        };

        window.addEventListener("resize", updatePopoverPos);
        window.addEventListener("scroll", updatePopoverPos, true);
        window.addEventListener("keydown", onKeyDown);
        document.addEventListener("mousedown", onPointerDown);
        return () => {
            window.removeEventListener("resize", updatePopoverPos);
            window.removeEventListener("scroll", updatePopoverPos, true);
            window.removeEventListener("keydown", onKeyDown);
            document.removeEventListener("mousedown", onPointerDown);
        };
    }, [mode, popoverOpen]);

    const effectiveQuantity = maxAffordable > 0 ? Math.min(Math.max(1, quantity), maxAffordable) : 0;
    const totalCost = effectiveQuantity * shopState.unitPrice;
    const totalDays = effectiveQuantity * DEFAULT_NITRO_DAYS_PER_UNIT;
    const remainingOrbs = Math.max(0, (shopState.balance ?? 0) - totalCost);

    const panelContent = (
        <div className={mode === "header" ? "vc-autoquest-orbs-panel is-popover" : "vc-autoquest-orbs-panel"}>
            <div className="vc-autoquest-orbs-panel-head">
                <div className="vc-autoquest-orbs-title-group">
                    <span className="vc-autoquest-orbs-title">Buy Nitro with Orbs</span>
                    <span className="vc-autoquest-orbs-sub">
                        {formatNumber(shopState.unitPrice)} Orbs / {DEFAULT_NITRO_DAYS_PER_UNIT}-Day Credit &bull; Max: {maxAffordable}
                    </span>
                </div>
                <div className="vc-autoquest-orbs-head-right">
                    <span className="vc-autoquest-orbs-balance-pill">
                        {shopState.balance !== null ? `${formatNumber(shopState.balance)} Orbs` : "..."}
                    </span>
                    <button
                        type="button"
                        className="vc-autoquest-orbs-refresh-btn"
                        title="Refresh Orbs balance"
                        disabled={shopState.loading || shopState.buying}
                        onClick={() => void orbsShopManager.refresh(true)}
                    >
                        {shopState.loading ? "..." : "\u21bb"}
                    </button>
                </div>
            </div>

            {maxAffordable >= 1 ? (
                <>
                    <div className="vc-autoquest-orbs-slider-row">
                        <span className="vc-autoquest-orbs-slider-label">Qty</span>
                        <input
                            type="range"
                            className="vc-autoquest-orbs-slider"
                            aria-label="Nitro Credits quantity"
                            min={1}
                            max={maxAffordable}
                            step={1}
                            value={effectiveQuantity}
                            disabled={shopState.buying || maxAffordable === 1}
                            onChange={e => setQuantity(Number(e.target.value))}
                        />
                        <span className="vc-autoquest-orbs-qty">
                            {effectiveQuantity} / {maxAffordable}
                        </span>
                        <button
                            type="button"
                            className="vc-autoquest-orbs-max-btn"
                            disabled={shopState.buying || effectiveQuantity === maxAffordable}
                            onClick={() => setQuantity(maxAffordable)}
                        >
                            Max
                        </button>
                    </div>

                    <div className="vc-autoquest-orbs-slider-row">
                        <span className="vc-autoquest-orbs-slider-label">Speed</span>
                        <input
                            type="range"
                            className="vc-autoquest-orbs-slider"
                            aria-label="Purchase speed"
                            min={0}
                            max={MAX_BUY_DELAY_MS}
                            step={100}
                            value={MAX_BUY_DELAY_MS - shopState.buyDelayMs}
                            onChange={e => orbsShopManager.setBuyDelayMs(MAX_BUY_DELAY_MS - Number(e.target.value))}
                        />
                        <span className="vc-autoquest-orbs-speed-val">
                            {formatSpeedLabel(shopState.buyDelayMs)}
                        </span>
                    </div>

                    <div className="vc-autoquest-orbs-summary">
                        <span>
                            Total: <strong>{formatNumber(totalCost)}</strong> Orbs (+{totalDays} day{totalDays > 1 ? "s" : ""} Nitro)
                        </span>
                        <span>Remaining: {formatNumber(remainingOrbs)} Orbs</span>
                    </div>

                    <div className="vc-autoquest-orbs-actions">
                        {shopState.buying ? (
                            <div className="vc-autoquest-running-bar vc-autoquest-orbs-buying-bar">
                                <span className="vc-autoquest-sidebar-dot" />
                                <span className="vc-autoquest-running-label">
                                    Buying {shopState.boughtCount}/{shopState.targetCount}...
                                </span>
                                <button
                                    type="button"
                                    className="vc-autoquest-stop-btn"
                                    onClick={() => orbsShopManager.cancelBulkBuy()}
                                >
                                    Stop
                                </button>
                            </div>
                        ) : (
                            <button
                                type="button"
                                className="vc-autoquest-orbs-buy-btn"
                                onClick={() => void orbsShopManager.buyNitroBulk(effectiveQuantity)}
                            >
                                {effectiveQuantity === maxAffordable
                                    ? `Buy All (${maxAffordable})`
                                    : `Buy ${effectiveQuantity}`}
                            </button>
                        )}
                    </div>
                </>
            ) : (
                <div className="vc-autoquest-orbs-empty">
                    Need {formatNumber(shopState.unitPrice)} Orbs to buy 1 Nitro Credit (
                    {formatNumber(shopState.balance ?? 0)} available).
                </div>
            )}

            {shopState.lastError && (
                <div className="vc-autoquest-orbs-error">{shopState.lastError}</div>
            )}
        </div>
    );

    if (mode === "modal") {
        return panelContent;
    }

    return (
        <div ref={wrapperRef} className="vc-autoquest-orbs-header-wrap">
            <button
                ref={triggerRef}
                type="button"
                className={
                    shopState.buying
                        ? "vc-autoquest-force-btn vc-autoquest-orbs-trigger is-buying"
                        : "vc-autoquest-force-btn vc-autoquest-orbs-trigger"
                }
                aria-expanded={popoverOpen}
                onClick={() => {
                    if (!popoverOpen) {
                        void orbsShopManager.refresh(false);
                    }
                    setPopoverOpen(prev => !prev);
                }}
            >
                {shopState.buying ? (
                    <>
                        <span className="vc-autoquest-sidebar-dot" />
                        <span>Buying {shopState.boughtCount}/{shopState.targetCount}...</span>
                    </>
                ) : (
                    <>
                        <span>Buy Nitro (Orbs)</span>
                        {maxAffordable > 0 && (
                            <span className="vc-autoquest-orbs-count-pill">x{maxAffordable}</span>
                        )}
                    </>
                )}
            </button>
            {popoverOpen && (
                <div
                    className="vc-autoquest-orbs-popover"
                    style={
                        popoverPos
                            ? { top: popoverPos.top, left: popoverPos.left, width: popoverPos.width }
                            : undefined
                    }
                >
                    {panelContent}
                </div>
            )}
        </div>
    );
}
