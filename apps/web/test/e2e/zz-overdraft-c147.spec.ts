import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import globalSetup from "./global-setup";
import { localSupabaseEnvironment, resetLocalDatabase } from "./helpers";

test("C147 concurrent overdraft RPCs respect the limit and Dashboard reports only drawn principal", async ({ page }) => {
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
  const { data: bank } = await owner.rpc("create_counterparty", { p_name: "Bank C147", p_notes: null }).throwOnError();
  const open = {
    p_id: randomUUID(), p_kind: "OPEN", p_day: "2025-01-01", p_amount_vnd: "10000000",
    p_annual_percent: "18.25", p_counterparty_id: bank, p_product: "SHOPCASH", p_day_basis: 365, p_grace_days: 7,
  };
  await owner.rpc("record_overdraft", open).throwOnError();
  await owner.rpc("record_overdraft", { ...open, p_id: randomUUID(), p_product: "MYCASH" }).throwOnError();
  const draw = {
    p_id: randomUUID(), p_kind: "DRAW", p_facility: open.p_id, p_day: "2025-01-02", p_amount_vnd: "1000000",
  };
  const retries = await Promise.all([1, 2].map(() => owner.rpc("record_overdraft", draw).throwOnError()));
  expect(retries.map(r => r.data)).toEqual([draw.p_id, draw.p_id]);
  const competing = await Promise.all(clients.map(client => client.rpc("record_overdraft", {
    ...draw, p_id: randomUUID(), p_amount_vnd: "6000000",
  })));
  expect(competing.filter(r => !r.error)).toHaveLength(1);
  expect(competing.find(r => r.error)?.error?.code).toBe("23514");
  const reverse = { ...draw, p_kind: "REVERSE", p_amount_vnd: null, p_reversal_of: draw.p_id, p_note: "Correction" };
  const corrections = await Promise.all(clients.map(client =>
    client.rpc("record_overdraft", { ...reverse, p_id: randomUUID() })));
  expect(corrections.filter(r => !r.error)).toHaveLength(1);
  expect(corrections.find(r => r.error)?.error?.code).toBe("23514");
  const { data } = await editor.rpc("read_overdrafts", { p_start: "2025-01-01", p_end: "2025-01-09" }).throwOnError();
  expect(data.outstandingVnd).toBe("6000000");
  expect(data.facilities).toMatchObject([
    { availableVnd: "4000000", estimatedInterestVnd: "3000" },
    { outstandingVnd: "0", firstDrawOn: null, estimatedInterestVnd: "0" },
  ]);
  await page.context().addCookies([{ name: "qlv_privacy_mode", value: "false", url: "http://127.0.0.1:3101" }]);
  await page.goto("/login");
  await page.getByLabel("Tên đăng nhập").fill("c6_owner_e2e");
  await page.getByLabel("Mật khẩu", { exact: true }).fill("OwnerE2eTemp123");
  await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
  await expect(page).toHaveURL(/dashboard/);
  await expect(page.locator(".dashboard-metric").filter({ hasText: "Dư nợ đi vay" }).locator("strong"))
    .toContainText("6.000.000");
});
