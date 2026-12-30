"use client";

import "../../../public/badge-order.js";

type Badge = { scope: string; count: number; revision: string };
declare global {
  var qlvBadgeOrder: (next: Badge | null, source: "layout" | "refresh" | "logout",
    apply: () => Promise<void>) => Promise<boolean>;
}

const deviceKey = "qlv-push-device";
const sessionKey = "qlv-badge-session";
let signingOut = false;

export function rememberDevice(id: string | null) {
  try {
    if (id) localStorage.setItem(deviceKey, id);
    else localStorage.removeItem(deviceKey);
  } catch { /* Optional device handle for a missed subscriptionchange event. */ }
}

function deviceId() {
  try { return localStorage.getItem(deviceKey); } catch { return null; }
}

export function beginBadgeSession(scope: string | null) {
  signingOut = false;
  if (scope) {
    try { localStorage.setItem(sessionKey, scope); } catch { /* Private browsing. */ }
  }
}

export function isCurrent(scope: string) {
  if (signingOut) return false;
  try { return (localStorage.getItem(sessionKey) ?? scope) === scope; } catch { return true; }
}

export async function applyBadge(state: Badge, source: "layout" | "refresh") {
  if (!isCurrent(state.scope)) return;
  await globalThis.qlvBadgeOrder(state, source, async () => {
    if (!isCurrent(state.scope)) return;
    window.dispatchEvent(new CustomEvent("qlv-badge", { detail: state }));
    if (state.count === 0 && "clearAppBadge" in navigator) await navigator.clearAppBadge();
    else if ("setAppBadge" in navigator) await navigator.setAppBadge(state.count);
  });
}

// Refresh only an existing server binding. Neither opening a page nor a worker
// event grants permission or silently opts a revoked account back in.
let pending: Promise<boolean | null> | undefined;
export function reconcileDevice() {
  if (pending) return pending;
  pending = checkDevice().catch(() => null).finally(() => { pending = undefined; });
  return pending;
}

async function checkDevice() {
  if (signingOut || !("serviceWorker" in navigator) || !("PushManager" in window)) return false;
  const registration = await navigator.serviceWorker.ready;
  let subscription = await registration.pushManager.getSubscription();
  // A missed worker event may leave a previously opted-in browser without a
  // local subscription. Never call subscribe when it could prompt for consent.
  const key = process.env.NEXT_PUBLIC_WEB_PUSH_PUBLIC_KEY?.trim();
  if (!subscription && !signingOut && deviceId() && key && "Notification" in window &&
      Notification.permission === "granted" &&
      await registration.pushManager.permissionState({ userVisibleOnly: true, applicationServerKey: key }) === "granted") {
    subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  }
  if (!subscription || signingOut) return false;
  const { endpoint, keys } = subscription.toJSON();
  const response = await fetch("/api/notifications/device", {
    method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
    credentials: "same-origin", redirect: "error", signal: AbortSignal.timeout(5000),
    body: JSON.stringify({ endpoint, auth: keys?.auth, p256dh: keys?.p256dh, device: deviceId() }),
  });
  if (signingOut) return false;
  if (response.status === 409) {
    rememberDevice(null);
    await subscription.unsubscribe();
    return false;
  }
  if (!response.ok) return null;
  const data = await response.json();
  if (!data.device || signingOut) return null;
  rememberDevice(data.device);
  return true;
}

export async function signOutDevice(form: FormData) {
  signingOut = true;
  const device = deviceId();
  if (device) form.set("device", device);
  try {
    localStorage.setItem(sessionKey, "signed-out");
    sessionStorage.removeItem("qlv_push_probe");
  } catch { /* Storage may be disabled. */ }
  rememberDevice(null);
  const clear = globalThis.qlvBadgeOrder(null, "logout", async () => {
    if (typeof navigator.clearAppBadge === "function") await navigator.clearAppBadge();
    else if ("setAppBadge" in navigator) await navigator.setAppBadge(0);
  });
  const unsubscribe = async () => {
    if (!("serviceWorker" in navigator)) return;
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager?.getSubscription();
    if (subscription) {
      form.set("endpoint", subscription.endpoint);
      await subscription.unsubscribe();
    }
  };
  // Do not trap the user in a session when a platform API stalls.
  await Promise.race([Promise.allSettled([clear, unsubscribe()]), new Promise(resolve => setTimeout(resolve, 2500))]);
}
