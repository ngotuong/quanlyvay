"use client";

import { useEffect } from "react";
import { badgeAction } from "@/lib/notifications/badge-state.mjs";

export function PwaRegister({ unreadCount, authenticated }: { unreadCount: number | null; authenticated: boolean }) {
  useEffect(() => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    }
  }, []);

  useEffect(() => {
    const action = badgeAction(unreadCount, authenticated);
    // "skip" keeps whatever badge the platform currently shows instead of guessing 0.
    if (action === "set" && "setAppBadge" in navigator) {
      navigator.setAppBadge(unreadCount as number).catch(() => undefined);
    } else if (action === "clear" && "clearAppBadge" in navigator) {
      navigator.clearAppBadge().catch(() => undefined);
    }
  }, [unreadCount, authenticated]);

  return null;
}
