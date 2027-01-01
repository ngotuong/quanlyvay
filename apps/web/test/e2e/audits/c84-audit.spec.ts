import { expect, test } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { installFixtures, out, cache, base, login } from "../c84-fixtures";

test.skip(process.env.C84_EVON !== "true", "Opt-in Evon rendered evidence");
installFixtures();

test("C84 Evon fixed/sweep evidence", async ({ page }) => {
  test.setTimeout(1200000);
  mkdirSync(out, { recursive: true }); mkdirSync(cache, { recursive: true }); await login(page);
  await page.context().storageState({ path: resolve(cache, "synthetic-storage.json") });
  const original = readFileSync("/Users/ngotuong/.codex/skills/evondev-ui-ux/scripts/probe.mjs", "utf8"); expect(original.split("await browser.newContext({").length - 1).toBe(3);
  writeFileSync(resolve(cache, "probe.mjs"), original.replaceAll("await browser.newContext({", "await browser.newContext({ storageState: process.env.C84_STORAGE_STATE,"));
  for (const route of ["counterparties","expenses","notifications","settings"]) for (const dark of [false,true]) {
    const probeOut = resolve(cache, `evon-${route}-${dark ? "dark" : "light"}`);
    const args = [resolve(cache,"probe.mjs"),`${base}/${route}`,"--pw",dirname(createRequire(createRequire(resolve(process.cwd(),"package.json")).resolve("@playwright/test/package.json")).resolve("playwright/package.json")),"--widths","375,390,768,1024,1440","--wait","300","--out",probeOut];
    if (dark) args.push("--dark"); else args.push("--sweep","1440,375,20");
    const log = await new Promise<string>((done,reject) => { const child=spawn(process.execPath,args,{env:{...process.env,C84_STORAGE_STATE:resolve(cache,"synthetic-storage.json")}}); let output=""; child.stdout.on("data",d=>output+=d); child.stderr.on("data",d=>output+=d); child.on("error",reject); child.on("close",code=>code===0?done(output):reject(new Error(`Evon ${route} ${code}`))); });
    writeFileSync(resolve(out,`evon-${route}-${dark?"dark":"light"}.txt`),log.replaceAll(cache,".cache/c84"));
  }
});
