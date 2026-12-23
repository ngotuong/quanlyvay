import { test, expect, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { localSupabaseEnvironment } from "./helpers";

const local = localSupabaseEnvironment();
const admin = createClient(local.API_URL, local.SECRET_KEY || local.SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
});
// Earlier specs (business-flow, c107) leave the shared synthetic owner on different passwords.
// Pin the canonical post-onboarding password that later specs such as c20 expect.
const ownerPassword = "OwnerE2eSecure123!";

test.beforeAll(async () => {
  const profile = await admin.from("profiles").select("user_id").eq("username", "c6_owner_e2e").single();
  expect(profile.error).toBeNull();
  expect((await admin.auth.admin.updateUserById(profile.data!.user_id, { password: ownerPassword })).error).toBeNull();
  expect((await admin.from("profiles").update({ must_change_password: false }).eq("user_id", profile.data!.user_id)).error).toBeNull();
});

// Badge calls are logged to sessionStorage so they survive the navigation after sign-out.
async function recordBadgeCalls(page: Page) {
  await page.addInitScript(() => {
    const log = (entry: string) => {
      const calls = JSON.parse(sessionStorage.getItem("c135-badge") ?? "[]") as string[];
      sessionStorage.setItem("c135-badge", JSON.stringify([...calls, entry]));
    };
    Object.defineProperty(window, "Notification", { configurable: true, value: { permission: "granted", requestPermission: async () => "granted" } });
    Object.defineProperty(navigator, "setAppBadge", { configurable: true, value: async (count?: number) => log(`set:${count}`) });
    Object.defineProperty(navigator, "clearAppBadge", { configurable: true, value: async () => log("clear") });
  });
}
const badgeCalls = (page: Page) => page.evaluate(() => JSON.parse(sessionStorage.getItem("c135-badge") ?? "[]") as string[]);
const resetCalls = (page: Page) => page.evaluate(() => sessionStorage.removeItem("c135-badge"));

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Tên đăng nhập").fill("c6_owner_e2e");
  await page.getByLabel("Mật khẩu", { exact: true }).fill(ownerPassword);
  await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Tổng quan" })).toBeVisible();
}

test("C135 a failed unread count leaves the icon badge untouched; sign-out clears it", async ({ page }) => {
  await recordBadgeCalls(page);
  await login(page);
  // A verified count always produces exactly one decision (set or clear).
  await expect.poll(() => badgeCalls(page)).toEqual([expect.stringMatching(/^(set:\d+|clear)$/)]);

  await resetCalls(page);
  await page.setExtraHTTPHeaders({ "x-e2e-fault": "notifications-count" });
  await page.reload();
  await expect(page.getByRole("heading", { name: "Tổng quan" })).toBeVisible();
  await expect(page.locator(".nav-badge")).toHaveCount(0);
  await expect(page.locator("html")).toHaveAttribute("data-application-ready", "true");
  expect(await badgeCalls(page)).toEqual([]);

  await page.setExtraHTTPHeaders({});
  await page.reload();
  await expect(page.getByRole("heading", { name: "Tổng quan" })).toBeVisible();
  await expect.poll(() => badgeCalls(page)).toHaveLength(1);

  await resetCalls(page);
  await page.locator(".sidebar-profile").getByRole("button", { name: "Đăng xuất" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.locator("html")).toHaveAttribute("data-application-ready", "true");
  // Only the deliberate sign-out clears; the unauthenticated login page adds nothing.
  expect(await badgeCalls(page)).toEqual(["clear"]);
});

test("C135 losing the session redirects to login without clearing the badge", async ({ page }) => {
  await recordBadgeCalls(page);
  await login(page);
  await expect.poll(() => badgeCalls(page)).toHaveLength(1);
  await resetCalls(page);
  await page.context().clearCookies();
  await page.reload();
  await expect(page).toHaveURL(/\/login(?:\?.*)?$/);
  await expect(page.locator("html")).toHaveAttribute("data-application-ready", "true");
  expect(await badgeCalls(page)).toEqual([]);
});

test("C135 marking all notifications read clears a previously positive badge", async ({ page }) => {
  const owner = await admin.from("profiles").select("user_id").eq("username", "c6_owner_e2e").single().throwOnError();
  const userId = owner.data.user_id;
  const original = await admin.from("notifications").select("id,read_at")
    .eq("user_id", userId).is("superseded_at", null).throwOnError();
  const unreadIds = original.data.filter(row => !row.read_at).map(row => row.id);
  const seed = original.data[0];
  expect(seed).toBeDefined();
  try {
    if (!unreadIds.length) {
      await admin.from("notifications").update({ read_at: null }).eq("id", seed.id).throwOnError();
    }
    await recordBadgeCalls(page);
    await login(page);
    // The dashboard and the full navigation below each hydrate a separate layout.
    // Wait for both so the dashboard's positive count cannot satisfy the second check.
    await expect.poll(() => badgeCalls(page)).toEqual([expect.stringMatching(/^set:[1-9]\d*$/)]);
    await resetCalls(page);
    await page.goto("/notifications?unread=true");
    await expect.poll(() => badgeCalls(page)).toEqual([expect.stringMatching(/^set:[1-9]\d*$/)]);
    await resetCalls(page);
    await page.getByRole("button", { name: "Đánh dấu đã đọc", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Bạn đã đọc hết thông báo" })).toBeVisible();
    await expect.poll(() => badgeCalls(page)).toEqual(["clear"]);
  } finally {
    // Preserve the shared synthetic notifications for subsequent specs.
    if (unreadIds.length) {
      await admin.from("notifications").update({ read_at: null }).in("id", unreadIds).throwOnError();
    } else {
      await admin.from("notifications").update({ read_at: seed.read_at }).eq("id", seed.id).throwOnError();
    }
  }
});
