import { spawn } from "node:child_process";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createBackupManifest, verifyBackupManifest } from "./backup-health.mjs";

const cryptoScript = fileURLToPath(new URL("../backup-crypto.mjs", import.meta.url));
export const consistentDumpArgs = [
  "--format=plain", "--quote-all-identifiers", "--no-password",
  ...["auth", "private", "public", "supabase_migrations"].map(name => `--schema=${name}`),
];

// Metadata comes from the dump's COPY records, never a later live-database query.
export function inspectCompleteDump(sql) {
  if (sql.includes("\0") || /Timeout while shutting down PostHog|^\s*\{.*"_tag"\s*:\s*"Error"/m.test(sql)) {
    throw new Error("Invalid complete dump payload");
  }
  if (!/^SET statement_timeout = 0;$/m.test(sql)
    || !/^-- PostgreSQL database dump complete$/m.test(sql)) throw new Error("Incomplete pg_dump");
  for (const schema of ["auth", "private", "public", "supabase_migrations"]) {
    if (!sql.includes(`CREATE SCHEMA "${schema}";`)) throw new Error(`Missing dump schema: ${schema}`);
  }
  const rowCounts = {};
  const versions = [];
  const lines = sql.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const copy = lines[index].match(/^COPY "(auth|private|public|supabase_migrations)"\."([a-z_]+)" \(([^)]+)\) FROM stdin;$/);
    if (!copy) continue;
    const table = `${copy[1]}.${copy[2]}`;
    if (table in rowCounts) throw new Error("Duplicate COPY table");
    rowCounts[table] = 0;
    const versionIndex = copy[3].split(", ").indexOf('"version"');
    for (index++; index < lines.length && lines[index] !== "\\."; index++) {
      rowCounts[table]++;
      if (table === "supabase_migrations.schema_migrations") {
        const version = lines[index].split("\t")[versionIndex];
        if (!/^\d{14}$/.test(version ?? "")) throw new Error("Invalid migration version in dump");
        versions.push(version);
      }
    }
    if (index === lines.length) throw new Error("Truncated COPY records");
  }
  for (const table of ["auth.users", "public.profiles", "public.loans", "public.transactions", "supabase_migrations.schema_migrations"]) {
    if (!(table in rowCounts)) throw new Error(`Missing dump table: ${table}`);
  }
  if (!versions.length) throw new Error("Missing migration history");
  return { migrationVersion: versions.sort().at(-1), rowCounts };
}

function completion(child, stage) {
  return new Promise((resolveExit, reject) => {
    child.on("error", () => reject(new Error(`Backup subprocess unavailable: ${stage}`)));
    child.on("close", code => code === 0 ? resolveExit() : reject(new Error(`Backup subprocess failed: ${stage}`)));
    // Never forward stderr: libpq/pg_dump diagnostics can contain connection details.
    child.stderr?.resume();
  });
}

async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const closed = new Promise(resolveClose => child.once("close", resolveClose));
  child.kill("SIGKILL");
  await closed;
}

export async function readVerifiedSql(ciphertext, key, timeoutMs = 120000) {
  const child = spawn(process.execPath, [cryptoScript, "decrypt", ciphertext, "-"], {
    env: { ...process.env, QLV_BACKUP_KEY_BASE64: key }, stdio: ["ignore", "pipe", "pipe"],
  });
  const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
  let size = 0;
  const chunks = [];
  try {
    await Promise.all([completion(child, "GCM verification"), (async () => {
      for await (const chunk of child.stdout) {
        size += chunk.length;
        if (size > 256 * 1024 * 1024) throw new Error("Dump exceeds 256 MiB verification budget");
        chunks.push(chunk);
      }
    })()]);
    // Do not expose or inspect unverified plaintext until GCM final authentication succeeds.
    return Buffer.concat(chunks).toString("utf8");
  } finally { clearTimeout(timer); await stop(child); }
}

// Single-snapshot engine used by the C128 production entrypoint and local rehearsals.
// Caller supplies a trusted pg_dump transport (native executable or guarded docker exec).
export async function createConsistentBackup({ directory, backupId, projectRef, key,
  transport, timeoutMs = 120000, onDumpChunk }) {
  if (!/^qlv-[a-zA-Z0-9-]+$/.test(backupId)) throw new Error("Invalid backup ID");
  if (Buffer.from(key ?? "", "base64").length !== 32) throw new Error("Invalid backup encryption key");
  const createdAt = new Date().toISOString();
  const partial = resolve(directory, `.${backupId}.partial`);
  const destination = resolve(directory, backupId);
  await mkdir(partial, { mode: 0o700 });
  const ciphertext = join(partial, "database-complete.sql.qlvbak");
  let dump, encrypt, timer;
  try {
    dump = spawn(transport.command, [...transport.args, ...consistentDumpArgs], {
      env: transport.env ?? process.env, stdio: ["ignore", "pipe", "pipe"],
    });
    encrypt = spawn(process.execPath, [cryptoScript, "encrypt", "-", ciphertext], {
      env: { ...process.env, QLV_BACKUP_KEY_BASE64: key }, stdio: ["pipe", "ignore", "pipe"],
    });
    timer = setTimeout(() => { dump.kill("SIGKILL"); encrypt.kill("SIGKILL"); }, timeoutMs);
    const pipe = new Promise((resolvePipe, reject) => {
      dump.stdout.on("error", () => reject(new Error("Dump stream failed")));
      encrypt.stdin.on("error", () => reject(new Error("Encryption stream failed")));
      dump.stdout.on("data", () => {
        try { onDumpChunk?.(); } catch { reject(new Error("Dump observer failed")); }
      });
      encrypt.stdin.on("finish", resolvePipe);
      dump.stdout.pipe(encrypt.stdin);
    });
    await Promise.all([completion(dump, "pg_dump"), completion(encrypt, "encryption"), pipe]);
    const metadata = inspectCompleteDump(await readVerifiedSql(ciphertext, key, timeoutMs));
    const manifestPath = join(partial, "backup.manifest.json");
    const manifest = await createBackupManifest({ manifestPath, backupId, createdAt, projectRef,
      ...metadata, filePaths: [ciphertext] });
    manifest.dumpLayout = "SINGLE_PG_DUMP_V1";
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    await verifyBackupManifest({ manifest, manifestPath, expectedProjectRef: projectRef, maxAgeHours: 1 });
    await rename(partial, destination);
    return { manifest, destination };
  } catch (error) {
    await Promise.all([stop(dump), stop(encrypt)]);
    // Only this invocation's validated partial directory; never existing backup directories.
    await rm(partial, { recursive: true, force: true });
    throw error;
  } finally { clearTimeout(timer); }
}
