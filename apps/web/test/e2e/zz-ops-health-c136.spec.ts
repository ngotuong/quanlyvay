import { execFileSync } from "node:child_process";
import { test, expect } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import globalSetup from "./global-setup";
import { localSupabaseEnvironment, resetLocalDatabase } from "./helpers";

test("C136 backup error and stale heartbeat show only to owner, concurrent alert is unique", async ({ page, request }) => {
  test.setTimeout(240000);
  if (process.env.E2E_DATABASE_PREPARED === "true") resetLocalDatabase();
  await globalSetup();
  const local = localSupabaseEnvironment();
  const admin = createClient(local.API_URL,local.SECRET_KEY || local.SERVICE_ROLE_KEY,{auth:{persistSession:false}});
  await admin.from("profiles").update({must_change_password:false}).in("username",["c6_owner_e2e","c13_editor_e2e"]).throwOnError();
  const endpoint = "/api/ops/heartbeat";
  const post = (data:object) => request.post(endpoint,{data,headers:{Authorization:"Bearer test-only-synthetic-ops-heartbeat-key"}});
  expect((await request.post(endpoint,{data:{}})).status()).toBe(401);
  expect((await post({kind:"unknown",ok:true})).status()).toBe(400);
  expect((await post({kind:"backup",ok:false,code:"MIRROR_FAILED"})).status()).toBe(204);
  const runs = await Promise.all([1,2].map(()=>admin.rpc("generate_ops_alerts").throwOnError()));
  expect(runs.map(r=>r.data).sort()).toEqual([0,1]);
  const login = async (username:string,password:string) => {
    await page.goto("/login");
    await page.getByLabel("Tên đăng nhập").fill(username);
    await page.getByLabel("Mật khẩu",{exact:true}).fill(password);
    await page.getByRole("button",{name:"Đăng nhập",exact:true}).click();
    await expect(page).toHaveURL(/dashboard/);
  };
  await page.setViewportSize({width:375,height:812});
  await login("c6_owner_e2e","OwnerE2eTemp123");
  await expect(page.getByText(/Chưa xác minh bản sao thứ hai/)).toBeVisible();
  await page.context().clearCookies();
  await login("c13_editor_e2e","EditorE2eTemp123");
  await expect(page.getByText("Sức khỏe hệ thống")).toHaveCount(0);
  expect((await post({kind:"backup",ok:true})).status()).toBe(204);
  const project = process.env.CI === "true" ? "QuanLyVayCaNhan" : "QuanLyVayCaNhan-C20-test";
  const container = "supabase_db_" + project;
  expect(execFileSync("docker",["inspect","--format",'{{index .Config.Labels "com.supabase.cli.project"}}',container],{encoding:"utf8"}).trim()).toBe(project);
  execFileSync("docker",["exec",container,"psql","-X","-U","postgres","-d","postgres","-v","ON_ERROR_STOP=1","-c",
    "update public.ops_heartbeats set last_ok_at=now()-interval '4 hours' where kind='google_sync'"]);
  await page.context().clearCookies();
  await login("c6_owner_e2e","OwnerE2eTemp123");
  await expect(page.getByText(/Đồng bộ Google Sheets · Quá hạn/)).toBeVisible();
  expect((await post({kind:"google_sync",ok:true})).status()).toBe(204);
  await page.reload();
  await expect(page.getByText("Tổng quan",{exact:true}).first()).toBeAttached();
  await expect(page.getByText("Sức khỏe hệ thống")).toHaveCount(0);
});
