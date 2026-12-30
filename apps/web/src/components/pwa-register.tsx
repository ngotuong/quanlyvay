"use client";

import { useEffect, useRef } from "react";
import { badgeAction } from "@/lib/notifications/badge-state.mjs";
import { applyBadge, beginBadgeSession, isCurrent, reconcileDevice } from "@/lib/notifications/device";

type Props = { unreadCount: number | null; authenticated: boolean; revision: string | null; scope: string | null };

export function PwaRegister({ unreadCount, authenticated, revision, scope }: Props) {
  const lastRefresh = useRef(0);
  useEffect(() => {
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!authenticated) return;
    beginBadgeSession(scope);
    if ("Notification" in window && Notification.permission === "granted") void reconcileDevice();
    const refresh = async () => {
      if (document.visibilityState !== "visible" || !navigator.onLine ||
          (scope && !isCurrent(scope)) || Date.now() - lastRefresh.current < 30_000) return;
      lastRefresh.current = Date.now();
      try {
        const response = await fetch("/api/notifications/badge", {
          cache: "no-store", credentials: "same-origin", redirect: "error", signal: AbortSignal.timeout(5000),
        });
        if (!response.ok) return;
        const state = await response.json();
        if (scope && state.scope !== scope) return;
        await applyBadge(state, "refresh");
      } catch { /* Never replace an unknown count with zero. */ }
    };
    // Normal initial pageshow already has the server snapshot from this render.
    const restored = (event: PageTransitionEvent) => { if (event.persisted || !scope) void refresh(); };
    const online = () => { void refresh(); void reconcileDevice(); };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("pageshow", restored);
    window.addEventListener("online", online);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("pageshow", restored);
      window.removeEventListener("online", online);
    };
  }, [authenticated, scope]);

  useEffect(() => {
    const action = badgeAction(unreadCount, authenticated);
    if (action === "skip" || unreadCount === null) return;
    if (scope && revision) {
      void applyBadge({ scope, revision, count: unreadCount }, "layout").catch(() => undefined);
    } else if (action === "set" && "setAppBadge" in navigator) {
      navigator.setAppBadge(unreadCount).catch(() => undefined);
    } else if (action === "clear" && "clearAppBadge" in navigator) {
      navigator.clearAppBadge().catch(() => undefined);
    }
  }, [unreadCount, authenticated, scope, revision]);
  return null;
}
