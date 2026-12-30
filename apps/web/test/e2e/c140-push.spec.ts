import { test, expect } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { localSupabaseEnvironment } from "./helpers";

test("C140 private preference, resume, stale response, logout and device revocation", async ({ page }) => {
  const local = localSupabaseEnvironment();
  const admin = createClient(local.API_URL, local.SECRET_KEY || local.SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const username = "viewer140_" + randomUUID().slice(0, 8);
  const password = randomUUID() + "Ag7!";
  const user = await admin.auth.admin.createUser({ email: username + "@auth.local", password, email_confirm: true,
    user_metadata: { provisioned_by_app: "true", username, display_name: "Synthetic C140", app_role: "VIEWER" } });
  expect(user.error).toBeNull();
  const uid = user.data.user!.id;
  await admin.from("profiles").update({ must_change_password: false }).eq("user_id", uid).throwOnError();
  const endpoint = "https://fcm.googleapis.com/test/" + randomUUID();
  await admin.from("push_subscriptions").insert([endpoint, endpoint+"-second"].map(url => ({
    endpoint: url, user_id: uid, p256dh: "previous", auth_secret: "test-only",
  }))).throwOnError();
  await page.addInitScript(endpoint => {
    Object.defineProperty(window, "Notification", { value: { permission: "granted" }, configurable: true });
    Object.defineProperty(ServiceWorkerRegistration.prototype, "pushManager", { configurable: true, get: () => ({
      getSubscription: async () => ({
        endpoint, toJSON: () => ({ endpoint, keys: { p256dh: "rotated", auth: "synthetic" } }),
        unsubscribe: async () => { sessionStorage.setItem("c140-off", "yes"); return true; },
      }),
    }) });
    Object.defineProperty(navigator, "setAppBadge", { value: async (n: number) => sessionStorage.setItem("c140", String(n)) });
    Object.defineProperty(navigator, "clearAppBadge", { value: async () => sessionStorage.setItem("c140", "0") });
  }, endpoint);
  const badge = () => page.evaluate(() => sessionStorage.getItem("c140"));
  const device = async () => (await admin.from("push_subscriptions").select("p256dh").eq("endpoint", endpoint).maybeSingle().throwOnError()).data;
  await page.goto("/login");
  expect((await page.request.get("/api/notifications/badge")).status()).toBe(401);
  await page.getByLabel("Tên đăng nhập").fill(username);
  await page.getByLabel("Mật khẩu", {exact:true}).fill(password);
  await page.getByRole("button", {name:"Đăng nhập",exact:true}).click();
  await expect(page).toHaveURL(/dashboard/);
  await expect.poll(device).toEqual({ p256dh: "rotated" });
  await expect.poll(badge).toBe("0");
  const api = "/api/notifications/device";
  expect((await page.request.post(api, { headers: { Origin: "https://foreign.invalid" }, data: {} })).status()).toBe(403);
  await page.goto("/notifications");
  await page.locator("summary").filter({ hasText:"Thông báo trên thiết bị" }).click();
  const privacy = page.getByRole("switch", { name:"Thông báo kín đáo" });
  await expect(privacy).toHaveAttribute("aria-checked","true");
  await privacy.click();
  await expect(privacy).toHaveAttribute("aria-checked","false");
  await expect.poll(async () => (await admin.from("profiles").select("private_push").eq("user_id",uid).single()).data?.private_push).toBe(false);
  await privacy.click();
  await expect(privacy).toHaveAttribute("aria-checked","true");
  const before = await (await page.request.get("/api/notifications/badge")).json();
  await admin.from("notifications").insert({ user_id:uid, type:"OPS_ALERT", title:"Synthetic", body:"Test",
    notification_date:"2026-12-01", idempotency_key:randomUUID() }).throwOnError();
  let reads = 0;
  page.on("request", req => { if (req.url().endsWith("/api/notifications/badge")) reads++; });
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted:true }));
    window.dispatchEvent(new Event("online"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(badge).toBe("1");
  await expect(page.locator(".nav-badge").first()).toHaveText("1");
  expect(reads).toBe(1);
  expect(await page.evaluate(async state => globalThis.qlvBadgeOrder(state, "refresh", async () => navigator.clearAppBadge()), before)).toBe(false);
  expect(await badge()).toBe("1");
  await page.locator(".sidebar-profile").getByRole("button", { name:"Đăng xuất" }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect(await badge()).toBe("0");
  expect(await page.evaluate(() => sessionStorage.getItem("c140-off"))).toBe("yes");
  expect(await device()).toBeNull();
  expect((await admin.from("push_subscriptions").select("id").eq("user_id",uid).throwOnError()).data).toHaveLength(1);
  expect((await admin.auth.admin.updateUserById(uid,{ password:randomUUID()+"Xu6!" })).error).toBeNull();
  expect((await admin.from("push_subscriptions").select("id").eq("user_id",uid).throwOnError()).data).toHaveLength(0);
});
