import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import globalSetup from "./global-setup";
import { localSupabaseEnvironment, resetLocalDatabase } from "./helpers";

test("C151A owner review, transfer, undo and concurrent confirmations", async ({ page }) => {
  test.setTimeout(300000);
  if (process.env.E2E_DATABASE_PREPARED === "true") resetLocalDatabase();
  await globalSetup();
  const local = localSupabaseEnvironment();
  const options = { auth: { persistSession: false, autoRefreshToken: false } };
  const admin = createClient(local.API_URL, local.SECRET_KEY || local.SERVICE_ROLE_KEY, options);
  await admin.from("profiles").update({ must_change_password: false })
    .eq("username","c6_owner_e2e").throwOnError();
  const owner = createClient(local.API_URL, local.PUBLISHABLE_KEY || local.ANON_KEY, options);
  const { error } = await owner.auth.signInWithPassword({ email: "c6_owner_e2e@auth.local", password: "OwnerE2eTemp123" });
  expect(error).toBeNull();
  const bank = (await owner.rpc("create_counterparty",{ p_name:"Bank C151A",p_notes:null }).throwOnError()).data;
  const loan = (await owner.rpc("create_loan_v3", {
    p_counterparty_id: bank, p_name:"Khoản mẫu C151A", p_direction:"BORROWING", p_original_principal_vnd:1500000,
    p_disbursement_date:"2025-01-08",p_term_days:null,p_interest_cycle_days:30,p_initial_period_rate_percent:3,
    p_interest_reminder_offset_days:0,p_idempotency_key:"c151a-old",p_notes:null,
  }).throwOnError()).data;
  const facility = randomUUID();
  await owner.rpc("post_overdraft_ui", {
    p_id:facility, p_facility:null, p_version:"0",
    p_input:{kind:"OPEN",bank,product:"SHOPCASH",amount:"2500000",rate:"12",day:"2025-01-01",grace:"7",basis:"365"},
  }).throwOnError();
  await owner.rpc("post_overdraft_ui", {
    p_id:randomUUID(),p_facility:facility,p_version:"1:0",p_input:{kind:"CONFIG",day:"2025-01-01",noticeDay:"18"},
  }).throwOnError();
  const snapshot = async () => (await owner.rpc("overdraft_workspace").throwOnError()).data;
  await page.context().addCookies([{ name:"qlv_privacy_mode",value:"false",url:"http://127.0.0.1:3101" }]);
  await page.setViewportSize({width:375,height:812});
  await page.goto("/login");
  await page.getByLabel("Tên đăng nhập").fill("c6_owner_e2e");
  await page.getByLabel("Mật khẩu", { exact: true }).fill("OwnerE2eTemp123");
  const button = (name: string) => page.getByRole("button",{name,exact:true});
  await button("Đăng nhập").click();
  await expect(page).toHaveURL(/dashboard/);
  await page.goto("/overdrafts?account=" + facility + "&loan=" + loan);
  const book = page.locator(".od-book");
  await book.locator('[name="drawDay"]').fill("2025-01-01");
  await button("Xem trước chuyển gốc").click();
  await expect(book).toContainText("Tính lãi từ 08/01/2025");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await button("Xác nhận chuyển gốc").click();
  expect((await snapshot()).outstandingVnd).toBe("0");
  await book.getByRole("checkbox").check();
  await button("Xác nhận chuyển gốc").click();
  await expect(page).not.toHaveURL(/loan=/);
  await expect(book.locator(".finance-balance")).toContainText("1.500.000");
  await expect(book).not.toContainText(/Khoản mẫu C151A|Đã chuyển từ|Chuyển từ khoản đi vay|Lịch sử sổ cũ/);
  if (process.env.C155_SCREENSHOTS) {
    await page.evaluate(() => window.scrollTo(0,0));
    await page.screenshot({path:"../../.cache/c155/overdraft-summary.png"});
  }
  await book.locator(".finance-extra > summary").click();
  await expect(book).toContainText("đến hết 07/01/2025");
  expect((await snapshot()).outstandingVnd).toBe("1500000");
  await page.setViewportSize({width:1440,height:900});
  await book.getByRole("link",{name:"Quản lý hạn mức"}).click();
  await button("Xem trước hoàn tác").click();
  await expect(book).toContainText("Sổ cũ sẽ tính lãi lại");
  await book.getByRole("checkbox").check();
  await button("Xác nhận hoàn tác").click();
  await expect(page).not.toHaveURL(/manage=/);
  await book.getByRole("link",{name:"Quản lý hạn mức"}).click();
  await expect(book.getByRole("link",{name:/Khoản mẫu C151A/})).toBeVisible();
  expect((await snapshot()).outstandingVnd).toBe("0");

  const args = { p_loan:loan,p_facility:facility,p_day:"2025-01-01" };
  const requests = await Promise.all([randomUUID(),randomUUID()].map(async p_id => {
    const result = await owner.rpc("transfer_overdraft",{ ...args,p_id }).throwOnError();
    return { ...args,p_id,p_version:result.data.version };
  }));
  const race = await Promise.all(requests.map(input => owner.rpc("transfer_overdraft",input)));
  expect(race.filter(r => !r.error)).toHaveLength(1);
  expect(race.find(r => r.error)?.error?.code).toBe("PT409");
  const winner = requests[race.findIndex(r => !r.error)];
  await Promise.all([1,2].map(() => owner.rpc("transfer_overdraft",winner).throwOnError()));
  const final = await snapshot();
  expect(final.outstandingVnd).toBe("1500000");
  expect(final.version).toBe("4:1");
  expect(final.transfer.id).toBe(winner.p_id);
});
