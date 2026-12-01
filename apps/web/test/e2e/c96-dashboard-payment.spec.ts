import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { localSupabaseEnvironment, resetLocalDatabase } from "./helpers";
import globalSetup from "./global-setup";
import { todayInVietnam, formatVnd } from "../../src/lib/business/format";
import { normalizeVnd } from "../../src/lib/business/vnd.mjs";
import { dashboardReminderWindow } from "../../src/lib/business/dashboard-period";

const base = "http://127.0.0.1:3101";
const password = readFileSync(resolve(process.cwd(), "test/e2e/global-setup.ts"), "utf8").match(/password: "([^"]+)"/)![1];
const out = resolve(process.cwd(), "../../.cache/c96/after");
const observations: unknown[] = [];
let lending = "", borrowing = "", overdue = "", viewerId = "";
const local = localSupabaseEnvironment();
const admin = createClient(local.API_URL, local.SECRET_KEY || local.SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const owner = createClient(local.API_URL, local.PUBLISHABLE_KEY || local.ANON_KEY, { auth: { persistSession: false } });
const today = todayInVietnam();
const disbursementDaysAgo = today === dashboardReminderWindow(today).end ? 29 : 28;
function daysBefore(days: number) { const date = new Date(today + "T00:00:00Z"); date.setUTCDate(date.getUTCDate() - days); return date.toISOString().slice(0, 10); }

test.beforeAll(async () => {
  test.setTimeout(300000);
  if (process.env.E2E_DATABASE_PREPARED === "true") resetLocalDatabase();
  await globalSetup(); expect(new URL(local.API_URL).port).toBe(process.env.CI === "true" ? "54321" : "55321");
  const signed = await owner.auth.signInWithPassword({ email: "c6_owner_e2e@auth.local", password }); expect(signed.error).toBeNull();
  expect((await admin.from("profiles").update({ must_change_password: false }).eq("user_id", signed.data.user!.id)).error).toBeNull();
  const cp = await owner.rpc("create_counterparty", { p_name: "C92 Minh An", p_notes: "Dữ liệu giả C96" }); expect(cp.error).toBeNull();
  for (const [name, direction, term] of [["C92 Vốn kinh doanh Minh An", "LENDING", null], ["C96 Khoản đi vay giả", "BORROWING", null], ["C96 Gốc quá hạn giả", "LENDING", 10]] as const) {
    // Close tomorrow (or today at month end), keeping this task in the month and the next cycle outside it.
    // A period ending today on the first day of a 31-day month would leave another task after overpayment.
    const loan = await owner.rpc("create_loan_v3", { p_counterparty_id: cp.data, p_name: name, p_direction: direction, p_original_principal_vnd: "1284500000", p_disbursement_date: daysBefore(disbursementDaysAgo), p_term_days: term, p_interest_cycle_days: 30, p_initial_period_rate_percent: 3, p_interest_reminder_offset_days: 0, p_idempotency_key: randomUUID(), p_notes: "Dữ liệu giả" }); expect(loan.error).toBeNull();
    if (term) overdue = loan.data; else if (direction === "LENDING") lending = loan.data; else borrowing = loan.data;
  }
  const viewer = await admin.auth.admin.createUser({ email: "c96_viewer@auth.local", password, email_confirm: true, user_metadata: { provisioned_by_app: "true", username: "c96_viewer", display_name: "C96 Chỉ xem giả", app_role: "VIEWER" } }); expect(viewer.error).toBeNull(); viewerId = viewer.data.user!.id;
  expect((await admin.from("profiles").update({ must_change_password: false }).eq("user_id", viewerId)).error).toBeNull();
  mkdirSync(out, { recursive: true });
});
test.afterAll(() => writeFileSync(resolve(out, "evidence.json"), JSON.stringify({ method: "Actual production Chromium, guarded local C20-test; no remote writes; viewport emulation only", observations }, null, 2)));
async function login(page: Page, username = "c6_owner_e2e", privacy = false) {
  await page.context().clearCookies();
  await page.context().addCookies([{ name: "qlv_privacy_mode", value: String(privacy), url: base }, { name: "qlv_theme", value: "system", url: base }]); await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/login"); await page.getByLabel("Tên đăng nhập").fill(username); await page.getByLabel("Mật khẩu", { exact: true }).fill(password); await page.getByRole("button", { name: "Đăng nhập", exact: true }).click(); await expect(page).toHaveURL(/dashboard/);
}
function task(page: Page, id = lending) { return page.locator(`.attention-card a[href="/loans/${id}?transaction=interest"]`); }
function sheet(page: Page) { return page.getByRole("dialog", { name: "Ghi giao dịch", exact: true }); }
async function open(page: Page, id = lending) { await task(page, id).click(); const dialog = sheet(page); await expect(dialog).toBeVisible(); await expect(dialog.getByRole("button", { name: "Ghi nhận", exact: true })).toBeEnabled(); return dialog; }
async function discard(page: Page) { page.once("dialog", d => d.accept()); await sheet(page).getByRole("button", { name: "Hủy", exact: true }).click(); await expect(sheet(page)).toBeHidden(); }

test("C96 one click, zero route transitions, authoritative context and A geometry", async ({ page }) => {
  test.setTimeout(180000); await login(page); let gets = 0, posts = 0; const errors: string[] = [];
  page.on("request", r => { if (r.url().includes("/payment-context?")) gets++; if (r.method() === "POST" && r.headers()["next-action"]) posts++; }); page.on("pageerror", e => errors.push(e.message));
  for (const colorScheme of ["light", "dark"] as const) for (const [width, height] of [[375,900],[390,900],[768,900],[1024,900],[1280,900],[1440,900],[320,900],[375,420],[375,812]]) {
    await page.emulateMedia({ colorScheme }); await page.context().addCookies([{ name: "qlv_theme", value: colorScheme, url: base }]); await page.setViewportSize({ width, height }); await page.goto("/dashboard"); await expect(task(page)).toBeVisible(); await expect(page.locator(".application-boot-loading")).toBeHidden(); await expect(page.locator(".attention-card")).not.toContainText("Gốc quá hạn và lịch nhắc"); const before = gets;
    if (width >= 375) {
      const taskHeader = task(page).locator(".due-header-row");
      const taskHeading = taskHeader.locator(".due-heading");
      await expect(taskHeading.locator(":scope > :first-child")).toHaveClass(/due-counterparty/);
      await expect(taskHeading.locator(":scope > :nth-child(2)")).toHaveText("•");
      await expect(taskHeader.locator(":scope > .due-direction")).toHaveText("Cho vay");
      await expect(taskHeading.locator(".due-principal")).toContainText("₫");
      expect(await taskHeading.evaluate(heading => { const boxes = [...heading.children].map(child => child.getBoundingClientRect()); return Math.max(...boxes.map(box => box.top)) < Math.min(...boxes.map(box => box.bottom)); })).toBe(true);
      expect(await taskHeader.evaluate(header => { const element = header.querySelector<HTMLElement>(":scope > .due-direction")!, tag = element.getBoundingClientRect(), box = header.getBoundingClientRect(); return tag.top < box.top + tag.height && tag.right > box.right - 2 && Number.parseFloat(getComputedStyle(element).fontSize) >= 12; })).toBe(true);
    }
    if (width === 375 && height === 900 && colorScheme === "light") await page.screenshot({ path: resolve(out, "dashboard-task-375-light.png"), animations: "disabled" });
    expect(await sheet(page).count()).toBe(0); await expect(page.locator('input[name="idempotencyKey"]')).toHaveCount(0);
    const initialJs = await page.evaluate(() => performance.getEntriesByType("resource").filter(e => (e as PerformanceResourceTiming).initiatorType === "script").map(e => { const r = e as PerformanceResourceTiming; return { name: r.name.split("/").pop(), decoded: r.decodedBodySize, encoded: r.encodedBodySize }; }));
    const began = Date.now(); const dialog = await open(page); const elapsedMs = Date.now() - began; const initialScroll = await dialog.locator(".payment-fields").evaluate(e => e.scrollTop); expect(new URL(page.url()).pathname).toBe("/dashboard"); expect(gets - before).toBe(1);
    const snapshot = await owner.rpc("calculate_loan", { p_loan_id: lending, p_as_of_date: today }); expect(snapshot.error).toBeNull();
    await expect(dialog.locator(".payment-context-heading")).toContainText("C92 Minh An"); await expect(dialog.locator(".payment-context-heading .due-direction")).toHaveText("Cho vay"); await expect(dialog).not.toContainText("C92 Vốn kinh doanh Minh An"); await expect(dialog).not.toContainText("Có thể ghi một phần"); await expect(dialog.locator("dd").first()).toContainText(formatVnd(snapshot.data.principalOutstandingVnd).replace(/\s/g," "));
    await expect(dialog.locator(".dashboard-payment-context .field-hint")).toHaveText(/^Tính đến \d{2}\/\d{2}\/\d{4}$/);
    expect(normalizeVnd(await dialog.getByLabel("Số tiền (VND)", { exact: true }).inputValue())).toBe(snapshot.data.interestBalanceVnd);
    const geometry = await dialog.evaluate(e => { const box = e.getBoundingClientRect(), h = e.querySelector(".dialog-heading")!.getBoundingClientRect(), f = e.querySelector(".dialog-actions")!.getBoundingClientRect(); return { x: box.x, y: box.y, width: box.width, height: box.height, right: innerWidth-box.right, bottom: innerHeight-box.bottom, header: h.y, footer: f.bottom, overflow: document.documentElement.scrollWidth > innerWidth }; });
    expect(geometry.overflow).toBe(false); expect(geometry.width).toBe(width < 1024 ? width - 24 : 480); expect(geometry.right).toBe(width < 1024 ? 12 : 16); expect(geometry.bottom).toBe(width < 1024 ? 12 : 16); expect(geometry.y).toBeGreaterThanOrEqual(width < 1024 ? 12 : 16); expect(geometry.footer).toBeLessThanOrEqual(height - 12);
    const initialHeader = geometry.header, initialFooter = geometry.footer; await dialog.locator(".payment-fields").evaluate(e => { e.scrollTop = e.scrollHeight; }); const afterScroll = await dialog.evaluate(e => ({ header: e.querySelector(".dialog-heading")!.getBoundingClientRect().y, footer: e.querySelector(".dialog-actions")!.getBoundingClientRect().bottom })); expect(afterScroll.header).toBe(initialHeader); expect(afterScroll.footer).toBe(initialFooter);
    await dialog.getByRole("button", { name: "Ghi nhận", exact: true }).focus(); await page.keyboard.press("Tab"); await expect(dialog.getByRole("button", { name: "Đóng ghi giao dịch", exact: true })).toBeFocused();
    const openedJs = await page.evaluate(() => performance.getEntriesByType("resource").filter(e => (e as PerformanceResourceTiming).initiatorType === "script").map(e => { const r = e as PerformanceResourceTiming; return { name: r.name.split("/").pop(), decoded: r.decodedBodySize, encoded: r.encodedBodySize }; }));
    let preparedScroll = initialScroll; if (width === 375 && height === 812) { expect(initialScroll).toBe(0); await dialog.getByLabel("Số tiền (VND)", { exact: true }).fill(""); preparedScroll = await dialog.locator(".payment-fields").evaluate(e => e.scrollTop); }
    observations.push({ task: "matrix", colorScheme, width, height, clicks: 1, routeTransitions: 0, selectedGets: gets-before, initialJs, openedJs, elapsedMs, geometry, initialScroll, preparedScroll });
    if ([375,1280].includes(width) && height === 900) { await page.evaluate(() => document.fonts.ready); await dialog.locator(".payment-fields").evaluate(e => { e.scrollTop = 0; }); await page.screenshot({ path: resolve(out, `drawer-${width}-${colorScheme}.png`), animations: "disabled" }); }
    if (width === 375 && height === 812) page.once("dialog", d => d.accept());
    await dialog.getByRole("button", { name: "Hủy", exact: true }).click(); await expect(dialog).toBeHidden(); await expect(task(page)).toBeFocused();
  }
  expect(posts).toBe(0); expect(errors).toEqual([]); const dialog = await open(page, borrowing); await expect(dialog.locator(".payment-context-heading .due-direction")).toHaveText("Đi vay"); await expect(dialog).not.toContainText("C96 Khoản đi vay giả"); await dialog.getByRole("button", { name: "Hủy", exact: true }).click(); await expect(dialog).toBeHidden();
  await page.locator(`.attention-card a[href="/loans/${overdue}"]`).click(); await expect(page).toHaveURL(new RegExp(`/loans/${overdue}$`)); await expect(sheet(page)).toBeHidden(); await page.goto(`/loans/${lending}?transaction=interest`); await expect(sheet(page)).toBeVisible(); await expect(sheet(page).getByLabel("Loại tiền")).toHaveValue("INTEREST_PAYMENT");
});

test("C96 dirty dismiss and Back/Forward retain or discard exactly once", async ({ page }) => {
  test.setTimeout(90000); await login(page); await page.setViewportSize({ width: 375, height: 900 }); const dialog = await open(page); const amount = dialog.getByLabel("Số tiền (VND)", { exact: true }); await amount.fill("1234567"); await dialog.getByLabel("Ghi chú").fill("Bản nháp giả"); const key = await dialog.locator("input[name=idempotencyKey]").inputValue(); const url = page.url(); let prompts = 0;
  const deny = async (d: import("@playwright/test").Dialog) => { prompts++; await d.dismiss(); }; page.on("dialog", deny);
  for (const method of ["escape", "cancel", "backdrop", "drag", "back"] as const) {
    if (method === "escape") await page.keyboard.press("Escape"); else if (method === "cancel") await dialog.getByRole("button", { name: "Hủy", exact: true }).click(); else if (method === "backdrop") await page.mouse.click(1,1); else if (method === "drag") { const b = await dialog.locator(".ui-sheet-grabber").boundingBox(); expect(b).not.toBeNull(); await page.mouse.move(b!.x+b!.width/2,b!.y+12); await page.mouse.down(); await page.mouse.move(b!.x+b!.width/2,b!.y+130,{steps:8}); await page.mouse.up(); } else await page.evaluate(() => history.back());
    await expect(dialog).toBeVisible(); await expect(page).toHaveURL(url); await expect(amount).toHaveValue("1.234.567"); await expect(dialog.getByLabel("Ghi chú")).toHaveValue("Bản nháp giả");
  }
  expect(prompts).toBe(5); page.off("dialog", deny); page.once("dialog", async d => { prompts++; await d.accept(); }); await page.evaluate(() => history.back()); await expect(dialog).toBeHidden(); expect(prompts).toBe(6); await expect(task(page)).toBeFocused();
  await page.evaluate(() => history.forward()); await expect(dialog).toBeVisible(); await expect(dialog.getByRole("button", { name: "Ghi nhận", exact: true })).toBeEnabled(); await expect(dialog.getByLabel("Ghi chú")).toHaveValue(""); expect(await dialog.locator("input[name=idempotencyKey]").inputValue()).not.toBe(key); expect(await amount.inputValue()).not.toBe("1.234.567");
  await dialog.getByLabel("Ghi chú").fill("Hủy mới"); page.once("dialog", async d => { prompts++; await d.accept(); }); await dialog.getByRole("button", { name: "Hủy", exact: true }).click(); await expect(dialog).toBeHidden(); expect(prompts).toBe(7); observations.push({ task:"draft/history", rejected:5, prompts, acceptedBackAndCancelOnce:true, forwardFreshKey:true });
});

test("C96 abort, stale date, transport error and retry keep the selected draft", async ({ page }) => {
  test.setTimeout(90000); await login(page);
  let release!: () => void, finished!: () => void; const held = new Promise<void>(r => { release = r; }), done = new Promise<void>(r => { finished = r; }); let entered = false;
  await page.route("**/payment-context?*", async route => { if (!entered) { entered = true; await held; try { await route.continue(); } catch { /* browser cancelled the selected request */ } finally { finished(); } } else await route.continue(); });
  await task(page).click(); const dialog = sheet(page); await expect(dialog).toBeVisible(); await expect.poll(() => entered).toBe(true); await dialog.getByRole("button", { name:"Hủy",exact:true }).click(); await expect(dialog).toBeHidden(); await open(page, borrowing); await expect(dialog.locator(".payment-context-heading .due-direction")).toHaveText("Đi vay"); release(); await done; await page.unroute("**/payment-context?*"); await expect(dialog.locator("input[name=loanId]")).toHaveValue(borrowing); await dialog.getByRole("button",{name:"Hủy",exact:true}).click(); await expect(dialog).toBeHidden();
  await open(page); const amount=dialog.getByLabel("Số tiền (VND)",{exact:true}); await amount.fill("1234567"); await dialog.getByLabel("Ghi chú").fill("Giữ khi đổi ngày");
  let releaseDate!:()=>void, finishedDate!:()=>void; const heldDate=new Promise<void>(r=>{releaseDate=r}),doneDate=new Promise<void>(r=>{finishedDate=r}); const oldDate=daysBefore(1),newDate=daysBefore(2); let dateEntered=false;
  await page.route("**/payment-context?*",async route=>{if(new URL(route.request().url()).searchParams.get("date")===oldDate){dateEntered=true;await heldDate;try{await route.continue();}catch{/* cancelled */}finally{finishedDate();}}else await route.continue();});
  await dialog.getByLabel("Ngày thanh toán").fill(oldDate); await expect.poll(()=>dateEntered).toBe(true); await expect(dialog.getByRole("button",{name:"Ghi nhận",exact:true})).toBeDisabled(); await expect(dialog.locator("dd")).toHaveCount(0); await dialog.getByLabel("Ngày thanh toán").fill(newDate); await expect(dialog.getByRole("button",{name:"Ghi nhận",exact:true})).toBeEnabled(); const balanceText=await dialog.locator("dd").last().innerText(); releaseDate(); await doneDate; await page.unroute("**/payment-context?*"); await expect(dialog.locator("dd").last()).toHaveText(balanceText); await expect(amount).toHaveValue("1.234.567"); await expect(dialog.getByLabel("Ghi chú")).toHaveValue("Giữ khi đổi ngày");
  const snapshot=await owner.rpc("calculate_loan",{p_loan_id:lending,p_as_of_date:newDate}); expect(snapshot.error).toBeNull(); await dialog.getByRole("button",{name:"Theo số còn lại",exact:true}).click(); expect(normalizeVnd(await amount.inputValue())).toBe(snapshot.data.interestBalanceVnd); await expect(amount).toBeFocused();
  let fail=true; await page.route("**/payment-context?*",async route=>{if(fail){fail=false;await route.abort("failed");}else await route.continue();}); await dialog.getByLabel("Ngày thanh toán").fill(today); await expect(dialog.getByRole("button",{name:"Thử lại",exact:true})).toBeVisible(); await expect(dialog.getByRole("button",{name:"Ghi nhận",exact:true})).toBeDisabled(); const preserved=await amount.inputValue(); await dialog.getByRole("button",{name:"Thử lại",exact:true}).click(); await expect(dialog.getByRole("button",{name:"Ghi nhận",exact:true})).toBeEnabled(); await expect(amount).toHaveValue(preserved); await page.unroute("**/payment-context?*"); await discard(page); observations.push({ task:"request/draft", cancelledSession:true, staleDateIgnored:true, draftPreserved:true, suggestionExact:snapshot.data.interestBalanceVnd, retry:true });
});

test("C96 timeout and rapid selections mount only the current form", async ({ page }) => {
  test.setTimeout(60000); await login(page); await page.clock.install();
  let release!:()=>void,finished!:()=>void; const held=new Promise<void>(r=>{release=r}),done=new Promise<void>(r=>{finished=r});let entered=false;
  await page.route("**/payment-context?*",async route=>{if(!entered){entered=true;await held;try{await route.continue();}catch{/* timeout cancelled */}finally{finished();}}else await route.continue();}); await task(page).click(); await expect(sheet(page)).toBeVisible(); await expect.poll(()=>entered).toBe(true); await page.clock.fastForward(12001); await expect(sheet(page).getByText("Tải số dư quá lâu. Giữ nguyên dữ liệu và thử lại.")).toBeVisible(); release(); await done; await sheet(page).getByRole("button",{name:"Thử lại",exact:true}).click(); await expect(sheet(page).getByRole("button",{name:"Ghi nhận",exact:true})).toBeEnabled(); await page.unroute("**/payment-context?*"); await sheet(page).getByRole("button",{name:"Hủy",exact:true}).click(); await expect(sheet(page)).toBeHidden();
  await page.evaluate(ids=>{for(const id of ids)document.querySelector<HTMLAnchorElement>(`.attention-card a[href="/loans/${id}?transaction=interest"]`)!.click();},[lending,borrowing]); await expect(sheet(page)).toHaveCount(1); await expect(sheet(page).getByRole("button",{name:"Ghi nhận",exact:true})).toBeEnabled(); await expect(sheet(page).locator(".payment-context-heading .due-direction")).toHaveText("Đi vay"); await expect(sheet(page).locator("form")).toHaveCount(1); await expect(sheet(page).locator("input[name=loanId]")).toHaveValue(borrowing); await sheet(page).getByRole("button",{name:"Hủy",exact:true}).click(); await expect(sheet(page)).toBeHidden(); expect(new URL(page.url()).hash).toBe(""); observations.push({task:"timeout/rapid", deadlineMs:12000,currentLoanOnly:true,forms:1});
});

test("C96 auth, VIEWER, privacy and reload boundaries", async ({ page, request }) => {
  test.setTimeout(90000); const endpoint=`/api/loans/${lending}/payment-context?date=${today}`; const unauth=await request.get(endpoint);expect(unauth.status()).toBe(401); expect((await unauth.json()).context).toBeNull();
  await login(page,"c96_viewer"); const denied=await page.request.get(endpoint); expect(denied.status()).toBe(403);expect((await denied.json()).context).toBeNull(); await task(page).click(); await expect(page).toHaveURL(new RegExp(`/loans/${lending}\\?transaction=interest`)); await expect(sheet(page)).toBeHidden(); await expect(page.locator(".viewer-notice").first()).toBeVisible();
  await login(page,"c6_owner_e2e",true);let gets=0;page.on("request",r=>{if(r.url().includes("/payment-context?"))gets++;});await task(page).click();expect(gets).toBe(0);await expect(sheet(page)).toBeHidden();expect(new URL(page.url()).pathname).toBe("/dashboard");const ax=await page.locator("#main-content").ariaSnapshot();expect(ax).not.toContain("C92 Vốn kinh doanh Minh An");expect(ax).not.toContain("1.284.500.000");await expect(page.locator("input[name=amountVnd]")).toHaveCount(0);await page.getByRole("button",{name:"Hiển thị số tiền",exact:true}).first().click();await open(page);await page.reload();await expect(sheet(page)).toBeVisible();await expect(sheet(page).getByRole("button",{name:"Ghi nhận",exact:true})).toBeEnabled();await sheet(page).getByRole("button",{name:"Hủy",exact:true}).click();await expect(sheet(page)).toBeHidden();observations.push({task:"boundary",unauth:401,viewer:403,privateGets:0,privateAXMasked:true,reload:true});
});

test("C96 error, pending, partial and overpayment save exactly once and revalidate", async ({ page }) => {
  test.setTimeout(120000); await login(page); const dialog=await open(page);const amount=dialog.getByLabel("Số tiền (VND)",{exact:true});await dialog.getByLabel("Loại tiền").selectOption("PRINCIPAL_PAYMENT");await amount.fill("1284500001");await dialog.getByLabel("Ghi chú").fill("Giao dịch giả C96");await dialog.getByRole("button",{name:"Ghi nhận",exact:true}).click();await expect(dialog.getByText(/Không thể ghi nhận thanh toán/)).toBeVisible();await expect(amount).toHaveValue("1.284.500.001");await expect(dialog.getByLabel("Ghi chú")).toHaveValue("Giao dịch giả C96");
  await dialog.getByLabel("Loại tiền").selectOption("INTEREST_PAYMENT");await amount.fill("1000"); const key=await dialog.locator("input[name=idempotencyKey]").inputValue();
  let failPost=true;await page.route("**/*",async route=>{if(failPost&&route.request().method()==="POST"&&route.request().headers()["next-action"]){failPost=false;await route.abort("failed");}else await route.continue();});await dialog.getByRole("button",{name:"Ghi nhận",exact:true}).click();await expect(dialog.getByText(/Chưa thể xác nhận thao tác/)).toBeVisible();await expect(amount).toHaveValue("1.000");await expect(dialog.getByLabel("Ghi chú")).toHaveValue("Giao dịch giả C96");await expect(dialog.locator("input[name=idempotencyKey]")).toHaveValue(key);await page.unroute("**/*");
  const kpi=page.locator('.dashboard-primary-metrics [data-tone="profit"]');const before=await kpi.innerText();let posts=0,release!:()=>void,finished!:()=>void;const held=new Promise<void>(r=>{release=r}),done=new Promise<void>(r=>{finished=r});let entered=false;
  await page.route("**/*",async route=>{if(route.request().method()==="POST"&&route.request().headers()["next-action"]){posts++;if(!entered){entered=true;await held;try{await route.continue();}finally{finished();}return;}}await route.continue();});await dialog.getByRole("button",{name:"Ghi nhận",exact:true}).click();await expect(dialog.locator("form")).toHaveAttribute("aria-busy","true");await expect(amount).toBeDisabled();await expect(dialog.getByRole("button",{name:"Hủy",exact:true})).toBeDisabled();await page.keyboard.press("Escape");await expect(dialog).toBeVisible();await page.evaluate(()=>history.back());await expect(dialog).toBeVisible();await expect(page).toHaveURL(new RegExp(`#payment=${lending}`));await dialog.locator("form").evaluate(e=>e.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})));release();await done;await expect(dialog).toBeHidden();await page.unroute("**/*");expect(posts).toBe(1);await expect(page.getByRole("group",{name:"Đã ghi nhận thanh toán.",exact:true})).toBeVisible();await expect(task(page)).toBeFocused();await expect.poll(()=>kpi.innerText()).not.toBe(before);
  const replay=await owner.rpc("record_financial_transaction",{p_loan_id:lending,p_type:"INTEREST_PAYMENT",p_transaction_date:today,p_amount_vnd:"1000",p_idempotency_key:key,p_note:"Giao dịch giả C96"});expect(replay.error).toBeNull();const rows=await admin.from("transactions").select("amount_vnd").eq("loan_id",lending).eq("idempotency_key",key);expect(rows.error).toBeNull();expect(rows.data).toHaveLength(1);expect(String(rows.data![0].amount_vnd)).toBe("1000");
  const refreshed=await owner.rpc("calculate_loan",{p_loan_id:lending,p_as_of_date:today});expect(refreshed.error).toBeNull();await open(page);expect(normalizeVnd(await amount.inputValue())).toBe(refreshed.data.interestBalanceVnd);await expect(dialog.getByLabel("Ghi chú")).toHaveValue("");expect(await dialog.locator("input[name=idempotencyKey]").inputValue()).not.toBe(key);
  // Another session changes the balance after the visible snapshot. The mutation validates current ledger state.
  const other=await owner.rpc("record_financial_transaction",{p_loan_id:lending,p_type:"INTEREST_PAYMENT",p_transaction_date:today,p_amount_vnd:"1",p_idempotency_key:randomUUID(),p_note:null});expect(other.error).toBeNull();const projected=normalizeVnd((await task(page).locator(".due-task strong").innerText()).replace("₫", "").trim());const overpayment=(BigInt(projected)+BigInt(1000)).toString();const expectedFinal=(BigInt(refreshed.data.interestBalanceVnd)-BigInt(1)-BigInt(overpayment)).toString();await amount.fill(overpayment);await dialog.getByRole("button",{name:"Ghi nhận",exact:true}).click();await expect(dialog).toBeHidden();await expect(task(page)).toHaveCount(0);await expect(page.locator("#schedule-title")).toBeFocused();const final=await owner.rpc("calculate_loan",{p_loan_id:lending,p_as_of_date:today});expect(final.error).toBeNull();expect(final.data.interestBalanceVnd).toBe(expectedFinal);observations.push({task:"save",partialVnd:"1000",posts,rows:rows.data!.length,replay:true,serverErrorPreserved:true,transportRetryKeepsDraftAndKey:true,pendingBlocksCloseBackSubmit:true,kpiRevalidated:true,overpaymentVnd:overpayment,finalBalanceVnd:expectedFinal,taskRemoved:true,focusFallback:true});
});
