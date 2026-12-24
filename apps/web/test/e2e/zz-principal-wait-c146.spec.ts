import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import globalSetup from "./global-setup";
import { localSupabaseEnvironment, resetLocalDatabase } from "./helpers";

test("C146 preview, edit, confirm and review a principal wait on mobile and desktop", async ({ page }) => {
  test.setTimeout(300000);
  if (process.env.E2E_DATABASE_PREPARED === "true") resetLocalDatabase();
  await globalSetup();
  const local = localSupabaseEnvironment();
  const admin = createClient(local.API_URL, local.SECRET_KEY || local.SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const loan = (await admin.from("loans").select("id").single().throwOnError()).data;
  await admin.from("profiles").update({ must_change_password: false }).eq("username", "c6_owner_e2e").throwOnError();
  await page.context().addCookies([{ name: "qlv_privacy_mode", value: "false", url: "http://127.0.0.1:3101" }]);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/login");
  await page.getByLabel("Tên đăng nhập").fill("c6_owner_e2e");
  await page.getByLabel("Mật khẩu", { exact: true }).fill("OwnerE2eTemp123");
  await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
  await expect(page).toHaveURL(/dashboard/);
  const url = `/loans/${loan.id}`;
  await page.goto(url + "?tab=settings");
  await page.locator("summary").filter({ hasText: "Dừng lãi để chờ trả gốc" }).click();
  await page.locator("#wait-date").fill("2026-08-30");
  await expect(page.locator("#wait-day")).toHaveValue("21");
  const preview = page.getByRole("button", { name: "Xem chênh lệch" });
  const confirm = page.getByRole("button", { name: "Xác nhận điều chỉnh" });
  await preview.click();
  const form = page.locator("form").filter({ has: page.locator("#wait-action") });
  await expect(form.locator("dt").filter({ hasText: "Lãi sau điều chỉnh" }).locator("+ dd")).toContainText("30.000");
  await expect(form).toContainText("31/08/2026");
  await page.locator("#wait-day").fill("31");
  await expect(confirm).toHaveCount(0);
  expect((await admin.from("principal_wait_events").select("id").throwOnError()).data).toHaveLength(0);
  await preview.click();
  await form.getByRole("checkbox").check();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await confirm.click();
  await expect(page.locator(".heading-badges")).toContainText("Chờ trả gốc");
  await page.reload();
  await expect(page.locator(".heading-badges")).toContainText("Chờ trả gốc");
  await page.goto(url);
  await expect(page.locator(".overview-next")).toContainText("Tính lãi đến hết 30/08/2026");
  await expect(page.getByRole("button", { name: "Giảm gốc" })).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(url + "?tab=history");
  await expect(page.locator(".timeline-list")).toContainText("Dừng lãi chờ trả gốc");
  await expect(page.locator(".timeline-list")).toContainText("Nhắc gốc ngày 31 hằng tháng");
  await page.goto("/loans");
  await expect(page.locator(".loan-list")).toContainText("Chờ trả gốc");

  const owner = createClient(local.API_URL, local.PUBLISHABLE_KEY || local.ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const login = await owner.auth.signInWithPassword({ email: "c6_owner_e2e@auth.local", password: "OwnerE2eTemp123" });
  expect(login.error).toBeNull();
  const change = {
    p_loan_id: loan.id, p_key: randomUUID(), p_operation: "REMINDER", p_date: null,
    p_mode: "OFF", p_day: null, p_once: null,
  };
  const { data: proposal } = await owner.rpc("change_principal_wait", change).throwOnError();
  const submit = () => owner.rpc("change_principal_wait", { ...change, p_expected: proposal.token }).throwOnError();
  const results = await Promise.all([submit(), submit()]);
  expect(results[0].data).toEqual(results[1].data);
  expect((await admin.from("principal_wait_events").select("id").eq("operation", "REMINDER").throwOnError()).data).toHaveLength(1);
});
