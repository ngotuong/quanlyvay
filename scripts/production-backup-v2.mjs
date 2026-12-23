#!/usr/bin/env node
import { mkdir, rm, writeFile, rmdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createConsistentBackup, inspectCompleteDump, readVerifiedSql } from "./lib/consistent-backup.mjs";
import { backupKey, productionRef, productionTransport } from "./lib/production-backup-adapter.mjs";
import { planRetention, verifyBackupManifest } from "./lib/backup-health.mjs";
import { backupAgeHours, newestBackup, readBackupManifests } from "./lib/backup-schedule.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const directory = join(root, ".backups");

export async function verifyBackup(entry, key) {
  const checked = await verifyBackupManifest({ manifest: entry.manifest, manifestPath: entry.path,
    expectedProjectRef: productionRef, maxAgeHours: 24 });
  if (entry.manifest.dumpLayout === "SINGLE_PG_DUMP_V1") {
    if (entry.manifest.files.length !== 1) throw new Error("Single dump layout has unexpected files");
    const sql = await readVerifiedSql(join(dirname(entry.path), checked.checkedFiles[0].path), key);
    const metadata = inspectCompleteDump(sql);
    if (metadata.migrationVersion !== entry.manifest.migrationVersion
      || Object.keys(metadata.rowCounts).length !== Object.keys(entry.manifest.rowCounts ?? {}).length
      || Object.entries(metadata.rowCounts).some(([table, count]) => entry.manifest.rowCounts?.[table] !== count)) throw new Error("Snapshot metadata mismatch");
  } else {
    // Preserve legacy multi-file recovery points. Authenticate and check their SQL shape independently.
    for (const file of checked.checkedFiles) {
      const sql = await readVerifiedSql(join(dirname(entry.path), file.path), key);
      if (!/^SET statement_timeout = 0;$/m.test(sql) || !/^(CREATE SCHEMA |COPY )/m.test(sql)
        || /Timeout while shutting down PostHog|^\s*\{.*"_tag"\s*:\s*"Error"/m.test(sql)) throw new Error("Legacy SQL shape invalid");
    }
  }
  return { ok: true, backupId: checked.backupId, migrationVersion: checked.migrationVersion,
    ageHours: checked.ageHours, files: checked.checkedFiles.length, layout: entry.manifest.dumpLayout ?? "LEGACY_MULTI_DUMP" };
}

export async function withBackupLock(lock, operation) {
  // A crashed process needs operator inspection. Never reclaim another invocation's directory.
  try { await mkdir(lock, { mode: 0o700 }); }
  catch (error) {
    if (error.code !== "EEXIST") throw error;
    throw new Error("Backup lock active or needs operator inspection");
  }
  try {
    await writeFile(join(lock, "pid"), String(process.pid), { flag: "wx", mode: 0o600 });
    return await operation();
  } finally { await rm(join(lock, "pid"), { force: true }); await rmdir(lock); }
}

export async function main(command = process.argv[2] ?? "ensure", afterVerify) {
  if (!["ensure", "run", "check"].includes(command)) throw new Error("Use ensure, run or check");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  return withBackupLock(join(directory, ".production-backup.lock"), async () => {
    const threshold = Number(process.env.QLV_BACKUP_THRESHOLD_HOURS ?? 20);
    if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 24) throw new Error("Invalid backup threshold");
    let entries = await readBackupManifests(directory);
    const latest = newestBackup(entries);
    const key = backupKey();
    if (command === "check" || (command === "ensure" && latest && backupAgeHours(latest.manifest) < threshold)) {
      if (!latest) throw new Error("No backup found");
      const result = await verifyBackup(latest, key);
      if (command === "ensure") await afterVerify?.(latest);
      console.log(JSON.stringify({ ...result, action: command === "check" ? "checked" : "not-due" }));
      return;
    }
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
    const result = await createConsistentBackup({ directory, backupId: `qlv-prod-${stamp}`, projectRef: productionRef,
      key, transport: productionTransport(root) });
    const checked = await verifyBackup({ path: join(result.destination, "backup.manifest.json"), manifest: result.manifest }, key);
    await afterVerify?.({ path: join(result.destination, "backup.manifest.json"), manifest: result.manifest });
    entries = await readBackupManifests(directory);
    const retention = planRetention(entries.map(entry => entry.manifest), { daily: 7, weekly: 4, monthly: 12 });
    console.log(JSON.stringify({ ...checked, action: "created", retentionDryRun: { kept: retention.keep.length, candidates: retention.candidates.length } }));
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => { console.error("Production backup failed; no credentials or SQL logged. Check checkpoint runbook."); process.exitCode = 1; });
}
