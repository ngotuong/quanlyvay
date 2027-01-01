import { expect, test } from "@playwright/test";
import { resolve } from "node:path";
import { dashboardReminderWindow } from "../../src/lib/business/dashboard-period";
import { formatDate } from "../../src/lib/business/format";
import { installFixtures, capture, out, evidence, owner, loanId, createLoan, login, hide, show, geometry } from "./c81-fixtures";

installFixtures();

test("C81 compact dashboard reference, privacy restoration and record headings", async ({ page }) => {
  test.setTimeout(240000);
  await login(page);
  const reminderDates = dashboardReminderWindow();
  const reminderLabel = `${formatDate(reminderDates.start)}–${formatDate(reminderDates.end)}`;
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.name));
  for (const theme of ["light", "dark"] as const) for (const width of [375, 390, 768, 1024, 1280, 1440]) {
    await page.emulateMedia({ colorScheme: theme });
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/dashboard?from=2026-10-01&to=2026-10-03&preset=custom");
    await expect(page.locator(".attention-card")).toBeVisible();
    const metrics = await geometry(page);
    expect(metrics.overflow).toBe(0);
    expect(metrics.clippedAmounts).toBe(0);
    expect(metrics.kpis.bottom).toBeLessThanOrEqual(metrics.tasks.top);
    if (width === 1440) expect(metrics.tasks.top).toBeLessThanOrEqual(460);
    if (width === 390) expect(metrics.tasks.top).toBeLessThanOrEqual(700);
    await expect(page.locator(".action-hero-banner")).toContainText(reminderLabel);
    await expect(page.locator(".action-hero-banner")).not.toContainText("giao dịch trong tháng");
    evidence.matrix.push({ route: "dashboard-reference", theme, ...metrics });
    if (capture && [375, 390, 1440].includes(width)) await page.screenshot({ path: resolve(out, `dashboard-${width}-${theme}.png`), fullPage: true });
  }
  for (const theme of ["light", "dark"] as const) for (const width of [375, 390, 1440]) {
    await page.emulateMedia({ colorScheme: theme });
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/dashboard?from=2025-10-01&to=2026-10-03&preset=custom");
    const chart = page.locator(".cash-flow-card");
    const bars = await chart.locator(".cash-bar-control").count();
    expect(bars).toBe(26);
    const control = chart.locator(".cash-bar-control").first();
    await control.click();
    await expect(control).toHaveAttribute("aria-pressed", "true");
    await control.press("Escape");
    await expect(control).toHaveAttribute("aria-pressed", "false");
    await control.press("Enter");
    await expect(control).toHaveAttribute("aria-pressed", "true");
    await hide(page);
    await expect(chart.locator(".privacy-placeholder")).toHaveCount(1);
    await expect(chart.locator(".cash-bar-control,[role=tooltip],.cash-flow-chart")).toHaveCount(0);
    await expect(chart.locator(".chart-y-axis > span")).toHaveText(["—", "—", "—"]);
    await chart.locator("summary").focus(); await page.keyboard.press("Enter");
    expect(await chart.ariaSnapshot()).not.toMatch(/\d+(?:\.\d{3})*[\s\u00a0\u202f]*₫/);
    if (capture && width === 390) await page.screenshot({ path: resolve(out, `dashboard-private-${width}-${theme}.png`), fullPage: true });
    await show(page);
    await expect(chart.locator(".cash-bar-control")).toHaveCount(bars);
    await expect(chart.locator('[aria-pressed="true"]')).toHaveCount(0);
    await expect(chart.locator("table")).toBeVisible();
    evidence.matrix.push({ route: "chart-privacy", width, theme, notices: 1, controlsHidden: 0, restoredBars: bars, tableKeyboard: true });
    for (const tab of ["overview", "interest", "history", "settings"]) {
      await page.goto(`/loans/${loanId}?tab=${tab}`);
      for (const privacy of ["shown", "hidden"]) {
        if (privacy === "hidden") await hide(page);
        await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
        await expect(page.locator("h1")).toHaveCount(1);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
        evidence.matrix.push({ route: `detail-${tab}`, width, theme, privacy, h1: 1, overflow: 0 });
      }
      await show(page);
    }
  }
  expect(errors).toEqual([]);
});

test("C81 compact rows preserve statuses, money, metadata, filtering and navigation", async ({ page }) => {
  test.setTimeout(150000);
  const active = await createLoan("C81 ngắn", "LENDING", 1284500000, null, "short");
  await createLoan("C81 quá hạn", "BORROWING", 1284500, 30, "overdue");
  const bad = await createLoan("C81 nợ xấu", "LENDING", 1284500, null, "bad");
  const event = await owner.rpc("record_lifecycle_event_v2", { p_loan_id: bad, p_event_type: "BAD_DEBT_START", p_effective_date: "2025-11-01", p_idempotency_key: "c81-bad-start", p_note: "Synthetic" });
  if (event.error) throw event.error;
  const settled = await createLoan("C81 tất toán", "BORROWING", 1284500, null, "settled");
  const settlement = await owner.rpc("settle_loan", { p_loan_id: settled, p_settlement_date: "2025-11-01", p_idempotency_key: "c81-settle", p_note: "Synthetic" });
  if (settlement.error) throw settlement.error;
  const longName = "C81 " + "Tên khoản cần đọc đầy đủ với ngữ cảnh và ngày tháng ".repeat(4).slice(0, 196);
  await createLoan(longName, "BORROWING", 1284500000, null, "long");
  for (let i = 0; i < 26; i++) await createLoan(`C81 trang ${String(i).padStart(2, "0")}`, i % 2 ? "BORROWING" : "LENDING", 1284500, null, `page-${i}`);
  await login(page);
  for (const theme of ["light", "dark"] as const) for (const width of [375, 390, 430, 768, 1024, 1280, 1440]) {
    await page.emulateMedia({ colorScheme: theme });
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/loans?q=C81&status=ALL&sort=name");
    const short = page.locator(".loan-card").filter({ has: page.getByRole("heading", { name: "C81 ngắn", exact: true }) });
    await expect(short).toContainText("1.284.500.000");
    for (const label of ["Gốc ban đầu", "Dư nợ gốc", "Lãi phải thu", "Lãi đã thu", "Giải ngân", "Lãi suất", "Ngày đóng lãi"]) await expect(short).toContainText(label);
    if (width === 1440) expect((await short.boundingBox())!.height).toBeLessThanOrEqual(160);
    if (width < 600) {
      const cardHeight = (await short.boundingBox())!.height;
      expect(cardHeight, `mobile loan card height at ${width}px`).toBeLessThanOrEqual(315);
      const money = short.locator(".loan-card-values .privacy-amount").first();
      expect(await money.evaluate(el => getComputedStyle(el).whiteSpace)).toBe("nowrap");
      const moneyWidth = await money.evaluate(el => ({ client: el.clientWidth, scroll: el.scrollWidth }));
      expect(moneyWidth.scroll, `money width at ${width}px: ${JSON.stringify(moneyWidth)}`).toBeLessThanOrEqual(moneyWidth.client + 1);
      const header = await short.locator(".loan-card-title-line").evaluate((line) => {
        const title = line.querySelector("h2")!.getBoundingClientRect();
        const tags = line.querySelector(".loan-card-tags")!.getBoundingClientRect();
        return { sameRow: Math.abs(title.top - tags.top) < 4 };
      });
      expect(header.sameRow).toBe(true);
    }
    await expect(page.getByRole("heading", { name: longName, exact: true })).toBeVisible();
    const zero = page.locator(".loan-card").filter({ has: page.getByRole("heading", { name: "C81 tất toán", exact: true }) });
    await expect(zero.locator(".loan-card-values")).toContainText("0 ₫");
    await expect(zero.locator('.status-badge')).toHaveAttribute("data-status", "SETTLED");
    await expect(zero.locator(".loan-card-details")).toContainText("Ngày tất toán");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    expect(overflow).toBe(0);
    evidence.matrix.push({ route: "loans", width, theme, ordinaryHeight: (await short.boundingBox())!.height, overflow });
    if (capture && [375, 390, 1440].includes(width)) await page.screenshot({ path: resolve(out, `loans-${width}-${theme}.png`), fullPage: true });
    if (capture && width === 390) await page.screenshot({ path: resolve(out, `loans-${width}-${theme}-viewport.png`) });
  }
  for (const status of ["ACTIVE", "OVERDUE", "BAD_DEBT", "SETTLED"]) {
    await page.goto(`/loans?q=C81&status=${status}`);
    expect(await page.locator(".loan-card").count()).toBeGreaterThan(0);
    for (const badge of await page.locator(".loan-card .status-badge").all()) await expect(badge).toHaveAttribute("data-status", status);
  }
  for (const direction of ["LENDING", "BORROWING"]) {
    await page.goto(`/loans?q=C81&status=ALL&direction=${direction}&sort=outstanding_desc`);
    for (const card of await page.locator(".loan-card").all()) await expect(card).toHaveAttribute("data-direction", direction);
  }
  await page.goto("/loans?q=C81&status=ALL&sort=name&page=2");
  await expect(page.locator(".loan-card").first()).toBeVisible();
  await page.goto("/loans?q=C81-khong-ton-tai&status=ALL");
  await expect(page.getByRole("heading", { name: "Không tìm thấy khoản phù hợp" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Xóa bộ lọc", exact: true })).toBeVisible();
  const returnTo = "/loans?q=C81&direction=LENDING&status=ALL&sort=oldest";
  await page.goto(returnTo);
  const card = page.locator(`.loan-card[href^="/loans/${active}?"]`);
  await expect(card).toHaveAttribute("href", `/loans/${active}?returnTo=${encodeURIComponent(returnTo)}`);
  await card.locator("..").getByRole("link", { name: "Ghi giao dịch cho khoản vay" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  evidence.checks.push({ statuses: 4, directions: 2, zeroAndBillion: true, longNameCharacters: longName.length, pagination: true, noResults: true, returnToQuickAction: true });
});

test("C81 privacy create guard is explicit, keyboard accessible and restores focus", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await login(page);
  for (const [route, label] of [["/expenses", "Thêm chi phí"], ["/counterparties", "Thêm đối tác"]]) {
    await page.goto(route);
    await hide(page);
    const trigger = page.getByRole("button", { name: label, exact: true });
    await trigger.focus(); await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog", { name: label, exact: true })).toBeHidden();
    await expect(page.locator(".privacy-create-notice [role=status]")).toContainText("Chế độ riêng tư đang bật");
    await expect(page.getByRole("button", { name: "Hiển thị số tiền", exact: true }).first()).toBeVisible();
    const reveal = page.getByRole("button", { name: "Hiển thị số tiền để tiếp tục", exact: true });
    await page.keyboard.press("Tab"); await expect(reveal).toBeFocused();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: label, exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("form")).toBeVisible();
    await expect(dialog).not.toContainText("Hãy bấm");
    await page.keyboard.press("Escape"); await expect(dialog).toBeHidden(); await expect(trigger).toBeFocused();
    await page.keyboard.press("Enter"); await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape"); await expect(dialog).toBeHidden(); await expect(trigger).toBeFocused();
    evidence.checks.push({ route, noAutomaticReveal: true, explicitKeyboardReveal: true, focusReturned: true, repeatOpenClose: true });
  }
});
