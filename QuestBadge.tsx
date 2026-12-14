/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import ErrorBoundary from "@components/ErrorBoundary";
import {
    createRoot,
    NavigationRouter,
    React,
    Tooltip,
    useEffect,
    useRef,
    useState,
    useStateFromStores,
} from "@webpack/common";
import type { ComponentType } from "react";
import type { Root } from "react-dom/client";

import { OrbsNitroBulkBuyer } from "./OrbsShopWidget";
import { NITRO_ORBS_SKU_ID, ORBS_SHOP_PATH } from "./orbsShop";
import {
    getAvailableRunnableQuests,
    getClaimableQuests,
    getQuestStore,
    QUEST_PAGE,
    questRunner,
} from "./questRunner";
import type { QuestProgressState } from "./types";

export type BadgeVisibility = "unclaimed" | "active" | "always";

const SERVER_MOUNT_ID = "vc-autoquest-server-mount";
const QUEST_HOME_MOUNT_ID = "vc-autoquest-home-mount";
const ORBS_SHOP_HEADER_MOUNT_ID = "vc-autoquest-orbs-header-mount";
const ORBS_SHOP_MODAL_MOUNT_ID = "vc-autoquest-orbs-modal-mount";
const SIDEBAR_INDICATORS_CLASS = "vc-autoquest-sidebar-indicators";
const SIDEBAR_DOT_CLASS = "vc-autoquest-sidebar-dot";
const SIDEBAR_BADGE_CLASS = "vc-autoquest-sidebar-badge";

let sidebarObserver: MutationObserver | null = null;
let routeListenerAttached = false;
let unsubscribeRunner: (() => void) | null = null;
let pendingRaf: number | null = null;
let serverMountEl: HTMLDivElement | null = null;
let serverRoot: Root | null = null;
let serverComponent: ComponentType | null = null;
let questHomeMountEl: HTMLDivElement | null = null;
let questHomeRoot: Root | null = null;
let questHomeComponent: ComponentType | null = null;
let orbsHeaderMountEl: HTMLDivElement | null = null;
let orbsHeaderRoot: Root | null = null;
let orbsModalMountEl: HTMLDivElement | null = null;
let orbsModalRoot: Root | null = null;

function formatProgressPercent(state: QuestProgressState): number {
    return state.secondsNeeded > 0
        ? Math.min(100, Math.floor((state.secondsDone / state.secondsNeeded) * 100))
        : 0;
}

function QuestIcon() {
    return (
        <svg viewBox="0 0 24 24" width={20} height={20} fill="none" aria-hidden="true">
            <path
                fill="currentColor"
                d="M7.5 21.7a8.95 8.95 0 0 1 9 0 1 1 0 0 0 1-1.73c-.6-.35-1.24-.64-1.9-.87.54-.3 1.05-.65 1.52-1.07a3.98 3.98 0 0 0 5.49-1.8.77.77 0 0 0-.24-.95 3.98 3.98 0 0 0-2.02-.76A4 4 0 0 0 23 10.47a.76.76 0 0 0-.71-.71 4.06 4.06 0 0 0-1.6.22 3.99 3.99 0 0 0 .54-5.35.77.77 0 0 0-.95-.24c-.75.36-1.37.95-1.77 1.67V6a4 4 0 0 0-4.9-3.9.77.77 0 0 0-.6.72 4 4 0 0 0 3.7 4.17c.89 1.3 1.3 2.95 1.3 4.51 0 3.66-2.75 6.5-6 6.5s-6-2.84-6-6.5c0-1.56.41-3.21 1.3-4.51A4 4 0 0 0 11 2.82a.77.77 0 0 0-.6-.72 4.01 4.01 0 0 0-4.9 3.96A4.02 4.02 0 0 0 3.73 4.4a.77.77 0 0 0-.95.24 3.98 3.98 0 0 0 .55 5.35 4 4 0 0 0-1.6-.22.76.76 0 0 0-.72.71l-.01.28a4 4 0 0 0 2.65 3.77c-.75.06-1.45.33-2.02.76-.3.22-.4.62-.24.95a4 4 0 0 0 5.49 1.8c.47.42.98.78 1.53 1.07-.67.23-1.3.52-1.91.87a1 1 0 1 0 1 1.73Z"
            />
        </svg>
    );
}

export function syncSidebarQuestBadge() {
    const count = getClaimableQuests().length;
    const activeState = questRunner.getState();
    const links = document.querySelectorAll<HTMLAnchorElement>(`a[href="${QUEST_PAGE}"]`);

    if (count === 0 && !activeState) {
        document.querySelectorAll(`.${SIDEBAR_INDICATORS_CLASS}`).forEach(el => el.remove());
        return;
    }

    links.forEach(link => {
        let container = link.querySelector<HTMLSpanElement>(`.${SIDEBAR_INDICATORS_CLASS}`);
        if (!container) {
            container = document.createElement("span");
            container.className = SIDEBAR_INDICATORS_CLASS;
            link.appendChild(container);
        }

        let dot = container.querySelector<HTMLSpanElement>(`.${SIDEBAR_DOT_CLASS}`);
        if (activeState) {
            if (!dot) {
                dot = document.createElement("span");
                dot.className = SIDEBAR_DOT_CLASS;
                container.prepend(dot);
            }
            const pct = formatProgressPercent(activeState);
            const dotTitle = `AutoQuest running: ${activeState.questName} (${pct}%)`;
            if (dot.title !== dotTitle) {
                dot.title = dotTitle;
            }
        } else {
            dot?.remove();
        }

        let badge = container.querySelector<HTMLSpanElement>(`.${SIDEBAR_BADGE_CLASS}`);
        if (count > 0) {
            if (!badge) {
                badge = document.createElement("span");
                badge.className = SIDEBAR_BADGE_CLASS;
                container.appendChild(badge);
            }
            const text = count > 99 ? "99+" : String(count);
            if (badge.textContent !== text) {
                badge.textContent = text;
            }
        } else {
            badge?.remove();
        }
    });
}

function findServerListAnchor(): Element | null {
    const homeEl = document.querySelector('[data-list-item-id="guildsnav___home"]');
    if (!homeEl) return null;
    let anchor: Element | null =
        homeEl.closest('[class*="tutorialContainer"]')
        ?? homeEl.closest('[class*="listItem"]')
        ?? homeEl.parentElement;

    while (
        anchor?.nextElementSibling
        && (anchor.nextElementSibling.matches(".vc-ranb-button")
            || Boolean(anchor.nextElementSibling.querySelector(".vc-ranb-button")))
    ) {
        anchor = anchor.nextElementSibling;
    }

    return anchor;
}

function syncServerMountAlignment(target: HTMLElement) {
    const homeEl = document.querySelector<HTMLElement>('[data-list-item-id="guildsnav___home"]');
    if (!homeEl) return;

    const homeRect = homeEl.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    if (homeRect.width >= 32 && homeRect.width <= 56) {
        target.style.setProperty("--vc-aq-size", `${Math.round(homeRect.width)}px`);
    }
    if (homeRect.width > 0 && targetRect.width > 0) {
        const homeCenter = homeRect.left + homeRect.width / 2;
        const targetCenter = targetRect.left + targetRect.width / 2;
        const dx = Math.round(homeCenter - targetCenter);
        if (Math.abs(dx) <= 24) {
            target.style.setProperty("--vc-aq-offset-x", `${dx}px`);
        }
    }
}

function unmountServerListMount() {
    serverRoot?.unmount();
    serverRoot = null;
    serverMountEl?.remove();
    serverMountEl = null;
    document.getElementById(SERVER_MOUNT_ID)?.remove();
}

function ensureServerListMount() {
    if (!serverComponent) {
        if (serverMountEl || serverRoot) {
            unmountServerListMount();
        }
        return;
    }
    if (serverMountEl && serverMountEl.isConnected) {
        syncServerMountAlignment(serverMountEl);
        return;
    }

    const anchor = findServerListAnchor();
    if (!anchor) return;

    unmountServerListMount();

    const mount = document.createElement("div");
    mount.id = SERVER_MOUNT_ID;
    mount.className = "vc-autoquest-mount";
    anchor.insertAdjacentElement("afterend", mount);

    const Component = serverComponent;
    const root = createRoot(mount);
    root.render(
        <ErrorBoundary noop>
            <Component />
        </ErrorBoundary>
    );

    serverMountEl = mount;
    serverRoot = root;
    syncServerMountAlignment(mount);
    requestAnimationFrame(() => {
        if (mount.isConnected) syncServerMountAlignment(mount);
    });
}

function findTopBarBalanceMountTarget(): { anchor: Element; position: InsertPosition } | null {
    // 1. Exact target: immediately to the left of the Orbs balance pill in the top bar
    const balanceEl = Array.from(
        document.querySelectorAll<HTMLElement>(
            '[class*="balanceWidget"], [class*="BalanceWidget"], [class*="orbsBalance"], [class*="OrbsBalance"], [aria-label*="Orbs" i], [aria-label*="Balance" i]'
        )
    ).find(el => {
        if (el.closest('[id^="vc-autoquest-"]')) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.top < 140;
    });

    if (balanceEl) {
        let target: Element = balanceEl;
        while (
            target.parentElement
            && target.parentElement.childElementCount === 1
            && target.parentElement.tagName !== "HEADER"
            && target.parentElement.tagName !== "MAIN"
        ) {
            target = target.parentElement;
        }
        return { anchor: target, position: "beforebegin" };
    }

    // 2. Fallback: find the horizontal header bar containing visible tabs
    const visibleTab = Array.from(
        document.querySelectorAll<HTMLElement>('[role="tab"], [class*="tabBar"] > *')
    ).find(el => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && rect.top >= 24 && rect.top < 140;
    });

    if (visibleTab) {
        let headerEl: HTMLElement | null = visibleTab.parentElement;
        while (headerEl && headerEl.tagName !== "BODY") {
            const rect = headerEl.getBoundingClientRect();
            const style = window.getComputedStyle(headerEl);
            if (
                (style.display === "flex" || style.display === "inline-flex")
                && rect.width > 400
                && rect.height >= 36
                && rect.height <= 96
                && rect.top < 120
            ) {
                const lastChild = headerEl.lastElementChild;
                if (lastChild && !lastChild.contains(visibleTab) && lastChild !== visibleTab) {
                    return { anchor: lastChild, position: "beforebegin" };
                }
                return { anchor: headerEl, position: "beforeend" };
            }
            headerEl = headerEl.parentElement;
        }
    }

    // 3. Final fallback
    const fallback =
        document.querySelector('main [class*="toolbar"]')
        ?? document.querySelector('main header')
        ?? document.querySelector('[class*="headerBar"]');
    return fallback ? { anchor: fallback, position: "beforeend" } : null;
}

function findQuestHomeMountTarget(): { anchor: Element; position: InsertPosition } | null {
    if (!window.location.pathname.startsWith(QUEST_PAGE)) return null;
    return findTopBarBalanceMountTarget();
}

function isOnOrbsShopPage(): boolean {
    if (!window.location.pathname.startsWith(ORBS_SHOP_PATH)) return false;
    const params = new URLSearchParams(window.location.search);
    if (params.get("tab")?.toLowerCase() === "orbs") return true;
    if (window.location.hash.includes(NITRO_ORBS_SKU_ID)) return true;
    return Array.from(document.querySelectorAll<HTMLElement>('[role="tab"][aria-selected="true"]'))
        .some(el => /orbs/i.test(el.textContent ?? ""));
}

function isNitroOrbsModalOpen(): boolean {
    return window.location.pathname.startsWith(ORBS_SHOP_PATH)
        && window.location.hash.includes(NITRO_ORBS_SKU_ID);
}

function unmountOrbsShopHeader() {
    orbsHeaderRoot?.unmount();
    orbsHeaderRoot = null;
    orbsHeaderMountEl?.remove();
    orbsHeaderMountEl = null;
    document.getElementById(ORBS_SHOP_HEADER_MOUNT_ID)?.remove();
}

function unmountOrbsShopModal() {
    orbsModalRoot?.unmount();
    orbsModalRoot = null;
    orbsModalMountEl?.remove();
    orbsModalMountEl = null;
    document.getElementById(ORBS_SHOP_MODAL_MOUNT_ID)?.remove();
}

function ensureOrbsShopMounts() {
    // 1. Header mount on /shop?tab=orbs (or when the Nitro Orbs modal is open over /shop)
    if (!isOnOrbsShopPage()) {
        if (orbsHeaderMountEl || orbsHeaderRoot) {
            unmountOrbsShopHeader();
        }
    } else if (!orbsHeaderMountEl || !orbsHeaderMountEl.isConnected) {
        const target = findTopBarBalanceMountTarget();
        if (target) {
            unmountOrbsShopHeader();
            const mount = document.createElement("div");
            mount.id = ORBS_SHOP_HEADER_MOUNT_ID;
            mount.className = "vc-autoquest-home-mount vc-autoquest-orbs-header-mount";
            target.anchor.insertAdjacentElement(target.position, mount);

            const root = createRoot(mount);
            root.render(
                <ErrorBoundary noop>
                    <OrbsNitroBulkBuyer mode="header" />
                </ErrorBoundary>
            );
            orbsHeaderMountEl = mount;
            orbsHeaderRoot = root;
        }
    }

    // 2. Modal mount when #itemSkuId=1298745361602449479 is open
    if (!isNitroOrbsModalOpen()) {
        if (orbsModalMountEl || orbsModalRoot) {
            unmountOrbsShopModal();
        }
        return;
    }

    if (orbsModalMountEl && orbsModalMountEl.isConnected) return;

    const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).filter(el => {
        const rect = el.getBoundingClientRect();
        return rect.width >= 300 && rect.height >= 200;
    });
    const activeDialog = dialogs[dialogs.length - 1];
    if (!activeDialog) return;

    unmountOrbsShopModal();

    const mount = document.createElement("div");
    mount.id = ORBS_SHOP_MODAL_MOUNT_ID;
    mount.className = "vc-autoquest-orbs-modal-mount";
    activeDialog.insertAdjacentElement("beforeend", mount);

    const root = createRoot(mount);
    root.render(
        <ErrorBoundary noop>
            <OrbsNitroBulkBuyer mode="modal" />
        </ErrorBoundary>
    );
    orbsModalMountEl = mount;
    orbsModalRoot = root;
}

function unmountQuestHome() {
    questHomeRoot?.unmount();
    questHomeRoot = null;
    questHomeMountEl?.remove();
    questHomeMountEl = null;
    document.getElementById(QUEST_HOME_MOUNT_ID)?.remove();
}

function ensureQuestHomeMount() {
    if (!questHomeComponent || !window.location.pathname.startsWith(QUEST_PAGE)) {
        if (questHomeMountEl || questHomeRoot) {
            unmountQuestHome();
        }
        return;
    }

    if (questHomeMountEl && questHomeMountEl.isConnected) return;

    const target = findQuestHomeMountTarget();
    if (!target) return;

    unmountQuestHome();

    const mount = document.createElement("div");
    mount.id = QUEST_HOME_MOUNT_ID;
    mount.className = "vc-autoquest-home-mount";
    target.anchor.insertAdjacentElement(target.position, mount);

    const HomeComponent = questHomeComponent;
    const root = createRoot(mount);
    root.render(
        <ErrorBoundary noop>
            <HomeComponent />
        </ErrorBoundary>
    );

    questHomeMountEl = mount;
    questHomeRoot = root;
}

function scheduleUiMountsSync() {
    if (pendingRaf !== null) return;
    pendingRaf = requestAnimationFrame(() => {
        pendingRaf = null;
        ensureServerListMount();
        ensureQuestHomeMount();
        ensureOrbsShopMounts();
        syncSidebarQuestBadge();
    });
}

export function startQuestUiObservers(
    ServerButtonComponent: ComponentType | null,
    QuestHomeComponent?: ComponentType
) {
    serverComponent = ServerButtonComponent;
    questHomeComponent = QuestHomeComponent ?? null;
    ensureServerListMount();
    ensureQuestHomeMount();
    ensureOrbsShopMounts();
    syncSidebarQuestBadge();

    if (!routeListenerAttached) {
        routeListenerAttached = true;
        window.addEventListener("hashchange", scheduleUiMountsSync);
        window.addEventListener("popstate", scheduleUiMountsSync);
    }

    if (sidebarObserver) return;
    unsubscribeRunner = questRunner.subscribe(() => {
        syncSidebarQuestBadge();
    });
    sidebarObserver = new MutationObserver(() => {
        scheduleUiMountsSync();
    });
    sidebarObserver.observe(document.body, { childList: true, subtree: true });
}

export function stopQuestUiObservers() {
    if (pendingRaf !== null) {
        cancelAnimationFrame(pendingRaf);
        pendingRaf = null;
    }
    if (routeListenerAttached) {
        routeListenerAttached = false;
        window.removeEventListener("hashchange", scheduleUiMountsSync);
        window.removeEventListener("popstate", scheduleUiMountsSync);
    }
    unsubscribeRunner?.();
    unsubscribeRunner = null;
    sidebarObserver?.disconnect();
    sidebarObserver = null;

    unmountServerListMount();
    serverComponent = null;

    unmountQuestHome();
    questHomeComponent = null;

    unmountOrbsShopHeader();
    unmountOrbsShopModal();

    document.querySelectorAll(`.${SIDEBAR_INDICATORS_CLASS}`).forEach(el => el.remove());
}

export function QuestHomeActionButton({
    completeStreamQuests,
    orbsOnly,
    onForceRun,
}: {
    completeStreamQuests: boolean;
    orbsOnly: boolean;
    onForceRun: () => Promise<void>;
}) {
    const questStore = getQuestStore();
    const availableCount = useStateFromStores(
        questStore ? [questStore] : [],
        () => getAvailableRunnableQuests(completeStreamQuests, orbsOnly).length
    );
    const [activeState, setActiveState] = useState<QuestProgressState | null>(() => questRunner.getState());
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        return questRunner.subscribe(setActiveState);
    }, []);

    if (activeState) {
        const pct = formatProgressPercent(activeState);
        return (
            <div className="vc-autoquest-running-bar">
                <span className="vc-autoquest-sidebar-dot" />
                <span className="vc-autoquest-running-label">
                    AutoQuest: {activeState.questName} ({pct}%)
                </span>
                <button
                    type="button"
                    className="vc-autoquest-stop-btn"
                    onClick={() => questRunner.cancelActiveQuest()}
                >
                    Stop
                </button>
            </div>
        );
    }

    const label = busy
        ? "Checking..."
        : availableCount > 0
            ? `Force Quests (${availableCount})`
            : "Force Quests";

    return (
        <button
            type="button"
            className="vc-autoquest-force-btn"
            disabled={busy}
            onClick={async () => {
                if (busy) return;
                setBusy(true);
                try {
                    await onForceRun();
                } finally {
                    setBusy(false);
                }
            }}
        >
            {label}
        </button>
    );
}

export function ServerListQuestButton({ visibility }: { visibility: BadgeVisibility }) {
    const questStore = getQuestStore();
    const claimableQuests = useStateFromStores(
        questStore ? [questStore] : [],
        () => getClaimableQuests()
    );
    const [activeState, setActiveState] = useState<QuestProgressState | null>(() => questRunner.getState());
    const itemRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
        return questRunner.subscribe(setActiveState);
    }, []);

    useEffect(() => {
        syncSidebarQuestBadge();
    }, [claimableQuests.length, activeState?.questId, activeState?.secondsDone]);

    const claimableCount = claimableQuests.length;
    const isVisible = !(
        (visibility === "unclaimed" && claimableCount === 0)
        || (visibility === "active" && claimableCount === 0 && !activeState)
    );

    useEffect(() => {
        if (!isVisible || !itemRef.current) return;
        const el = itemRef.current;
        syncServerMountAlignment(el);
        const raf = requestAnimationFrame(() => {
            if (el.isConnected) syncServerMountAlignment(el);
        });
        return () => cancelAnimationFrame(raf);
    }, [isVisible, claimableCount, activeState?.questId]);

    if (!isVisible) return null;

    const isSelected = window.location.pathname === QUEST_PAGE;

    const tooltipParts: string[] = [];
    if (activeState) {
        tooltipParts.push(`AutoQuest running: ${activeState.questName} (${formatProgressPercent(activeState)}%)`);
    }
    if (claimableCount > 0) {
        const names = claimableQuests.map(q => q.config.messages.questName).join(", ");
        tooltipParts.push(`${claimableCount} quest${claimableCount > 1 ? "s" : ""} ready to claim: ${names}`);
    }
    const tooltipText = tooltipParts.length > 0 ? tooltipParts.join(" — ") : "Discord Quests";

    const itemClasses = [
        "vc-autoquest-server-item",
        claimableCount > 0 ? "is-unread" : "",
        isSelected ? "is-selected" : "",
    ].filter(Boolean).join(" ");

    return (
        <div ref={itemRef} className={itemClasses}>
            <div className="vc-autoquest-pill-wrap">
                <span className="vc-autoquest-pill" />
            </div>
            <Tooltip text={tooltipText} position="right">
                {tooltipProps => (
                    <div className="vc-autoquest-btn-wrap">
                        <button
                            {...tooltipProps}
                            type="button"
                            className="vc-autoquest-btn"
                            aria-label={tooltipText}
                            onClick={() => {
                                tooltipProps.onClick();
                                NavigationRouter.transitionTo(QUEST_PAGE);
                            }}
                        >
                            <QuestIcon />
                        </button>
                        {claimableCount > 0 && (
                            <span className="vc-autoquest-badge">
                                {claimableCount > 99 ? "99+" : claimableCount}
                            </span>
                        )}
                        {activeState && (
                            <span
                                className={
                                    claimableCount > 0
                                        ? "vc-autoquest-progress-dot has-badge"
                                        : "vc-autoquest-progress-dot"
                                }
                            />
                        )}
                    </div>
                )}
            </Tooltip>
        </div>
    );
}
