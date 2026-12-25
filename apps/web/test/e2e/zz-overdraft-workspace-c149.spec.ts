import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import globalSetup from "./global-setup";
import { localSupabaseEnvironment, resetLocalDatabase } from "./helpers";

test("C149 mobile and desktop journals, stale review, reversals and read-only conversion", async ({ page }) => {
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
  const bank = (await owner.rpc("create_counterparty",{ p_name:"Bank C149",p_notes:null }).throwOnError()).data;
  const loan = (await owner.rpc("create_loan_v3", {
    p_counterparty_id: bank, p_name:"Khoản mẫu C149", p_direction:"BORROWING", p_original_principal_vnd:1500000,
    p_disbursement_date:"2025-01-02",p_term_days:null,p_interest_cycle_days:30,p_initial_period_rate_percent:3,
    p_interest_reminder_offset_days:0,p_idempotency_key:"c149-old",p_notes:null,
  }).throwOnError()).data;
  await owner.rpc("record_financial_transaction", {
    p_loan_id:loan, p_type:"INTEREST_PAYMENT", p_transaction_date:"2025-01-22",
    p_amount_vnd:"3000",p_idempotency_key:randomUUID(),p_note:"Chờ kiểm tra",
  }).throwOnError();
  const snapshot = async () => (await owner.rpc("overdraft_workspace").throwOnError()).data;

  await page.context().addCookies([{ name:"qlv_privacy_mode",value:"true",url:"http://127.0.0.1:3101" }]);
  await page.setViewportSize({width:375,height:812});
  await page.goto("/login");
  await page.getByLabel("Tên đăng nhập").fill("c6_owner_e2e");
  await page.getByLabel("Mật khẩu", { exact: true }).fill("OwnerE2eTemp123");
  const button = (name: string) => page.getByRole("button",{name,exact:true});
  await button("Đăng nhập").click();
  await expect(page).toHaveURL(/dashboard/);
  await page.getByRole("link",{name:"Tài chính",exact:true}).click();
  await page.locator(".finance-tabs").getByRole("link",{name:"Thấu chi"}).press("Enter");
  await expect(page).toHaveURL(/overdrafts/);
  const book = page.locator(".od-book");
  await expect(book).toHaveCount(0);
  await button("Hiển thị số tiền").click();
  await book.locator(".finance-action").click();
  const field = (name: string) => book.locator('[name="'+name+'"]:visible');
  const fill = async (name: string, value: string) => field(name).fill(value);
  const check = () => button("Kiểm tra trước khi ghi").click();
  const save = () => button("Xác nhận ghi sổ").click();
  const post = async () => {
    await check();
    await save();
    await expect(book.locator(".od-review")).toHaveCount(0);
  };
  const fits = async (width: number) => {
    await page.setViewportSize({width,height:850});
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    if (process.env.C149_SCREENSHOTS) await page.screenshot({path:"../../.cache/c149/"+width+".png",fullPage:true});
  };
  await field("bank").selectOption(bank);
  await field("product").selectOption("SHOPCASH");
  await field("basis").selectOption("365");
  for (const [key,value] of Object.entries({grace:"3",day:"2025-01-01",amount:"4000000",rate:"12,5"})) await fill(key,value);
  await post();
  await expect(page).toHaveURL(/account=/);
  await expect(book).toContainText("4.000.000");
  await expect(field("day")).toHaveCount(0);
  await book.locator(".finance-action").click();
  await fill("day","2025-01-02");
  await fill("amount","1500000");
  await check();
  await save();
  await expect(book.getByRole("alert")).toContainText("tránh ghi trùng");
  await button("Chỉnh sửa").click();
  await fill("amount","2000000");
  await fill("day","2025-01-03");
  await check();
  const facility = (await snapshot()).selected;
  const config = {p_id:randomUUID(),p_facility:facility,p_version:"1:0",
    p_input:{kind:"CONFIG",day:"2025-01-01",noticeDay:"22"}};
  await Promise.all([1,2].map(() => owner.rpc("post_overdraft_ui",config).throwOnError()));
  await save();
  await expect(book.getByRole("alert")).toContainText("Sổ đã thay đổi");
  expect((await snapshot()).version).toBe("1:1");
  await button("Tải lại sổ").click();
  await expect(book).toContainText("Báo nợ ngày 22");
  await book.locator(".finance-action").click();
  await fill("amount","2000000");
  await fill("day","2025-01-03");
  await post();
  await expect(book).toContainText("2.000.000");
  await field("kind").selectOption("STATEMENT");
  for (const [key,value] of Object.entries({day:"2025-01-03",through:"2025-01-22",month:"2025-01",total:"12345"})) await fill(key,value);
  await post();
  for (const kind of ["MONTH_END","AUTO_PAYMENT"]) {
    await field("kind").selectOption(kind);
    await fill("day","2025-01-22");
    await fill("amount","12345");
    await fill("reference",kind+"-1");
    await post();
  }
  await book.locator("details.od-line summary").click();
  await expect(book.getByText("Khớp sao kê")).toBeVisible();
  expect((await snapshot()).billing.unpaidVnd).toBe("0");
  await field("kind").selectOption("REVERSE");
  await field("target").selectOption({index:1});
  await fill("note","Sửa dòng mẫu");
  await post();
  await expect(book).toContainText("Đã đảo");
  expect((await snapshot()).billing.unpaidVnd).toBe("12345");
  await fits(375);
  await fits(1440);
  await page.evaluate(() => window.scrollTo(0,0));
  await expect(book.getByRole("status")).toContainText("Đã ghi sổ");
  const before = await snapshot();
  await expect(book).not.toContainText("Khoản mẫu C149");
  await book.getByRole("link",{name:"Quản lý hạn mức"}).click();
  await book.getByRole("link",{name:/Khoản mẫu C149/}).click();
  await expect(book).toContainText("Chỉ đọc");
  await expect(book.locator("form")).toHaveCount(0);
  await expect(book).toContainText("1.500.000");
  await expect(book).toContainText("Chờ xác minh 1");
  await book.getByRole("combobox").selectOption("undo");
  await expect(book).toContainText("Đề xuất đảo 1");
  await button("Ẩn số tiền (Chế độ riêng tư)").click();
  await expect(page.locator("body")).not.toContainText("1.500.000");
  await expect(book).toHaveCount(0);
  await button("Hiển thị số tiền").click();
  expect(await snapshot()).toEqual(before);
  const competing = await Promise.all([1,2].map(() => owner.rpc("post_overdraft_ui", {
    p_id:randomUUID(), p_facility:facility, p_version:before.version,
    p_input:{kind:"REPAY",day:"2025-02-01",amount:"125000"},
  })));
  expect(competing.filter(result => !result.error)).toHaveLength(1);
  expect(competing.find(result => result.error)?.error?.code).toBe("PT409");
  expect((await snapshot()).outstandingVnd).toBe("1875000");
  await owner.rpc("post_overdraft_ui", {
    p_id:randomUUID(), p_facility:null, p_version:before.openVersion,
    p_input:{kind:"OPEN",bank,product:"MYCASH",amount:"3500000",rate:"18.2",day:"2025-01-01",grace:"0",basis:"360"},
  }).throwOnError();
  await page.goto("/overdrafts");
  await book.getByRole("link",{name:/MyCash/}).click();
  await expect(book.getByRole("heading",{name:"MyCash"})).toBeVisible();
  await book.locator(".finance-action").click();
  await expect(field("kind")).toBeVisible();
  await expect(book).toContainText("3.500.000");
  await expect(book).not.toContainText("12.345");
  await expect(book).toContainText("1.875.000");
  await admin.from("profiles").update({role:"VIEWER",must_change_password:false})
    .eq("username","c13_editor_e2e").throwOnError();
  await page.context().clearCookies();
  await page.context().addCookies([{name:"qlv_privacy_mode",value:"false",url:"http://127.0.0.1:3101"}]);
  await page.goto("/login");
  await page.getByLabel("Tên đăng nhập").fill("c13_editor_e2e");
  await page.getByLabel("Mật khẩu", { exact:true }).fill("EditorE2eTemp123");
  await button("Đăng nhập").click();
  await expect(page).toHaveURL(/dashboard/);
  await page.goto("/overdrafts");
  await expect(book).toContainText("ShopCash");
  await expect(book.locator("form")).toHaveCount(0);
  await expect(book).not.toContainText("Khoản mẫu C149");
  await page.goto("/overdrafts?loan="+loan);
  await expect(page.getByText(/Không thể mở sổ/)).toBeVisible();
});
