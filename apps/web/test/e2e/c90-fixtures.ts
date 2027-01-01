import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";
import { localSupabaseEnvironment, resetLocalDatabase } from "./helpers";
import globalSetup from "./global-setup";

export const base = "http://127.0.0.1:3101";
export const out = resolve(process.cwd(), "../../docs/remediation-c90");
export const cache = resolve(process.cwd(), "../../.cache/c90");
export const capture = process.env.C90_EVIDENCE === "true";
export const before = process.env.C90_PHASE === "before";
export const phase = before ? "before" : "after";
const password = readFileSync(resolve(process.cwd(), "test/e2e/global-setup.ts"), "utf8").match(/password: "([^"]+)"/)![1];
// Playwright transforms imported JSX into its component-test objects. Compile the real
// component to ordinary React calls for this Node SSR presentation fixture instead.
mkdirSync(cache, { recursive: true });
const localRequire = createRequire(resolve(process.cwd(), "package.json"));
const compiledComponent = ts.transpileModule(readFileSync(resolve(process.cwd(), "src/components/ui/vnd-text.tsx"), "utf8"), { compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017 } }).outputText;
writeFileSync(resolve(cache, "vnd-text.cjs"), `const React = require(${JSON.stringify(localRequire.resolve("react"))});\n${compiledComponent}`);
export const VndText = localRequire(resolve(cache, "vnd-text.cjs")).VndText;
export let loanId = "";

export function installFixtures() {
  test.beforeAll(async () => {
    // Match the existing isolated setup budget (C84); reset/readiness is not UI timing.
    test.setTimeout(300000);
    if (process.env.E2E_DATABASE_PREPARED === "true") resetLocalDatabase();
    await globalSetup();
    const local = localSupabaseEnvironment();
    const admin = createClient(local.API_URL, local.SECRET_KEY || local.SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const owner = createClient(local.API_URL, local.PUBLISHABLE_KEY || local.ANON_KEY, { auth: { persistSession: false } });
    const signed = await owner.auth.signInWithPassword({ email: "c6_owner_e2e@auth.local", password }); expect(signed.error).toBeNull();
    expect((await admin.from("profiles").update({ must_change_password: false }).eq("user_id", signed.data.user!.id)).error).toBeNull();
    const cp = await owner.rpc("create_counterparty", { p_name: "C90 Đối tác mẫu", p_notes: "Dữ liệu giả" }); expect(cp.error).toBeNull();
    const loan = await owner.rpc("create_loan_v3", { p_counterparty_id: cp.data, p_name: "C90 Khoản vay minh họa", p_direction: "LENDING", p_original_principal_vnd: "99999999999999999", p_disbursement_date: "2026-09-06", p_term_days: null, p_interest_cycle_days: 30, p_initial_period_rate_percent: 3, p_interest_reminder_offset_days: 0, p_idempotency_key: randomUUID(), p_notes: "Dữ liệu giả" }); expect(loan.error).toBeNull(); loanId = loan.data;
    expect((await owner.rpc("record_expense", { p_loan_id: null, p_transaction_date: "2026-10-01", p_amount_vnd: "99999999999999999", p_category: "Minh họa", p_idempotency_key: randomUUID(), p_note: "Dữ liệu giả" })).error).toBeNull();
    if (capture) { mkdirSync(out, { recursive: true }); mkdirSync(cache, { recursive: true }); }
  });
}
export async function login(page: Page) {
  await page.context().addCookies([{ name: "qlv_privacy_mode", value: "false", url: base }, { name: "qlv_theme", value: "system", url: base }]);
  await page.goto("/login"); await page.getByLabel("Tên đăng nhập").fill("c6_owner_e2e"); await page.getByLabel("Mật khẩu", { exact: true }).fill(password); await page.getByRole("button", { name: "Đăng nhập", exact: true }).click(); await expect(page).toHaveURL(/dashboard/);
}
export async function ready(page: Page, route: string) {
  await page.goto(route); await expect(page.locator("#main-content")).toBeVisible(); await expect(page.locator(".content-loading")).toHaveCount(0);
  await page.evaluate(async () => { await document.fonts.ready; });
}
export async function geometry(page: Page, selector: string) {
  return page.evaluate(selector => {
    const painted = (e: Element) => {
      const r = e.getBoundingClientRect(); if (!r.width || !r.height || getComputedStyle(e).visibility === "hidden") return false;
      for (let a: Element | null = e; a; a = a.parentElement) {
        if (Number(getComputedStyle(a).opacity) === 0) return false;
        if (a instanceof HTMLDetailsElement && !a.open && !a.querySelector(":scope>summary")?.contains(e)) return false;
      }
      return true;
    };
    const money = [...document.querySelectorAll<HTMLElement>(selector)].filter(e => painted(e) && e.querySelector(".vnd-number")).map(e => {
      const n = e.querySelector(".vnd-number")!, u = e.querySelector(".vnd-unit")!;
      const range = document.createRange(); range.selectNodeContents(n); const lines = [...range.getClientRects()].filter(r => r.width > 0);
      const ur = u.getBoundingClientRect(), er = e.getBoundingClientRect();
      const container = e.closest(".overview-supporting>div,.overview-primary,.overview-next,.dashboard-metric,.loan-card-values>div,.expense-budget-heading") || e.parentElement!;
      const cr = container.getBoundingClientRect(), style = getComputedStyle(container);
      const left = cr.left + parseFloat(style.paddingLeft), right = cr.right - parseFloat(style.paddingRight);
      return { text: e.textContent, numberLines: new Set(lines.map(r => Math.round(r.top))).size, unitSameLine: lines.some(r => ur.top < r.bottom && ur.bottom > r.top), fits: lines.every(r => r.left >= Math.max(left, er.left) - 1 && r.right <= Math.min(right, er.right) + 1) && ur.right <= right + 1, font: parseFloat(getComputedStyle(e).fontSize), opacity: getComputedStyle(n).opacity };
    });
    const tabs = [...document.querySelectorAll(".loan-tabs a")].map(e => { const r = document.createRange(); r.selectNodeContents(e); const rect = e.getBoundingClientRect(); return { label: e.textContent, lines: new Set([...r.getClientRects()].filter(r => r.width > 0).map(r => Math.round(r.top))).size, height: rect.height }; });
    return { width: innerWidth, theme: document.documentElement.dataset.theme, overflow: Math.max(0, document.documentElement.scrollWidth - innerWidth), money, tabs, bodyFont: getComputedStyle(document.body).fontSize };
  }, selector);
}
