import { test, expect } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { localSupabaseEnvironment } from "./helpers";
import { todayInVietnam } from "../../src/lib/business/format";

test("C138 resumes interest without freezing a rate and accepts a backdated change", async ({ page }) => {
  const local = localSupabaseEnvironment();
  const admin = createClient(local.API_URL, local.SECRET_KEY || local.SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const owner = createClient(local.API_URL, local.PUBLISHABLE_KEY || local.ANON_KEY, { auth: { persistSession: false } });
  let password = "OwnerE2eSecure123!";
  let signed = await owner.auth.signInWithPassword({ email: "c6_owner_e2e@auth.local", password });
  if (signed.error) {
    password = "OwnerE2eTemp123";
    signed = await owner.auth.signInWithPassword({ email: "c6_owner_e2e@auth.local", password });
  }
  expect(signed.error).toBeNull();
  expect((await admin.from("profiles").update({ must_change_password: false }).eq("user_id", signed.data.user!.id)).error).toBeNull();
  const today = todayInVietnam();
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 37);
  const cp = await owner.rpc("create_counterparty", { p_name: "C138 synthetic", p_notes: null });
  expect(cp.error).toBeNull();
  const loan = await owner.rpc("create_loan_v3", {
    p_counterparty_id: cp.data, p_name: "C138 synthetic cycle", p_direction: "LENDING",
    p_original_principal_vnd: "1000000", p_disbursement_date: date.toISOString().slice(0, 10),
    p_term_days: null, p_interest_cycle_days: 15, p_initial_period_rate_percent: 0,
    p_interest_reminder_offset_days: 1, p_idempotency_key: randomUUID(), p_notes: null,
  });
  expect(loan.error).toBeNull();
  const relative = (offset: number) => new Date(date.getTime() + offset * 86_400_000).toISOString().slice(0, 10);
  const event = async (type: string, offset: number, rate: string | null) => {
    await owner.rpc("record_lifecycle_event_v4", {
      p_loan_id: loan.data, p_event_type: type, p_effective_date: relative(offset),
      p_idempotency_key: randomUUID(), p_period_rate_percent: rate,
    }).throwOnError();
  };
  await event("BAD_DEBT_START", 30, null);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.context().addCookies([{ name: "qlv_privacy_mode", value: "false", url: "http://127.0.0.1:3101" }]);
  await page.goto("/login");
  await page.getByLabel("Tên đăng nhập").fill("c6_owner_e2e");
  await page.getByLabel("Mật khẩu", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
  await expect(page).toHaveURL(/dashboard/);
  await page.goto(`/loans/${loan.data}?tab=settings`);
  const form = page.locator("details").filter({ hasText: "Bật lại tính lãi" });
  await form.locator("summary").click();
  await expect(form.getByPlaceholder("Giữ lãi suất hiện hành")).toHaveValue("");
  await form.getByRole("button", { name: "Cập nhật", exact: true }).click();
  await expect(page.getByText("Đã cập nhật lịch sử khoản vay.")).toBeVisible();
  await page.getByRole("link", { name: "Lịch sử", exact: true }).click();
  await expect(page.getByText("Áp dụng lãi suất theo ngày hiệu lực")).toBeVisible();
  const resume = await owner.from("loan_lifecycle_events").select("daily_rate_percent,effective_date")
    .eq("loan_id", loan.data).eq("event_type", "INTEREST_RESUME").single().throwOnError();
  expect(resume.data).toMatchObject({ daily_rate_percent: null, effective_date: today });
  await event("BAD_DEBT_START", 10, null);
  await event("INTEREST_RESUME", 20, "1.5");
  // Days 20..30 and 37 inclusive at 0.1% of 1,000,000 per day.
  const result = await owner.rpc("calculate_loan", { p_loan_id: loan.data, p_as_of_date: today }).throwOnError();
  expect(result.data.interestBalanceVnd).toBe("12000");
});
