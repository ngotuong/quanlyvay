import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { createConsistentBackup } from "./lib/consistent-backup.mjs";
import { createBackupManifest } from "./lib/backup-health.mjs";
import { productionRef } from "./lib/production-backup-adapter.mjs";
import { verifyBackup, withBackupLock } from "./production-backup-v2.mjs";

const key = Buffer.alloc(32, 9).toString("base64");
const complete = `SET statement_timeout = 0;\n` + ["auth", "private", "public", "supabase_migrations"].map(s => `CREATE SCHEMA "${s}";`).join("\n") + "\n"
  + ["auth.users", "public.profiles", "public.loans", "public.transactions", "supabase_migrations.schema_migrations"].map(t => {
    const [s, n] = t.split(".");return `COPY "${s}"."${n}" ("${n === 'schema_migrations' ? 'version' : 'id'}") FROM stdin;\n${n === 'schema_migrations' ? '20261128170000\n' : ''}\\.\n`;
  }).join("") + "-- PostgreSQL database dump complete\n";

test("new backup reader checks authenticated dump metadata against its manifest", async () => {
  const directory = await mkdtemp(join(process.cwd(), ".cache/c128-reader-"));
  try {
    const result = await createConsistentBackup({ directory, backupId: "qlv-prod-20261129T000000Z", key, projectRef: productionRef,
      transport: { command: process.execPath, args: ["-e", `process.stdout.write(${JSON.stringify(complete)})`, "--"] } });
    const entry = { path: join(result.destination, "backup.manifest.json"), manifest: result.manifest };
    assert.equal((await verifyBackup(entry, key)).layout, "SINGLE_PG_DUMP_V1");
    entry.manifest.rowCounts["auth.users"]++;
    await assert.rejects(verifyBackup(entry, key), /Snapshot metadata mismatch/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("reader still authenticates legacy multi-file recovery points", async () => {
  const directory = await mkdtemp(join(process.cwd(), ".cache/c128-legacy-"));
  try {
    const files = [];
    for (const name of ["app-schema", "app-data", "auth-schema", "auth-data", "migrations-schema", "migrations-data"]) {
      const file = join(directory, `${name}.sql.qlvbak`);files.push(file);
      const sql = name.endsWith("schema") ? 'SET statement_timeout = 0;\nCREATE SCHEMA public;\n' : 'SET statement_timeout = 0;\nCOPY public.fake(id) FROM stdin;\n\\.\n';
      execFileSync(process.execPath, ["scripts/backup-crypto.mjs", "encrypt", "-", file], { input: sql, env: { ...process.env, QLV_BACKUP_KEY_BASE64: key } });
    }
    const manifestPath = join(directory, "backup.manifest.json");
    const manifest = await createBackupManifest({ manifestPath, backupId: "qlv-legacy", projectRef: productionRef, migrationVersion: "20261128170000", filePaths: files });
    assert.equal((await verifyBackup({ path: manifestPath, manifest }, key)).files, 6);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("backup lock rejects overlapping invocations and is released after failures", async () => {
  const directory = await mkdtemp(join(process.cwd(), ".cache/c128-lock-"));
  const lock = join(directory, "lock");
  try {
    await withBackupLock(lock, async () => {
      await assert.rejects(withBackupLock(lock, () => assert.fail("Must not run")), /Backup lock/);
      assert.deepEqual(await readdir(lock), ["pid"]);
    });
    await assert.rejects(withBackupLock(lock, () => { throw new Error("Synthetic failure"); }), /Synthetic failure/);
    assert.deepEqual(await readdir(directory), []);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
