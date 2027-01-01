import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { localSupabaseEnvironment } from "./helpers";

test("C131 portfolio, receipts, bank interest, privacy and competing returns", async ({page}) => {
  test.setTimeout(120_000);
  const local = localSupabaseEnvironment();
  const options = { auth: { persistSession: false, autoRefreshToken: false } };
  const admin = createClient(local.API_URL, local.SECRET_KEY || local.SERVICE_ROLE_KEY, options);
  const client = createClient(local.API_URL, local.PUBLISHABLE_KEY || local.ANON_KEY, options);
  const username = "c6_owner_e2e";
  const email = username+"@auth.local";
  let password = readFileSync("test/e2e/global-setup.ts","utf8").match(/password: "([^"]+)"/)![1];
  let signed = await client.auth.signInWithPassword({email,password});
  if (signed.error) {
    // business-flow changes the shared synthetic owner's initial password.
    password = readFileSync("test/e2e/business-flow.spec.ts","utf8").match(/Mật khẩu mới.*?fill\("([^"]+)"/)![1];
    signed = await client.auth.signInWithPassword({email,password});
  }
  expect(signed.error).toBeNull();
  const ownerId = signed.data.user!.id;
  expect((await admin.from("profiles").update({must_change_password:false}).eq("user_id",ownerId)).error).toBeNull();
  await page.setViewportSize({width:375,height:812});
  await page.context().addCookies([{name:"qlv_privacy_mode",value:"false",url:"http://127.0.0.1:3101"}]);
  await page.goto("/login");
  await page.getByLabel("Tên đăng nhập").fill(username);
  await page.getByLabel("Mật khẩu",{exact:true}).fill(password);
  await page.getByRole("button",{name:"Đăng nhập",exact:true}).click();
  await expect(page).toHaveURL(/dashboard/);
  await page.getByRole("link",{name:"Tài chính",exact:true}).click();
  const tabs = page.getByRole("navigation",{name:"Phân mục tài chính"});
  await expect(tabs.getByRole("link")).toHaveText(["Tín dụng","Thấu chi","Đầu tư","Chi phí"]);
  await expect(tabs.locator("[aria-current]")).toHaveText("Tín dụng");
  await page.getByRole("link",{name:"Đầu tư",exact:true}).click();
  await expect(tabs.locator("[aria-current]")).toHaveText("Đầu tư");
  await expect(page.getByLabel("Tên dự án")).toBeHidden();
  await page.locator(".investments .finance-action").first().click();
  await page.getByLabel("Tên dự án").fill("Dự án thử");
  await page.getByRole("button",{name:"Tạo dự án"}).click();
  const project = page.locator(".investments article");
  await project.locator(".inv-project").click();
  await project.locator(".finance-action").click();
  const kind = project.locator('[name="kind"]');
  async function record(type:string,value:string,expected:string) {
    await kind.selectOption(type);
    if (type==="receipt") await project.locator('[name="target"]').selectOption({index:1});
    await project.locator('[name="amount"],[name="rate"]').fill(value);
    await project.getByRole("button",{name:"Ghi giao dịch"}).click();
    await expect(project.locator(".inv-entry")).toContainText([expected]);
  }
  await record("fund","100000000","Góp vốn");
  await record("deposit_rate","3,65","3,65%/năm");
  await record("period","12000000","Lãi gửi giả định 10.000");
  await record("receipt","8000000","Nhận lợi nhuận");
  await record("borrow","10000000","Vay ngân hàng");
  await record("loan_rate","8,5","8,5%/năm");
  await record("repay","2000000","Trả gốc ngân hàng");
  await expect(project.locator("dl")).toContainText("8.000.000");
  await record("interest","500000","Trả lãi ngân hàng");
  await expect(project.locator("dl")).toContainText("7.500.000");
  await expect(project.locator("dl")).toContainText("4.000.000");
  for (const width of [320,390,1280]) {
    await page.setViewportSize({width,height:850});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  }
  await kind.selectOption("reverse");
  await project.locator('[name="target"]').selectOption({index:1});
  await project.locator('[name="note"]').fill("Nhập nhầm");
  await project.getByRole("button",{name:"Đảo giao dịch"}).click();
  await expect(project.locator("dl div").filter({hasText:"Lãi ròng thực nhận"})).toContainText("8.000.000");
  await expect(project.locator(".inv-entry")).toContainText(["Đã đảo"]);
  await page.goto("/investments");
  await expect(tabs.locator("[aria-current]")).toHaveText("Đầu tư");
  await expect(page.locator(".finance-balance")).toContainText("8.000.000");
  if (process.env.C155_SCREENSHOTS) {
    await page.setViewportSize({width:375,height:850});
    await expect(page.locator(".application-boot-loading,.initial-app-loading")).toHaveCount(0);
    await page.screenshot({path:"../../.cache/c155/investment-summary.png"});
  }
  await page.locator(".finance-extra > summary").press("Enter");
  await project.locator(".inv-project").press("Enter");
  await expect(project.locator("dl")).toBeVisible();
  const portfolio = page.locator(".investments > .ui-card").first();
  await expect(portfolio.locator(".inv-metrics")).toBeVisible();
  await expect(portfolio.locator("dl div")).toHaveCount(9);
  expect(await portfolio.locator("dl div").allTextContents()).toEqual(await project.locator("dl div").allTextContents());
  await page.context().addCookies([{name:"qlv_privacy_mode",value:"true",url:"http://127.0.0.1:3101"}]);
  await page.reload();
  await expect(page.getByText("Dự án thử")).toHaveCount(0);
  const {data} = await client.rpc("read_investments");
  const p = data.projects[0];
  const args = {p_project:p.id,p_day:p.entries[0].day,p_kind:"return",p_amount:"70000000"};
  const results = await Promise.all([1,2].map(()=>client.rpc("record_investment",{...args,p_id:randomUUID()})));
  expect(results.filter(r=>!r.error)).toHaveLength(1);
  expect(results.find(r=>r.error)?.error?.message).toBe("negative_balance");
});

test("C144 owner records a loss and a zero period without generating receivables", async ({page,request}) => {
  const secret = "test-only-investment-sync-secret-c144";
  const url = "/api/google-sync/investments";
  const headers = {"x-investment-sync-secret": secret};
  expect((await request.get(url)).status()).toBe(401);
  expect((await request.get(url, {headers:{"x-investment-sync-secret":"e2e-sync-secret"}})).status()).toBe(401);
  expect((await request.get("/api/google-sync/export", {headers:{"x-sync-secret":secret}})).status()).toBe(401);
  const initial = await request.get(url,{headers});
  expect(initial.status()).toBe(200);
  const {sourceVersion} = await initial.json();
  const unchanged = await request.get(url+"?cursor="+encodeURIComponent(sourceVersion),{headers});
  expect(await unchanged.json()).toEqual({scope:"investments",schemaVersion:4,sourceVersion,unchanged:true});
  await page.setViewportSize({width:375,height:812});
  await page.context().addCookies([{name:"qlv_privacy_mode",value:"false",url:"http://127.0.0.1:3101"}]);
  await page.goto("/login");
  await page.getByLabel("Tên đăng nhập").fill("c6_owner_e2e");
  const passwords = ["global-setup.ts","business-flow.spec.ts"].map((file,i) =>
    readFileSync("test/e2e/"+file,"utf8").match(i ? /Mật khẩu mới.*?fill\("([^"]+)"/ : /password: "([^"]+)"/)![1]);
  // The suite changes the shared synthetic password. Check its current state via local Auth.
  const local=localSupabaseEnvironment();
  const client=createClient(local.API_URL,local.PUBLISHABLE_KEY||local.ANON_KEY,
    {auth:{persistSession:false,autoRefreshToken:false}});
  const signed=await client.auth.signInWithPassword({email:"c6_owner_e2e@auth.local",password:passwords[0]});
  await page.getByLabel("Mật khẩu",{exact:true}).fill(passwords[signed.error ? 1 : 0]);
  await page.getByRole("button",{name:"Đăng nhập",exact:true}).click();
  await expect(page).toHaveURL(/dashboard/);
  await page.goto("/investments");
  for (const outcome of ["loss","even"]) {
    const title="C144 sample "+outcome;
    await page.locator(".investments .finance-action").first().click();
    await page.getByLabel("Tên dự án").fill(title);
    await page.getByRole("button",{name:"Tạo dự án"}).click();
    const project=page.locator(".investments article").filter({hasText:title});
    await project.locator(".inv-project").click();
    await project.locator(".finance-action").click();
    await project.locator('[name="kind"]').selectOption("period");
    await project.locator('[name="outcome"]').selectOption(outcome);
    if (outcome==="loss") await project.locator('[name="amount"]').fill("25000");
    else await expect(project.locator('[name="amount"]')).toHaveCount(0);
    await project.getByRole("button",{name:"Ghi giao dịch"}).click();
    await expect(project.locator(".inv-entry")).toContainText(outcome==="loss" ? "Kỳ lỗ" : "Kỳ hòa vốn");
    if (outcome==="loss") await expect(project.locator(".inv-entry")).toContainText("-25.000");
    await project.locator('[name="kind"]').selectOption("receipt");
    await expect(project.getByRole("button",{name:"Ghi giao dịch"})).toBeDisabled();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  }
  const next=await request.get(url+"?cursor="+encodeURIComponent(sourceVersion),{headers});
  expect(next.headers()["cache-control"]).toContain("no-store");
  const payload=await next.json();
  expect(payload.sourceVersion).not.toBe(sourceVersion);
  expect(payload.tables.entries).toEqual(expect.arrayContaining([
    expect.objectContaining({kind:"period",amount:"-25000",project_name:"C144 sample loss"}),
    expect.objectContaining({kind:"period",amount:"0",project_name:"C144 sample even"}),
  ]));
  const credit=await request.get("/api/google-sync/export",{headers:{"x-sync-secret":"e2e-sync-secret"}});
  expect(await credit.text()).not.toContain("C144 sample");
});
