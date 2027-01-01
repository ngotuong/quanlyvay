import { expect, test, type Page } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { localSupabaseEnvironment, resetLocalDatabase } from "./helpers";
import globalSetup from "./global-setup";

export const out = resolve(process.cwd(), "../../docs/remediation-c84");
export const cache = resolve(process.cwd(), "../../.cache/c84");
export const capture = process.env.C84_EVIDENCE === "true";
export const evidence: { matrix: unknown[]; checks: string[] } = { matrix: [], checks: [] };
let owner: SupabaseClient;
export let admin: SupabaseClient;
export const base = "http://127.0.0.1:3101";
const password = "OwnerE2eTemp123";
export const unbrokenName = `C84 ${"L".repeat(116)}`;
const unbrokenNote = "N".repeat(500);
export let editedId = "";

export function installFixtures() {
  test.beforeAll(async () => {
    test.setTimeout(300000);
    // A dedicated guarded baseline isolates counts and account lifecycle from other suites.
    if (process.env.E2E_DATABASE_PREPARED === "true") resetLocalDatabase();
    await globalSetup();
    const local = localSupabaseEnvironment();
    owner = createClient(local.API_URL, local.PUBLISHABLE_KEY || local.ANON_KEY, { auth: { persistSession: false } });
    admin = createClient(local.API_URL, local.SECRET_KEY || local.SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const signed = await owner.auth.signInWithPassword({ email: "c6_owner_e2e@auth.local", password });
    expect(signed.error).toBeNull();
    expect((await admin.from("profiles").update({ must_change_password: false }).eq("user_id", signed.data.user!.id)).error).toBeNull();
    for (let i = 0; i < 26; i++) {
      const cp = await owner.rpc("create_counterparty", { p_name: i === 0 ? unbrokenName : `C84 Mẫu ${String(i).padStart(2, "0")}`, p_notes: i === 0 ? unbrokenNote : "Ghi chú giả" });
      expect(cp.error).toBeNull(); if (i === 0) editedId = cp.data;
      const expense = await owner.rpc("record_expense", { p_loan_id: null, p_transaction_date: "2026-10-01", p_amount_vnd: i === 0 ? 9999999999 : 100000 + i * 1000, p_category: i === 0 ? "C".repeat(80) : "Vận hành", p_idempotency_key: `c84-expense-${i}`, p_note: i === 0 ? unbrokenNote : "Chi phí giả" });
      expect(expense.error).toBeNull();
    }
    const loan = await admin.from("loans").select("id").eq("name", "Khoản thông báo E2E").single(); expect(loan.error).toBeNull();
    expect((await admin.from("notifications").insert(Array.from({ length: 26 }, (_, i) => ({ user_id: signed.data.user!.id, loan_id: loan.data!.id, type: "LOAN_OVERDUE", notification_date: "2026-10-01", title: `C84 nhắc mẫu ${i}`, body: "Đối tác giả • 1.000.000\nDư gốc quá hạn : 30.000", idempotency_key: `c84-notification-${i}` })))).error).toBeNull();
    if (capture) { mkdirSync(out, { recursive: true }); mkdirSync(cache, { recursive: true }); }
  });
  test.afterAll(() => { if (capture) writeFileSync(resolve(out, "browser-evidence.json"), JSON.stringify({ method: "Chrome local production build; guarded synthetic API55321/DB55322", ...evidence }, null, 2)); });
}
export async function login(page: Page) {
  await page.context().addCookies([{ name: "qlv_privacy_mode", value: "false", url: base }]);
  await page.goto("/login"); await page.getByLabel("Tên đăng nhập").fill("c6_owner_e2e"); await page.getByLabel("Mật khẩu", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Đăng nhập", exact: true }).click(); await expect(page).toHaveURL(/dashboard/);
}
export async function ready(page: Page, route: string) {
  await page.goto(route);
  // Authenticated /login streams a redirect through / to /dashboard. Wait for the
  // destination rather than measuring the temporary shell before navigation finishes.
  if (route === "/login") await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.locator("#main-content")).toBeVisible();
  await expect(page.locator(".content-loading")).toHaveCount(0);
}
export async function pendingDelay(page: Page) {
  await page.route("**/*", async route => { if (route.request().method() === "POST" && route.request().headers()["next-action"]) await new Promise(done => setTimeout(done, 2000)); await route.continue(); });
}
export async function abortAction(page: Page) {
  await page.route("**/*", async route => { if (route.request().method() === "POST" && route.request().headers()["next-action"]) await route.abort("failed"); else await route.continue(); });
}
