import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import globalSetup from "./global-setup";
import { localSupabaseEnvironment, resetLocalDatabase } from "./helpers";

test("C145 two concurrent runs roll two periods into one readable card per recipient", async ({ page }) => {
  test.setTimeout(300000);
  // Run on a clean, guarded test database so scheduler RPCs see only the seeded loan.
  if (process.env.E2E_DATABASE_PREPARED === "true") resetLocalDatabase();
  await globalSetup();
  const local = localSupabaseEnvironment();
  const admin = createClient(local.API_URL, local.SECRET_KEY || local.SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const owner = (await admin.from("profiles").select("user_id").eq("username", "c6_owner_e2e").single().throwOnError()).data;
  await admin.from("profiles").update({ must_change_password: false }).eq("user_id", owner.user_id).throwOnError();
  const generate = (day: string) => admin.rpc("generate_due_notifications", { p_notification_date: day }).throwOnError();
  expect((await generate("2026-08-30")).data).toBe(2);
  const runs = await Promise.all([generate("2026-09-29"), generate("2026-09-29")]);
  expect(runs.map(run => run.data).sort()).toEqual([0, 2]);
  const cards = () => admin.from("notifications").select("user_id,loan_id,read_at,revision")
    .eq("type", "INTEREST_DUE").is("superseded_at", null).throwOnError();
  const active = (await cards()).data;
  expect(active).toHaveLength(2);
  expect(new Set(active.map(card => card.user_id)).size).toBe(2);
  const loanId = active[0].loan_id;
  await page.context().addCookies([{ name: "qlv_privacy_mode", value: "false", url: "http://127.0.0.1:3101" }]);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/login");
  await page.getByLabel("Tên đăng nhập").fill("c6_owner_e2e");
  await page.getByLabel("Mật khẩu", { exact: true }).fill("OwnerE2eTemp123");
  await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
  await expect(page).toHaveURL(/dashboard/);
  await page.goto("/notifications?unread=true");
  // The initial independent principal fixture still counts for the owner.
  await expect(page.getByRole("link", { name: "Chưa đọc (2)" })).toBeVisible();
  const interest = page.locator(".notification-item").filter({ hasText: "Đến ngày thu lãi" });
  await expect(interest).toHaveCount(1);
  await expect(interest).toContainText("Kỳ còn thiếu (2) · 01/08/2026–30/08/2026, 31/08/2026–29/09/2026");
  await expect(interest).toContainText("Số lãi phải thu : 60.000");
  await expect(interest).toContainText("Hạn đầu tiên · 30/08/2026");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await interest.click();
  await expect(page).toHaveURL(new RegExp(loanId + ".*transaction=interest"));
  expect((await generate("2026-09-29")).data).toBe(0);
  const after = (await cards()).data;
  expect(after.find(c => c.user_id === owner.user_id)?.read_at).toBeTruthy();
  expect(after.find(c => c.user_id !== owner.user_id)?.read_at).toBeNull();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/notifications");
  await expect(interest).toHaveCount(1);
  await expect(page.getByRole("link", { name: "Chưa đọc (1)" })).toBeVisible();
  await expect(page.locator(".nav-badge:visible").first()).toHaveText("1");
});
