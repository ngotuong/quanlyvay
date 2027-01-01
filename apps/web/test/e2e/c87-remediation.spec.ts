import { expect, test } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { installFixtures, base, out, cache, capture, evidence, login, ready } from "./c87-fixtures";

installFixtures();

test("C87 compact header disclosure and early expense pagination preserve state",async({page})=>{
  test.setTimeout(120000);await login(page);
  for(const width of [375,390,1440]){
    await page.setViewportSize({width,height:900});await ready(page,"/dashboard");
    const card=page.locator(".attention-card"),toggle=card.locator(".attention-toggle");const count=Number(await card.locator(".count-badge").innerText());expect(count).toBeGreaterThan(5);
    await expect(toggle).toHaveText("Xem tất cả");await expect(toggle).toHaveAccessibleName(`Xem toàn bộ ${count} việc cần xử lý`);expect(await toggle.evaluate(e=>e.closest(".attention-heading")!==null)).toBe(true);
    const kpis=await page.locator(".dashboard-primary-metrics").boundingBox();const box=await card.boundingBox();expect(kpis!.y+kpis!.height).toBeLessThanOrEqual(box!.y);
    await toggle.focus();const scroll=await page.evaluate(()=>scrollY);await toggle.press("Enter");await expect(card.locator(".due-item")).toHaveCount(count);await expect(toggle).toBeFocused();expect(await page.evaluate(()=>scrollY)).toBe(scroll);
    await toggle.press("Enter");await expect(card.locator(".due-item")).toHaveCount(5);await expect(toggle).toBeFocused();expect(await page.evaluate(()=>scrollY)).toBe(scroll);
    const original=await page.locator(".dashboard-primary-metrics strong").allTextContents();
    await page.getByRole("button",{name:"Ẩn số tiền (Chế độ riêng tư)",exact:true}).filter({visible:true}).click();await expect(page.locator(".vnd-number")).toHaveCount(0);
    await page.getByRole("button",{name:"Hiển thị số tiền",exact:true}).filter({visible:true}).click();expect(await page.locator(".dashboard-primary-metrics strong").allTextContents()).toEqual(original);
    await ready(page,"/expenses");const top=page.getByRole("navigation",{name:"Phân trang đầu danh sách chi phí",exact:true});const footer=page.getByRole("navigation",{name:"Phân trang",exact:true});await expect(top).toBeVisible();await expect(footer).toBeVisible();
    const next=top.getByRole("link",{name:/^Trang sau/});const nextBox=await next.boundingBox();expect(nextBox!.y+nextBox!.height).toBeLessThan(900);const before=await page.evaluate(()=>scrollY);await next.click();await expect(page).toHaveURL(/page=2/);await expect(top.locator("p")).toContainText("Trang 2 / 2");await expect(page.locator(".expense-record-list>article")).toHaveCount(1);
    evidence.checks[`early-pagination-${width}`]={beforeScrollY:before,page2:true,afterScrollY:await page.evaluate(()=>scrollY),triggerTop:nextBox!.y};
    await page.goBack();await expect(page).toHaveURL(/\/expenses$/);await expect(page.locator(".expense-record-list>article")).toHaveCount(25);await page.goForward();await expect(page).toHaveURL(/page=2/);
  }
  await ready(page,"/expenses");
  const closedForms=await page.locator(".inline-reversal button").evaluateAll(es=>es.slice(0,8).map(e=>({closedAncestor:!e.closest("details")?.open,painted:e.checkVisibility({contentVisibilityAuto:true}),width:e.getBoundingClientRect().width,height:e.getBoundingClientRect().height})));
  await page.locator(".expense-detail:has(.inline-reversal) > summary").first().click();
    await page.locator(".inline-reversal>summary").first().click();
  const shown=await page.locator(".inline-reversal[open] button").evaluate(e=>({painted:e.checkVisibility({contentVisibilityAuto:true}),width:e.getBoundingClientRect().width,height:e.getBoundingClientRect().height}));
  expect(closedForms.every(e=>e.closedAncestor&&!e.painted)).toBe(true);expect(shown.painted).toBe(true);
  mkdirSync(cache,{recursive:true});writeFileSync(resolve(cache,"closed-reversal-proof.json"),JSON.stringify({closedForms,shown},null,2));
});

test("C87 branded first-paint Auth and visible SPA feedback respect theme and cancellation",async({page,browser})=>{
  test.setTimeout(120000);
  for(const theme of ["light","dark"] as const)for(const delay of [2000,10000]){
    const context=await browser.newContext({viewport:{width:390,height:900},colorScheme:theme==="light"?"dark":"light",reducedMotion:"reduce"});await context.addCookies([{name:"qlv_theme",value:theme,url:base}]);const cold=await context.newPage();await cold.setExtraHTTPHeaders({"x-e2e-auth-delay-ms":String(delay)});
    const begin=Date.now();const nav=cold.goto("/login");const splash=cold.locator(".initial-app-loading");await expect(splash).toBeVisible({timeout:1500});await expect(splash.locator("img")).toBeVisible();await expect(splash.getByRole("heading",{name:"Quản Lý Vay",exact:true})).toBeVisible();const feedbackMs=Date.now()-begin;
    expect(await splash.locator(".initial-app-loading-track>span").evaluate(e=>getComputedStyle(e).animationName)).toBe("none");await expect(cold.getByText("C87 Đối tác mẫu",{exact:true})).toHaveCount(0);expect(await cold.locator("html").getAttribute("data-theme")).toBe(theme);
    if(capture&&delay===2000)await cold.screenshot({path:resolve(out,`startup-${theme}.png`)});await nav;
    evidence.checks[`startup-${theme}-${delay}`]={feedbackMs,navigation:await cold.evaluate(()=>{const n=performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;return {ttfbMs:n.responseStart-n.requestStart,responseEndMs:n.responseEnd,domContentLoadedMs:n.domContentLoadedEventEnd};}),beforeHtmlGuarantee:false};await context.close();
  }
  // Install before login so the controlled delayed navigation cannot consume a
  // warmed partial-prefetch shell and commit its URL before the delayed read.
  await page.route("**/*", r=>r.request().headers()["next-router-prefetch"] ? r.abort("aborted") : r.continue());
  await login(page);
  let delayRsc=true;
  const pendingRoutes=new Set<Promise<void>>();
  await page.route("**/*",r=>{
    const pending=(async()=>{
      if(r.request().headers()["next-router-prefetch"]) { await r.abort("aborted"); return; }
      if(delayRsc&&r.request().headers().rsc==="1")await new Promise(done=>setTimeout(done,1800));
      await r.continue();
    })();
    pendingRoutes.add(pending);
    return pending.finally(()=>pendingRoutes.delete(pending));
  });
  await page.getByRole("link",{name:"Tài chính",exact:true}).filter({visible:true}).click();await expect(page.locator(".navigation-feedback-message")).toBeVisible();await expect(page.locator(".global-route-progress")).toHaveAttribute("data-visible","true");await expect(page).toHaveURL(/loans/);await expect(page.locator(".navigation-feedback-message")).toHaveCount(0);
  // Keep interception registered until delayed callbacks finish. Removing it first can
  // auto-continue another in-flight route before its callback calls continue().
  delayRsc=false;
  while(pendingRoutes.size)await Promise.all(pendingRoutes);
  await page.unrouteAll({behavior:"wait"});
  // A dirty cancel must not leave a false loading state.
  await ready(page,"/counterparties?q=C87");const editor=page.locator(".edit-details").first();await editor.locator("summary").click();await editor.getByLabel("Tên đối tác").fill("C87 nháp không lưu");page.once("dialog",d=>d.dismiss());await page.getByRole("link",{name:"Tài chính",exact:true}).filter({visible:true}).click();await expect(page).toHaveURL(/counterparties/);await expect(page.locator(".navigation-feedback-message")).toHaveCount(0);await expect(editor.getByLabel("Tên đối tác")).toHaveValue("C87 nháp không lưu");page.once("dialog",d=>d.accept());await editor.locator("summary").click();
});
