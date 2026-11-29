import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readdir, rm, readFile, writeFile } from "node:fs/promises";
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { consistentDumpArgs, createConsistentBackup, inspectCompleteDump } from "./lib/consistent-backup.mjs";

await mkdir(join(process.cwd(), ".cache"), { recursive: true });

const sql = `SET statement_timeout = 0;
CREATE SCHEMA "auth";
CREATE SCHEMA "private";
CREATE SCHEMA "public";
CREATE SCHEMA "supabase_migrations";
COPY "auth"."users" ("id") FROM stdin;
fake-user
\\.
COPY "public"."profiles" ("user_id") FROM stdin;
fake-user
\\.
COPY "public"."loans" ("id") FROM stdin;
\\.
COPY "public"."transactions" ("id") FROM stdin;
\\.
COPY "supabase_migrations"."schema_migrations" ("version", "statements") FROM stdin;
20261128170000\t{"synthetic\\nstatement"}
20261128130000\t{}
\\.
-- PostgreSQL database dump complete
`;

test("complete dump metadata comes from COPY rows in one archive, including empty tables", () => {
  const result = inspectCompleteDump(sql);
  assert.equal(result.migrationVersion, "20261128170000");
  assert.equal(result.rowCounts["auth.users"], 1);
  assert.equal(result.rowCounts["public.loans"], 0);
  assert.equal(result.rowCounts["supabase_migrations.schema_migrations"], 2);
  assert(!consistentDumpArgs.includes("--schema-only"));
  assert(!consistentDumpArgs.includes("--data-only"));
  assert(!consistentDumpArgs.includes("--no-privileges"));
});

test("complete SQL gate rejects missing schemas, incomplete COPY/trailer and CLI contamination", () => {
  for (const invalid of [sql.replace('CREATE SCHEMA "auth";', ''), sql.replace('-- PostgreSQL database dump complete', ''),
    sql.replace('20261128170000', 'wrong'), sql + '\0', sql + 'Timeout while shutting down PostHog',
    sql.replace('COPY "auth"."users"', 'COPY "auth"."other"')]) assert.throws(() => inspectCompleteDump(invalid));
});

test("candidate engine invokes one dump, encrypts it and publishes snapshot-derived metadata", async () => {
  const directory = await mkdtemp(join(process.cwd(), ".cache/c126-unit-"));
  try {
    const { manifest, destination } = await createConsistentBackup({ directory, backupId: "qlv-unit-good",
      projectRef: "synthetic", key: Buffer.alloc(32, 7).toString("base64"),
      transport: { command: process.execPath, args: ["-e", `process.stdout.write(${JSON.stringify(sql)})`, "--"] } });
    assert.equal(manifest.files.length, 1);
    assert.equal(manifest.dumpLayout, "SINGLE_PG_DUMP_V1");
    assert.equal(manifest.migrationVersion, "20261128170000");
    const encrypted = await readFile(join(destination, manifest.files[0].path));
    assert.equal(encrypted.subarray(0, 8).toString(), "QLVBAK01");
    assert(!encrypted.includes(Buffer.from("fake-user")));
    await assert.rejects(createConsistentBackup({ directory, backupId: "qlv-unit-good", projectRef: "synthetic",
      key: Buffer.alloc(32, 7).toString("base64"),
      transport: { command: process.execPath, args: ["-e", `process.stdout.write(${JSON.stringify(sql)})`, "--"] } }));
    assert.deepEqual(await readFile(join(destination, manifest.files[0].path)), encrypted, "Existing backup is never overwritten");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("timeout and unavailable pg_dump remain fail-closed with no partial publication", async () => {
  const directory = await mkdtemp(join(process.cwd(), ".cache/c126-unit-"));
  try {
    for (const transport of [{ command: process.execPath, args: ["-e", "setInterval(()=>{},1000)", "--"] },
      { command: join(directory, "missing-pg-dump"), args: [] }]) {
      await assert.rejects(createConsistentBackup({ directory, backupId: "qlv-unit-timeout", projectRef: "synthetic",
        key: Buffer.alloc(32, 7).toString("base64"), timeoutMs: 100, transport }));
      assert.deepEqual(await readdir(directory), []);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("ciphertext tampering is rejected by GCM before a restore is authorized", async () => {
  const directory = await mkdtemp(join(process.cwd(), ".cache/c126-unit-"));
  const crypto = new URL("./backup-crypto.mjs", import.meta.url).pathname;
  const env = { ...process.env, QLV_BACKUP_KEY_BASE64: Buffer.alloc(32, 7).toString("base64") };
  try {
    const ciphertext = join(directory, "synthetic.sql.qlvbak");
    execFileSync(process.execPath, [crypto, "encrypt", "-", ciphertext], { input: sql, env });
    const bytes = await readFile(ciphertext); bytes[bytes.length - 1] ^= 1;
    await writeFile(ciphertext, bytes);
    const result = spawnSync(process.execPath, [crypto, "decrypt", ciphertext, "/dev/null"], { env, encoding: "utf8" });
    assert.notEqual(result.status, 0);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("dump failure and malformed output cannot publish a backup or leak subprocess stderr", async () => {
  const directory = await mkdtemp(join(process.cwd(), ".cache/c126-unit-"));
  try {
    for (const program of ['process.stderr.write("secret-connection");process.exit(1)', 'process.stdout.write("incomplete")']) {
      await assert.rejects(createConsistentBackup({ directory, backupId: "qlv-unit-fail", projectRef: "synthetic",
        key: Buffer.alloc(32, 7).toString("base64"), transport: { command: process.execPath, args: ["-e", program, "--"] } }),
      error => !error.message.includes("secret-connection"));
      assert.deepEqual(await readdir(directory), []);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});
