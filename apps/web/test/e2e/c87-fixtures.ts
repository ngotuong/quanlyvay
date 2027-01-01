import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { localSupabaseEnvironment, resetLocalDatabase } from "./helpers";
import globalSetup from "./global-setup";

export const base="http://127.0.0.1:3101";
export const out=resolve(process.cwd(),"../../docs/remediation-c87");
export const cache=resolve(process.cwd(),"../../.cache/c87");
export const capture=process.env.C87_EVIDENCE==="true";
const password=readFileSync(resolve(process.cwd(),"test/e2e/global-setup.ts"),"utf8").match(/password: "([^"]+)"/)![1];
export let owner:SupabaseClient;
export let loanId="";
export let counterpartyId="";
export const evidence:{matrix:unknown[];checks:Record<string,unknown>}={matrix:[],checks:{}};
export function installFixtures() {
  test.beforeAll(async()=>{
    test.setTimeout(300000);
    if(process.env.E2E_DATABASE_PREPARED==="true")resetLocalDatabase();
    await globalSetup();
    const local=localSupabaseEnvironment();
    owner=createClient(local.API_URL,local.PUBLISHABLE_KEY||local.ANON_KEY,{auth:{persistSession:false}});
    const admin=createClient(local.API_URL,local.SECRET_KEY||local.SERVICE_ROLE_KEY,{auth:{persistSession:false}});
    const signed=await owner.auth.signInWithPassword({email:"c6_owner_e2e@auth.local",password});expect(signed.error).toBeNull();
    expect((await admin.from("profiles").update({must_change_password:false}).eq("user_id",signed.data.user!.id)).error).toBeNull();
    const cp=await owner.rpc("create_counterparty",{p_name:"C87 Đối tác mẫu",p_notes:"Số liệu giả để kiểm giao diện"});expect(cp.error).toBeNull();counterpartyId=cp.data;
    for(let i=0;i<7;i++){
      const loan=await owner.rpc("create_loan_v3",{p_counterparty_id:counterpartyId,p_name:`C87 Khoản mẫu ${i+1}`,p_direction:"LENDING",p_original_principal_vnd:i===0?1284500000:1000000,p_disbursement_date:`2026-09-${String(6+i).padStart(2,"0")}`,p_term_days:null,p_interest_cycle_days:30,p_initial_period_rate_percent:3,p_interest_reminder_offset_days:0,p_idempotency_key:randomUUID(),p_notes:"Dữ liệu giả"});expect(loan.error).toBeNull();if(i===0)loanId=loan.data;
    }
    for(let i=0;i<26;i++)expect((await owner.rpc("record_expense",{p_loan_id:null,p_transaction_date:"2026-10-01",p_amount_vnd:100000+i*1000,p_category:i===0?"C".repeat(80):"Vận hành",p_idempotency_key:randomUUID(),p_note:i===0?"N".repeat(500):"Chi phí giả"})).error).toBeNull();
    if(capture){mkdirSync(out,{recursive:true});mkdirSync(cache,{recursive:true});}
  });
  test.afterAll(()=>{if(capture)writeFileSync(resolve(out,"browser-evidence.json"),JSON.stringify({method:"Chrome local production build, synthetic C20-test API55321/DB55322",...evidence},null,2));});
}
export async function login(page:Page){
  await page.context().addCookies([{name:"qlv_privacy_mode",value:"false",url:base}]);await page.goto("/login");
  await page.getByLabel("Tên đăng nhập").fill("c6_owner_e2e");await page.getByLabel("Mật khẩu",{exact:true}).fill(password);await page.getByRole("button",{name:"Đăng nhập",exact:true}).click();await expect(page).toHaveURL(/dashboard/);
}
export async function ready(page:Page,route:string){await page.goto(route);await expect(page.locator("#main-content")).toBeVisible();await expect(page.locator(".content-loading")).toHaveCount(0);}
export async function measure(page:Page){
  return page.evaluate(()=>{
    const visible=(e:Element)=>{const r=e.getBoundingClientRect();if(!r.width||!r.height||getComputedStyle(e).visibility==="hidden")return false;for(let p=e.parentElement;p;p=p.parentElement){if(p instanceof HTMLDetailsElement&&!p.open&&!p.querySelector(":scope>summary")?.contains(e))return false;if(Number(getComputedStyle(p).opacity)===0)return false;}return true;};
    const selectors=[".dashboard-metric p",".dashboard-metric strong",".dashboard-preset-control select",".attention-toggle",".advanced-filter-trigger",".loan-card-heading h2",".app-sidebar",".mobile-nav-wrap .nav-link",".expense-pagination-top"];
    const clipped=[...document.querySelectorAll<HTMLElement>(".dashboard-primary-metrics strong,.loan-card-values dd,.expense-budget-total,.due-task strong,.expense-card .counterparty-card-heading>strong")].filter(visible).filter(e=>{const r=document.createRange();r.selectNodeContents(e);return r.getBoundingClientRect().width>e.clientWidth+1;});
    return {width:innerWidth,theme:document.documentElement.dataset.theme,overflow:Math.max(0,document.documentElement.scrollWidth-innerWidth),visibleH1:[...document.querySelectorAll("h1")].filter(visible).length,clippedAmounts:clipped.map(e=>({class:e.className,width:e.clientWidth})),samples:selectors.map(selector=>{const e=[...document.querySelectorAll(selector)].find(visible);if(!e)return {selector,missing:true};const s=getComputedStyle(e),r=e.getBoundingClientRect();return {selector,font:s.fontSize,weight:s.fontWeight,width:r.width,height:r.height,top:r.top,color:s.color,background:s.backgroundColor};})};
  });
}
