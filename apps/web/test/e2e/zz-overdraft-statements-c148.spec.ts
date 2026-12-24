import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import globalSetup from "./global-setup";
import { localSupabaseEnvironment, resetLocalDatabase } from "./helpers";

test("C148 concurrent statement payments and independent reminders", async ({ page }) => {
  test.setTimeout(300000);
  if (process.env.E2E_DATABASE_PREPARED === "true") resetLocalDatabase();
  await globalSetup();
  const local = localSupabaseEnvironment();
  const options = { auth: { persistSession: false, autoRefreshToken: false } };
  const admin = createClient(local.API_URL, local.SECRET_KEY || local.SERVICE_ROLE_KEY, options);
  await admin.from("profiles").update({ must_change_password: false })
    .in("username", ["c6_owner_e2e", "c13_editor_e2e"]).throwOnError();
  const clients = await Promise.all([
    ["c6_owner_e2e", "OwnerE2eTemp123"], ["c13_editor_e2e", "EditorE2eTemp123"],
  ].map(async ([user, password]) => {
    const client = createClient(local.API_URL, local.PUBLISHABLE_KEY || local.ANON_KEY, options);
    const { error } = await client.auth.signInWithPassword({ email: user + "@auth.local", password });
    expect(error).toBeNull();
    return client;
  }));
  const [owner, editor] = clients;
  const bank = (await owner.rpc("create_counterparty", { p_name: "Bank C148", p_notes: null }).throwOnError()).data;
  const facility = randomUUID();
  const statement = randomUUID();
  await owner.rpc("record_overdraft", {
    p_id: facility, p_kind: "OPEN", p_day: "2025-01-01", p_amount_vnd: "10000000",
    p_annual_percent: "18.25", p_counterparty_id: bank, p_product: "SHOPCASH", p_day_basis: 365, p_grace_days: 0,
  }).throwOnError();
  await editor.rpc("record_overdraft", {
    p_id: randomUUID(), p_kind: "DRAW", p_facility: facility, p_day: "2025-01-02", p_amount_vnd: "1000000",
  }).throwOnError();
  const write = (params: Record<string, unknown>) => owner.rpc("record_overdraft_statement", {
    p_id: randomUUID(), p_facility: facility, ...params,
  }).throwOnError();
  await write({ p_kind: "CONFIG", p_day: "2025-01-01", p_notice_day: 31 });
  await write({
    p_id: statement, p_kind: "STATEMENT", p_day: "2025-01-02", p_through: "2025-02-03",
    p_notice_month: "2025-02-01", p_actual_notice: "2025-02-05", p_due: "2025-02-12",
    p_reminder: "2025-02-09", p_bank_total: "16501",
  });
  const line = { p_statement: statement, p_facility: facility };
  const first = { ...line, p_id: randomUUID(), p_kind: "MONTH_END", p_day: "2025-02-01", p_amount_vnd: "15001", p_bank_ref: "A" };
  await Promise.all([write(first), write(first)]);
  await write({ ...line, p_kind: "REMAINDER", p_day: "2025-02-04", p_amount_vnd: "1500", p_bank_ref: "B" });
  const generate = () => admin.rpc("generate_due_notifications", { p_notification_date: "2025-02-09" }).throwOnError();
  const runs = await Promise.all([generate(), generate()]);
  expect(runs.map(r => r.data).sort()).toEqual([0, 2]);
  await page.context().addCookies([{ name: "qlv_privacy_mode", value: "false", url: "http://127.0.0.1:3101" }]);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/login");
  await page.getByLabel("Tên đăng nhập").fill("c6_owner_e2e");
  await page.getByLabel("Mật khẩu", { exact: true }).fill("OwnerE2eTemp123");
  await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
  await expect(page).toHaveURL(/dashboard/);
  await page.goto("/notifications?unread=true");
  const card = page.locator(".notification-item").filter({ hasText: "ShopCash" });
  await expect(card).toHaveCount(1);
  await expect(card).toContainText("16.501");
  await expect(card).toContainText("12/02/2025");
  await card.click();
  await expect(page).toHaveURL(/\/notifications$/);
  await expect(card).toHaveAttribute("data-read", "true");
  expect((await generate()).data).toBe(0);
  const payment = { ...line, p_kind: "AUTO_PAYMENT", p_day: "2025-02-10", p_bank_ref: "auto-1", p_amount_vnd: "4000" };
  const debits = await Promise.all(clients.map(client =>
    client.rpc("record_overdraft_statement", { ...payment, p_id: randomUUID() })));
  expect(debits.filter(r => !r.error)).toHaveLength(1);
  expect(debits.find(r => r.error)?.error?.code).toBe("23505");
  const close = await Promise.all(clients.map(client =>
    client.rpc("record_overdraft_statement", {
      ...payment, p_id: randomUUID(), p_bank_ref: randomUUID(), p_amount_vnd: "12501",
    })));
  expect(close.filter(r => !r.error)).toHaveLength(1);
  expect(close.find(r => r.error)?.error?.code).toBe("23514");
  const { data } = await owner.rpc("read_overdraft_statements", { p_facility: facility, p_as_of: "2025-02-12" }).throwOnError();
  expect(data.statements).toMatchObject([{
    plannedNotice: "2025-02-28", actualNotice: "2025-02-05", estimatedVnd: "16500", postedVnd: "16501",
    postedMinusBankVnd: "0", postedMinusEstimateVnd: "1", paidVnd: "16501", unpaidVnd: "0",
  }]);
  expect(data.entries).toHaveLength(6);
  await page.reload();
  await expect(card).toHaveCount(0);
  const { data: cards } = await admin.from("notifications").select("id")
    .eq("type", "OVERDRAFT_INTEREST").is("superseded_at", null).throwOnError();
  expect(cards).toHaveLength(0);
});
