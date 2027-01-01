import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { installFixtures, base, out, cache, capture, owner, loanId, counterpartyId, evidence, login, ready, measure } from "../c87-fixtures";

test.skip(!capture,"Opt-in C87 rendered evidence");
installFixtures();

test("C87 evidence: approved B across modules, bigint stress and Evon",async({page})=>{
  test.setTimeout(900000);await login(page);
  const routes=[["dashboard","/dashboard"],["loans","/loans?q=C87"],["detail",`/loans/${loanId}`],["counterparties","/counterparties?q=C87"],["expenses","/expenses"],["notifications","/notifications"],["settings","/settings"]];
  const failures:unknown[]=[];
  if (process.env.C87_BEFORE === "true") {
    const before = await page.context().newPage();
    // Cookies are scoped to hostname, so the existing fixture login also covers port3190.
    await before.goto("http://127.0.0.1:3190/dashboard");
    await expect(before.locator("#main-content")).toBeVisible();
    for(const theme of ["light","dark"] as const) for(const width of [375,390,1440]) {
      await before.context().addCookies([{name:"qlv_theme",value:theme,url:base}]);
      await before.emulateMedia({colorScheme:theme==="light"?"dark":"light"});
      await before.setViewportSize({width,height:900});
      for(const route of ["dashboard","expenses","loans"]) {
        await before.goto(`http://127.0.0.1:3190/${route}`);
        await expect(before.locator("#main-content")).toBeVisible();
        await expect(before.locator(".content-loading")).toHaveCount(0);
        await before.screenshot({path:resolve(out,`before-${route}-${width}-${theme}.png`),fullPage:true});
      }
    }
    evidence.checks.beforeRender={source:"HEAD9813a6b archived runtime; identical C87 fixture DB/auth/date",port:3190};
    await before.close();
  }
  for(const theme of ["light","dark"] as const)for(const width of [375,390,768,1024,1440]){
    await page.context().addCookies([{name:"qlv_theme",value:theme,url:base}]);await page.emulateMedia({colorScheme:theme==="light"?"dark":"light"});await page.setViewportSize({width,height:900});
    for(const [label,route]of routes){await ready(page,route);
      const description=page.locator(".page-description").first();if(await description.count())await expect(description).toHaveCSS("font-size","16px");
      for(const notification of await page.locator(".notification-main").all())await expect(notification).toHaveCSS("font-size","16px");
      const m=await measure(page);evidence.matrix.push({route:label,...m});if(m.overflow||m.clippedAmounts.length||m.visibleH1!==1)failures.push({route:label,...m});if([375,390,1440].includes(width))await page.screenshot({path:resolve(out,`${label}-${width}-${theme}.png`),fullPage:true});}
  }
  evidence.checks.matrixFailures=failures;
  // Valid bigint boundary, written only to the isolated fixture; amounts remain authoritative.
  expect((await owner.rpc("create_loan_v3",{p_counterparty_id:counterpartyId,p_name:`C87 ${"Tên khoản vay tiếng Việt rất dài ".repeat(7)}`.slice(0,200),p_direction:"LENDING",p_original_principal_vnd:"99999999999999999",p_disbursement_date:"2026-09-01",p_term_days:null,p_interest_cycle_days:30,p_initial_period_rate_percent:3,p_interest_reminder_offset_days:0,p_idempotency_key:randomUUID(),p_notes:"Dữ liệu giả"})).error).toBeNull();
  expect((await owner.rpc("record_expense",{p_loan_id:null,p_transaction_date:"2026-10-01",p_amount_vnd:"99999999999999999",p_category:"C87 VND âm rất lớn",p_idempotency_key:randomUUID(),p_note:"Dữ liệu giả"})).error).toBeNull();
  for(const theme of ["light","dark"] as const)for(const width of [375,390,1440]){
    await page.context().addCookies([{name:"qlv_theme",value:theme,url:base}]);await page.setViewportSize({width,height:900});for(const route of ["/dashboard","/loans?q=C87","/expenses"]){await ready(page,route);const m=await measure(page);evidence.matrix.push({route:`stress${route}`,...m});if(m.overflow||m.clippedAmounts.length)failures.push({route:`stress${route}`,...m});}
    await ready(page,"/dashboard");await page.getByRole("button",{name:"Ẩn số tiền (Chế độ riêng tư)",exact:true}).filter({visible:true}).click();await expect(page.locator(".vnd-number[data-wide]")).toHaveCount(0);await page.getByRole("button",{name:"Hiển thị số tiền",exact:true}).filter({visible:true}).click();
  }
  // Reconcile hidden tooltip descendants and inspect an actually open reversal form.
  for(const theme of ["light","dark"] as const) {
    await page.context().addCookies([{name:"qlv_theme",value:theme,url:base}]);
    await page.setViewportSize({width:1440,height:900});await ready(page,"/dashboard");
    const tooltip=page.locator(".cash-bar-control").first().locator(".chart-tooltip");
    const before=await tooltip.evaluate(e=>{let opacity=1;for(let n:Element|null=e;n;n=n.parentElement)opacity*=Number(getComputedStyle(n).opacity);return {opacity,color:getComputedStyle(e).color,background:getComputedStyle(e).backgroundColor};});
    await page.locator(".cash-bar-control").first().hover();await expect(tooltip).toHaveCSS("opacity","1");
    const after=await tooltip.evaluate(e=>({opacity:getComputedStyle(e).opacity,color:getComputedStyle(e).color,background:getComputedStyle(e).backgroundColor}));
    evidence.checks[`tooltip-${theme}`]={before,after};
    await ready(page,"/expenses");await page.locator(".expense-detail:has(.inline-reversal) > summary").first().click();
    await page.locator(".inline-reversal>summary").first().click();
    const button=page.locator(".inline-reversal[open]").getByRole("button",{name:"Xác nhận đảo",exact:true});
    const b=await button.evaluate(e=>{const r=document.createRange();r.selectNodeContents(e);const s=getComputedStyle(e);return {height:e.getBoundingClientRect().height,width:e.getBoundingClientRect().width,textHeight:r.getBoundingClientRect().height,lineHeight:parseFloat(s.lineHeight),font:s.fontSize};});
    evidence.checks[`open-reversal-${theme}`]=b;expect(b.textHeight).toBeLessThanOrEqual(b.lineHeight+1);expect(b.height).toBeGreaterThanOrEqual(44);
    await page.screenshot({path:resolve(out,`open-reversal-${theme}.png`)});
  }
  evidence.checks.matrixFailures=failures;
  writeFileSync(resolve(out,"browser-evidence.json"),JSON.stringify(evidence,null,2));
  if(process.env.C87_EVON==="true"){
    // Probe retains the bigint stress fixture; its raw output is reconciled with visible states.
    const original=readFileSync("/Users/ngotuong/.codex/skills/evondev-ui-ux/scripts/probe.mjs","utf8");expect(original.split("await browser.newContext({").length-1).toBe(3);writeFileSync(resolve(cache,"probe.mjs"),original.replaceAll("await browser.newContext({","await browser.newContext({storageState: process.env.C87_STORAGE_STATE,"));
    await page.context().addCookies([{name:"qlv_theme",value:"system",url:base}]);await page.context().storageState({path:resolve(cache,"synthetic-storage.json")});
    const req=createRequire(resolve(process.cwd(),"package.json")),pw=dirname(createRequire(req.resolve("@playwright/test/package.json")).resolve("playwright/package.json"));
    for(const route of ["dashboard","loans","expenses","settings"])for(const dark of [false,true]){
      const label=`${route}-${dark?"dark":"light"}`,args=[resolve(cache,"probe.mjs"),`${base}/${route}`,"--pw",pw,"--widths","375,390,768,1024,1280,1440,1920","--wait","300","--out",resolve(cache,`evon-${label}`)];if(dark)args.push("--dark");else args.push("--sweep","1440,375,20");
      const result=await new Promise<{code:number|null;log:string}>((done,reject)=>{let log="";const c=spawn(process.execPath,args,{env:{...process.env,C87_STORAGE_STATE:resolve(cache,"synthetic-storage.json")}});c.stdout.on("data",d=>log+=d);c.stderr.on("data",d=>log+=d);c.on("error",reject);c.on("close",code=>done({code,log}));});writeFileSync(resolve(out,`evon-${label}.txt`),result.log.replaceAll(cache,".cache/c87"));evidence.checks[`evon-${label}`]={exitCode:result.code};expect(result.code).toBe(0);
    }
  }
  expect(failures,"Rendered geometry failures remain visible in report").toEqual([]);
});
