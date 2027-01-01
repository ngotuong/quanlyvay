import { expect, test } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { installFixtures, capture, cache, login } from "../c81-fixtures";

test.skip(!capture, "Optional local evidence probe");
installFixtures();

test("C81 Evon probe on authenticated synthetic app", async ({ page }) => {
  test.setTimeout(900000);
  await login(page);
  mkdirSync(cache, { recursive: true });
  const storage = resolve(cache, "synthetic-state.json");
  await page.context().storageState({ path: storage });
  // Probe only uses our disposable test identity. No real account/browser storage is read.
  const skill = "/Users/ngotuong/.codex/skills/evondev-ui-ux";
  const source = readFileSync(resolve(skill, "scripts/probe.mjs"), "utf8");
  // Local adapter also guards a probe Range offset of -1 on text with nonbreaking spaces.
  // This preserves measurements; it changes neither installed skill nor product DOM.
  const adapted = source.replaceAll("browser.newContext({", "browser.newContext({ storageState: process.env.C81_STORAGE_STATE,")
    .replace("beforeRange.setEnd(textNode, rawLastSpace);", "beforeRange.setEnd(textNode, Math.max(0, rawLastSpace));");
  expect(adapted !== source).toBe(true);
  const script = resolve(cache, "probe.mjs");
  writeFileSync(script, adapted);
  const run = promisify(execFile);
  for (const route of ["dashboard", "loans"]) for (const theme of ["light", "dark"]) {
    const destination = resolve(cache, `probe-${route}-${theme}`);
    const query = route === "dashboard" ? "?from=2026-10-01&to=2026-10-03&preset=custom" : "?q=C81&status=ALL&sort=name";
    const args = [script, `http://127.0.0.1:3101/${route}${query}`, "--pw", process.cwd(), "--widths", "375,390,768,1024,1280,1440,1920", "--out", destination];
    if (theme === "dark") args.push("--dark"); else args.push("--sweep");
    const result = await run(process.execPath, args, { env: { ...process.env, C81_STORAGE_STATE: storage }, maxBuffer: 8 * 1024 * 1024 });
    writeFileSync(resolve(destination, "report.txt"), result.stdout);
    console.log(`C81 probe ${route} ${theme} completed: ${destination}`);
  }
});
