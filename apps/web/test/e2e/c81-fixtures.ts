import { expect, test, type Page } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { localSupabaseEnvironment, resetLocalDatabase } from "./helpers";
import globalSetup from "./global-setup";

export const capture = process.env.C81_EVIDENCE === "true";
export const out = resolve(process.cwd(), "../../docs/remediation-c81");
export const cache = resolve(process.cwd(), "../../.cache/c81");
export const evidence: { matrix: unknown[]; checks: unknown[] } = { matrix: [], checks: [] };
export let owner: SupabaseClient;
let counterpartyId = "";
export let loanId = "";
let password = "OwnerE2eTemp123";
export function installFixtures() {
  test.beforeAll(async () => {
    // Reset plus the existing 180s Auth readiness deadline must fit this fixture hook.
    test.setTimeout(300000);
    const local = localSupabaseEnvironment();
    const admin = createClient(local.API_URL, local.SECRET_KEY || local.SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const marker = await admin.from("counterparties").select("id").eq("name", "Đối tác mẫu C81").maybeSingle();
    const count = await admin.from("loans").select("id", { count: "exact", head: true });
    if (marker.error || count.error) throw marker.error || count.error;
    // C80 geometry reference needs the same baseline, independent of earlier volume tests.
    // Only reset the guarded disposable DB, and never reset during a restarted C81 worker.
    if (!marker.data && (count.count ?? 0) > 1) {
      if (process.env.E2E_DATABASE_PREPARED === "true") resetLocalDatabase();
      await globalSetup();
    }
    owner = createClient(local.API_URL, local.PUBLISHABLE_KEY || local.ANON_KEY, { auth: { persistSession: false } });
    let signed = await owner.auth.signInWithPassword({ email: "c6_owner_e2e@auth.local", password });
    if (signed.error) { password = "OwnerE2eSecure123!"; signed = await owner.auth.signInWithPassword({ email: "c6_owner_e2e@auth.local", password }); }
    if (signed.error || !signed.data.user) throw signed.error || new Error("Missing synthetic owner");
    const updated = await admin.from("profiles").update({ must_change_password: false }).eq("user_id", signed.data.user.id);
    if (updated.error) throw updated.error;
    const existing = await owner.from("counterparties").select("id").eq("name", "Đối tác mẫu C81").maybeSingle();
    if (existing.error) throw existing.error;
    const cp = existing.data ? { data: existing.data.id, error: null } : await owner.rpc("create_counterparty", { p_name: "Đối tác mẫu C81", p_notes: "Synthetic local only" });
    if (cp.error) throw cp.error;
    counterpartyId = cp.data;
    // Same eight amounts, dates, names, directions and cycles as the C80 reference capture.
    for (let i = 0; i < 8; i++) {
      const loan = await createLoan(`C80 khoản mẫu tên dài kiểm tra đọc đủ ngữ cảnh và thứ bậc ${i + 1}`, i % 2 ? "BORROWING" : "LENDING", 128450000, null, `reference-${i}`);
      if (!i) loanId = loan;
    }
    if (capture) mkdirSync(out, { recursive: true });
  });
  test.afterAll(() => {
    if (capture) writeFileSync(resolve(out, "browser-evidence.json"), JSON.stringify({ method: "Local production build, headless Chrome, isolated API55321/DB55322; synthetic only", ...evidence }, null, 2));
  });
}
export async function createLoan(name: string, direction: string, amount: number, term: number | null, key: string) {
  const result = await owner.rpc("create_loan_v3", { p_counterparty_id: counterpartyId, p_name: name, p_direction: direction, p_original_principal_vnd: amount, p_disbursement_date: "2025-10-01", p_term_days: term, p_interest_cycle_days: 30, p_initial_period_rate_percent: 3, p_interest_reminder_offset_days: 0, p_idempotency_key: `c81-${key}`, p_notes: null });
  if (result.error) throw result.error;
  return result.data as string;
}
export async function login(page: Page) {
  await page.context().addCookies([{ name: "qlv_privacy_mode", value: "false", url: "http://127.0.0.1:3101" }]);
  await page.goto("/login");
  await page.getByLabel("Tên đăng nhập").fill("c6_owner_e2e");
  await page.getByLabel("Mật khẩu", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
  await expect(page).toHaveURL(/dashboard/);
}
export async function hide(page: Page) { await page.getByRole("button", { name: "Ẩn số tiền (Chế độ riêng tư)" }).first().click(); }
export async function show(page: Page) { await page.getByRole("button", { name: "Hiển thị số tiền", exact: true }).first().click(); }
export async function geometry(page: Page) {
  return page.evaluate(() => {
    const bounds = (selector: string) => {
      const r = document.querySelector(selector)!.getBoundingClientRect();
      return { top: r.top + scrollY, bottom: r.bottom + scrollY, height: r.height };
    };
    const kpis = bounds(".dashboard-primary-metrics");
    const tasks = bounds(".attention-card");
    const clippedAmounts = [...document.querySelectorAll<HTMLElement>(".dashboard-primary-metrics strong")].filter(el => el.scrollWidth > el.clientWidth + 1).length;
    return { width: innerWidth, overflow: Math.max(0, document.documentElement.scrollWidth - innerWidth), kpis, tasks, clippedAmounts };
  });
}
