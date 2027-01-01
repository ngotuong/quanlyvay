import { expect, test } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { installFixtures, base, out, cache, loanId, login } from "../c90-fixtures";

test.skip(process.env.C90_EVON !== "true", "Opt-in visual probe");
installFixtures();

test("C90 Evon detail fixed/sweep evidence", async ({ page, context }) => {
  test.setTimeout(240000); await login(page); mkdirSync(cache, { recursive: true }); mkdirSync(out, { recursive: true });
  await context.storageState({ path: resolve(cache, "synthetic-storage.json") });
  const original = readFileSync("/Users/ngotuong/.codex/skills/evondev-ui-ux/scripts/probe.mjs", "utf8"); expect(original.split("await browser.newContext({").length - 1).toBe(3);
  writeFileSync(resolve(cache, "probe.mjs"), original.replaceAll("await browser.newContext({", "await browser.newContext({storageState: process.env.C90_STORAGE_STATE,"));
  const req = createRequire(resolve(process.cwd(), "package.json")), pw = dirname(createRequire(req.resolve("@playwright/test/package.json")).resolve("playwright/package.json"));
  for (const dark of [false, true]) {
    const name = `detail-${dark ? "dark" : "light"}`; const args = [resolve(cache, "probe.mjs"), `${base}/loans/${loanId}`, "--pw", pw, "--widths", "375,390,768,1024,1280,1440,1920", "--wait", "300", "--out", resolve(cache, `evon-${name}`)]; if (dark) args.push("--dark"); else args.push("--sweep", "1440,375,20");
    const result = await new Promise<{ code: number | null; log: string }>((done, reject) => { const child = spawn(process.execPath, args, { env: { ...process.env, C90_STORAGE_STATE: resolve(cache, "synthetic-storage.json") } }); let log = ""; child.stdout.on("data", d => { log += d; }); child.stderr.on("data", d => { log += d; }); child.on("error", reject); child.on("close", code => done({ code, log })); });
    writeFileSync(resolve(out, `evon-${name}.txt`), result.log.replaceAll(cache, ".cache/c90")); writeFileSync(resolve(out, `evon-${name}.json`), readFileSync(resolve(cache, `evon-${name}/report.json`), "utf8").replaceAll(resolve(process.cwd(), "../.."), "[repository]")); expect(result.code).toBe(0);
  }
});
