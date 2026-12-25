import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import globalSetup from "./global-setup";
import { localSupabaseEnvironment, resetLocalDatabase } from "./helpers";

test("C155 finance navigation, privacy, general expense reversal and access by role", async ({ page }) => {
  test.setTimeout(180_000);
  if (process.env.E2E_DATABASE_PREPARED === "true") resetLocalDatabase();
  await globalSetup();
  const local = localSupabaseEnvironment();
  const admin = createClient(local.API_URL, local.SECRET_KEY || local.SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const tabs = page.getByRole("navigation", { name: "Phân mục tài chính" });
  const current = tabs.locator("[aria-current]");
  const visibleButton = (name: string) => page.getByRole("button", { name, exact: true }).filter({ visible: true });
  async function login(role: "OWNER" | "EDITOR" | "VIEWER") {
    const owner = role === "OWNER";
    const username = owner ? "c6_owner_e2e" : "c13_editor_e2e";
    await admin.from("profiles").update({ role, must_change_password: false }).eq("username", username).throwOnError();
    await page.context().clearCookies();
    await page.context().addCookies([{ name: "qlv_privacy_mode", value: "false", url: "http://127.0.0.1:3101" }]);
    await page.goto("/login");
    await page.getByLabel("Tên đăng nhập").fill(username);
    await page.getByLabel("Mật khẩu", { exact: true }).fill(owner ? "OwnerE2eTemp123" : "EditorE2eTemp123");
    await visibleButton("Đăng nhập").click();
    await expect(page).toHaveURL(/dashboard/);
  }
  await page.setViewportSize({width:375,height:812});
  await login("OWNER");
  await visibleButton("Thêm").click();
  await expect(page.getByRole("dialog").getByRole("link")).toHaveText(["Nhật ký hệ thống","Cài đặt"]);
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Tài chính", exact: true }).click();
  await expect(current).toHaveText("Tín dụng");
  await page.goto("/loans?direction=LENDING&status=ALL");
  const filtered = page.url();
  await tabs.getByText("Thấu chi").press("Enter");
  await expect(current).toHaveText("Thấu chi");
  await page.goBack();
  await expect(page).toHaveURL(filtered);
  await expect(page.locator("#loanDirection")).toHaveValue("LENDING");
  await page.goForward();
  await expect(current).toHaveText("Thấu chi");
  await visibleButton("Ẩn số tiền (Chế độ riêng tư)").click();
  for (const label of ["Đầu tư", "Chi phí", "Tín dụng", "Thấu chi"]) {
    await tabs.getByText(label).click();
    await expect(current).toHaveText(label);
    await expect(page.locator(".app-nav a[aria-current]:visible")).toHaveText("Tài chính");
    await expect(page.locator(".investments,.od-book,.expense-category-list,.vnd-number")).toHaveCount(0);
  }
  await visibleButton("Hiển thị số tiền").click();
  await tabs.getByText("Tín dụng").click();
  await expect(page.locator(".loan-card").first()).toBeVisible();
  for (const width of [320,375,430,768,1440]) {
    await page.setViewportSize({width,height:850});
    expect(await tabs.locator("a").evaluateAll(nodes => nodes.every(n =>
      n.getBoundingClientRect().height >= 44 && n.scrollWidth <= n.clientWidth &&
      n.getBoundingClientRect().top === nodes[0].getBoundingClientRect().top))).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (process.env.C155_SCREENSHOTS) await page.screenshot({path:`../../.cache/c155/credit-${width}.png`});
  }
  await expect(page.locator(".app-sidebar a").filter({ hasText:/Thấu chi|Chi phí|Đầu tư/ })).toHaveCount(0);
  for (const role of ["EDITOR","VIEWER"] as const) {
    await login(role);
    await page.goto("/investments");
    await expect(page).toHaveURL(/dashboard/);
    await expect(page.locator(".investments")).toHaveCount(0);
    await page.goto("/expenses");
    await expect(tabs.getByRole("link")).toHaveText(["Tín dụng","Thấu chi","Chi phí"]);
    await expect(current).toHaveText("Chi phí");
    const total = page.locator(".expense-budget-total");
    const row = page.locator(".expense-card").first();
    if (role === "EDITOR") {
      await visibleButton("Thêm chi phí").click();
      const sheet = page.getByRole("dialog", {name:"Thêm chi phí"});
      await sheet.getByLabel("Số tiền (VND)").fill("155000");
      await sheet.getByLabel("Nhóm chi phí").fill("Mẫu C155");
      await sheet.getByLabel("Ghi chú").fill("Ghi chú C155");
      await sheet.getByRole("button", {name:"Ghi chi phí chung"}).click();
      await expect(total).toContainText("155.000");
      await expect(row.locator(".notes-copy")).toBeHidden();
      if (process.env.C155_SCREENSHOTS) {
        await page.setViewportSize({width:375,height:850});
        await expect(page.locator(".ui-toast")).toBeHidden({timeout:6000});
        await page.screenshot({path:"../../.cache/c155/expense-summary.png"});
        await page.setViewportSize({width:1440,height:850});
      }
      await row.locator(".expense-detail > summary").press("Enter");
      await expect(row.locator(".notes-copy")).toHaveText("Ghi chú C155");
      await visibleButton("Ẩn số tiền (Chế độ riêng tư)").click();
      await expect(page.locator("body")).not.toContainText(/Mẫu C155|Ghi chú C155|155.000/);
      await expect(page.locator(".expense-category-list,.inline-reversal")).toHaveCount(0);
      await visibleButton("Hiển thị số tiền").click();
      await row.locator(".inline-reversal > summary").click();
      await row.getByLabel("Lý do").fill("Đảo mẫu C155");
      page.once("dialog", dialog => dialog.accept());
      await row.getByRole("button",{name:"Xác nhận đảo"}).click();
    } else {
      await expect(visibleButton("Thêm chi phí")).toHaveCount(0);
      await row.locator(".expense-detail > summary").click();
      await expect(row.locator(".notes-copy")).toHaveText("Ghi chú C155");
    }
    await expect(row).toContainText("Đã đảo giao dịch");
    await expect(total).toHaveText(/^[ ]*0\s*₫$/);
    await expect(page.locator(".expense-category-list,.inline-reversal")).toHaveCount(0);
  }
});
