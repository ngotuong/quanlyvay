#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { main } from "./production-backup-v2.mjs";
import { driveFolder, mirrorVerified, reportBackup, runMonitored } from "./lib/ops-mirror.mjs";

const state = fileURLToPath(new URL("../.backups/.c136-reported",import.meta.url));
const config = new URL("../.backups/.c136-drive.json",import.meta.url);
const result = await runMonitored({
  command: process.argv[2] ?? "ensure", backup: main, notify: reportBackup,
  mirror: async entry => mirrorVerified(entry, await driveFolder(JSON.parse(await readFile(config,"utf8")))),
  previous: async () => readFile(state,"utf8").catch(error => {
    if (error.code !== "ENOENT") throw error;
    return null;
  }),
  remember: value => writeFile(state,value,{mode:0o600}),
});
if (!result.ok) {
  console.error(JSON.stringify(result));
  process.exitCode = 1;
}
