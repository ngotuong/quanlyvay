import { test, expect } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { localSupabaseEnvironment } from "./helpers";
import { todayInVietnam } from "../../src/lib/business/format";

test("C139 preview, reverse rate and reduction, stale EDITOR and read-only history", async ({ page }) => {
  const local = localSupabaseEnvironment();
  const admin = createClient(local.API_URL, local.SECRET_KEY || local.SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const editor = createClient(local.API_URL, local.PUBLISHABLE_KEY || local.ANON_KEY, { auth: { persistSession: false } });
  const username = "editor139_" + randomUUID().slice(0, 8);
  const email = username + "@auth.local";
  const password = randomUUID() + "Ag7!";
  const user = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: {
    provisioned_by_app: "true", username, display_name: "Synthetic C139", app_role: "EDITOR",
  } });
  expect(user.error).toBeNull();
  const uid = user.data.user!.id;
  await admin.from("profiles").update({ must_change_password: false }).eq("user_id", uid).throwOnError();
  expect((await editor.auth.signInWithPassword({ email, password })).error).toBeNull();
  const today = todayInVietnam();
  const ago = (days: number) => new Date(Date.parse(today) - days * 86_400_000).toISOString().slice(0, 10);
  const party = await editor.rpc("create_counterparty", { p_name: "Synthetic C139 " + username, p_notes: null }).throwOnError();
  const { data: id } = await editor.rpc("create_loan_v3", {
    p_counterparty_id: party.data, p_name: username, p_direction: "LENDING",
    p_original_principal_vnd: "1000000", p_disbursement_date: ago(12), p_term_days: null,
    p_interest_cycle_days: 30, p_initial_period_rate_percent: 3, p_interest_reminder_offset_days: 0,
    p_idempotency_key: randomUUID(), p_notes: null,
  }).throwOnError();
  await editor.rpc("restructure_loan_principal", {
    p_loan_id: id, p_effective_date: ago(5), p_principal_payment_vnd: "250000",
    p_expected_principal_before_vnd: "1000000", p_expected_interest_vnd: "7000", p_idempotency_key: randomUUID(),
  }).throwOnError();
  const rate = async () => (await editor.rpc("record_lifecycle_event_v4", {
    p_loan_id: id, p_event_type: "RATE_CHANGE", p_effective_date: ago(2),
    p_idempotency_key: randomUUID(), p_period_rate_percent: 6, p_reset_cycle: true,
  }).throwOnError()).data;
  await rate();
  await page.setViewportSize({width:375,height:812});
  await page.context().addCookies([{ name:"qlv_privacy_mode", value:"false", url:"http://127.0.0.1:3101" }]);
  await page.goto("/login");
  await page.getByLabel("Tên đăng nhập").fill(username);
  await page.getByLabel("Mật khẩu", {exact:true}).fill(password);
  await page.getByRole("button", {name:"Đăng nhập",exact:true}).click();
  await expect(page).toHaveURL(/dashboard/);
  const history = `/loans/${id}?tab=history`;
  await page.goto(history);
  const dialog = page.getByRole("dialog");
  const undoRate = page.getByRole("button",{name:/Hoàn tác Đổi lãi suất/});
  const undoPrincipal = page.getByRole("button",{name:/Hoàn tác Giảm gốc/});
  const preview = async (reason: string) => {
    await dialog.getByLabel("Lý do hoàn tác").fill(reason);
    await dialog.getByRole("button",{name:"Xem trước số dư"}).click();
  };
  const confirm = async () => {
    await dialog.getByRole("checkbox").check();
    await dialog.getByRole("button",{name:"Xác nhận hoàn tác"}).click();
  };
  await page.getByRole("button", {name:/Ẩn số tiền/}).click();
  await expect(undoRate).toHaveCount(0);
  await expect(undoPrincipal).toHaveCount(0);
  await page.getByRole("button", {name:"Hiển thị số tiền"}).click();
  await undoPrincipal.click();
  await preview("Blocked");
  await expect(dialog.getByText(/Hãy hoàn tác các giao dịch/)).toBeVisible();
  await page.keyboard.press("Escape");
  await undoRate.click();
  await preview("Rate correction");
  await expect(dialog.getByText(/Mốc mở kỳ lãi/)).toBeVisible();
  await expect(dialog.getByText(/4[.,]500/)).toBeVisible();
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await dialog.getByLabel("Lý do hoàn tác").fill("Updated reason");
  await expect(dialog.getByRole("checkbox")).toHaveCount(0);
  await preview("Rate correction");
  await confirm();
  await expect(undoRate).toHaveCount(0);
  await expect(page.getByText("Rate correction",{exact:true})).toBeVisible();
  await page.setViewportSize({width:1440,height:900});
  await undoPrincipal.click();
  await preview("Principal correction");
  await expect(dialog.getByText(/1[.,]000[.,]000/)).toBeVisible();
  await expect(dialog.getByText(/13[.,]000/)).toBeVisible();
  await confirm();
  await expect(page.getByText("Principal correction",{exact:true})).toBeVisible();
  await expect(undoPrincipal).toHaveCount(0);
  const calc = await editor.rpc("calculate_loan",{p_loan_id:id,p_as_of_date:today}).throwOnError();
  expect(calc.data).toMatchObject({principalOutstandingVnd:"1000000",interestBalanceVnd:"13000"});

  const target = await rate();
  const args = { p_loan_id: id, p_target: target, p_kind: "event", p_reason: "Concurrent", p_key: randomUUID() };
  const quote = await editor.rpc("undo_loan_history", args).throwOnError();
  const confirmation = { ...args, p_expected: quote.data.token };
  const retries = await Promise.all([1, 2].map(() => editor.rpc("undo_loan_history", confirmation).throwOnError()));
  expect(retries.map(r => r.data.confirmed)).toEqual([true, true]);
  const next = await rate();
  await page.reload();
  await undoRate.click();
  await preview("Viewer attempt");
  await dialog.getByRole("checkbox").check();
  await admin.from("profiles").update({role:"VIEWER"}).eq("user_id",uid).throwOnError();
  await dialog.getByRole("button",{name:"Xác nhận hoàn tác"}).click();
  await expect(dialog.getByText(/Tài khoản chỉ xem không thể hoàn tác/)).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading",{name:"Giao dịch và trạng thái"})).toBeVisible();
  await expect(undoRate).toHaveCount(0);
  const reversed = await editor.from("loan_lifecycle_event_reversals").select("event_id").eq("loan_id",id).throwOnError();
  expect(reversed.data).toHaveLength(2);
  expect(reversed.data!.filter(row => row.event_id === target)).toHaveLength(1);
  expect(reversed.data!.some(row => row.event_id === next)).toBe(false);
});
