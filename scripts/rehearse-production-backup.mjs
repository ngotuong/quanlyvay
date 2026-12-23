#!/usr/bin/env node
// C128: decrypt only into memory and an offline, tmpfs-only disposable container.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertOfflineRestoreContainer, backupKey, postgresImage, productionRef } from "./lib/production-backup-adapter.mjs";
import { readVerifiedSql } from "./lib/consistent-backup.mjs";
import { downloadedMirror } from "./lib/ops-mirror.mjs";
import { verifyBackup } from "./production-backup-v2.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const backupId = process.argv[2];
if (!/^qlv-prod-\d{8}T\d{6}Z$/.test(backupId ?? "")) throw new Error("Explicit validated Production backup ID required");
const mirror = process.argv[3] === "--mirror-download";
if (process.argv.length !== (mirror ? 4 : 3)) throw new Error("Unexpected restore arguments");
const backups = join(root, ".backups");
const download = mirror ? await downloadedMirror(backups, backupId) : null;
const manifestPath = download?.path ?? join(backups, backupId, "backup.manifest.json");
const manifest = download?.manifest ?? JSON.parse(await readFile(manifestPath, "utf8"));
if (manifest.projectRef !== productionRef || manifest.dumpLayout !== "SINGLE_PG_DUMP_V1") throw new Error("Unexpected recovery point");
const key = backupKey();
await verifyBackup({ path: manifestPath, manifest }, key);
const plaintext = await readVerifiedSql(join(dirname(manifestPath), manifest.files[0].path), key);
const container = `qlv-c128-restore-${randomBytes(6).toString("hex")}`;
let created = false;
function command(args, input, env = process.env) {
  const result = spawnSync("docker", args, { input, env, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024, timeout: 180000 });
  if (result.status !== 0) {
    // Only allow bounded diagnostic classes; never expose SQL, row values, names or credentials.
    const diagnostic = /must be able to SET ROLE/.test(result.stderr ?? "") ? "owner-role"
      : /already exists/.test(result.stderr ?? "") ? "existing-object"
        : /does not exist/.test(result.stderr ?? "") ? "missing-object"
          : /violates foreign key/.test(result.stderr ?? "") ? "foreign-key"
            : /permission denied|must be owner/.test(result.stderr ?? "") ? "permission"
              : /syntax error|invalid command/.test(result.stderr ?? "") ? "syntax"
                : /terminating connection|server closed|shutdown|connection.*failed/.test(result.stderr ?? "") ? "connection" : "execution";
    const sqlstate = result.stderr?.match(/ERROR:\s+([0-9A-Z]{5})\b/)?.[1] ?? "unknown";
    throw new Error(`Offline rehearsal command failed (${diagnostic}, sqlstate=${sqlstate}, exit=${result.status}, code=${result.error?.code ?? 'none'})`);
  }
  return result.stdout.trim();
}
function sql(input) {
  return command(["exec", "-i", container, "psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=sqlstate", "-U", "supabase_admin", "-d", "qlv_c128_restore"], input);
}
const started = Date.now();
try {
  command(["run", "-d", "--name", container, "--label", "qlv.checkpoint=C128", "--network", "none", "--log-driver", "none",
    "--tmpfs", "/var/lib/postgresql/data:rw,nosuid,noexec,size=1g", "--env", "POSTGRES_PASSWORD", postgresImage], undefined,
  { ...process.env, POSTGRES_PASSWORD: randomBytes(32).toString("hex") });
  created = true;
  assertOfflineRestoreContainer(JSON.parse(command(["inspect", container]))[0]);
  command(["exec", container, "sh", "-c", 'i=0; while :; do read -r process_name </proc/1/comm; case "$process_name" in postgres|.postgres-wrapp) if pg_isready -U supabase_admin -d postgres >/dev/null 2>&1; then exit 0; fi;; esac; i=$((i+1)); [ $i -lt 150 ] || exit 1; sleep 0.2; done']);
  command(["exec", container, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", "supabase_admin", "-d", "postgres", "-c", "create database qlv_c128_restore owner postgres;"]);
  sql('drop schema public; create schema extensions; create extension pgcrypto with schema extensions; create extension citext with schema extensions; create extension "uuid-ossp" with schema extensions;');
  const restoreStarted = Date.now();
  sql(plaintext);
  const restoreMs = Date.now() - restoreStarted;
  for (const [table, expected] of Object.entries(manifest.rowCounts)) {
    const [schema, name] = table.split(".");
    if (!/^(auth|private|public|supabase_migrations)$/.test(schema) || !/^[a-z_]+$/.test(name)) throw new Error("Unsafe metadata table");
    if (Number(sql(`select count(*) from "${schema}"."${name}";`)) !== expected) throw new Error("Restore row-count mismatch");
  }
  if (sql("select max(version) from supabase_migrations.schema_migrations;") !== manifest.migrationVersion) throw new Error("Restored migration mismatch");
  sql(`do $$ declare c record; condition text; nonnull text; bad boolean; begin
    for c in select * from pg_constraint where contype='f' and connamespace in ('public'::regnamespace,'auth'::regnamespace,'private'::regnamespace) loop
      select string_agg(format('s.%I=t.%I',a.attname,b.attname),' and '),string_agg(format('s.%I is not null',a.attname),' and ')
        into condition,nonnull from unnest(c.conkey,c.confkey) k(a,b)
        join pg_attribute a on a.attrelid=c.conrelid and a.attnum=k.a join pg_attribute b on b.attrelid=c.confrelid and b.attnum=k.b;
      execute format('select exists(select 1 from %s s where %s and not exists(select 1 from %s t where %s))',c.conrelid::regclass,nonnull,c.confrelid::regclass,condition) into bad;
      if bad then raise exception 'Restore orphan'; end if;
    end loop; end $$;`);
  if (sql("select count(*) from public.transactions where amount_vnd<=0;") !== "0") throw new Error("Non-positive transaction invariant");
  if (sql("select count(*) from public.profiles where password_reset_generation<0;") !== "0") throw new Error("Reset generation invariant");
  const ready = "select user_id from public.profiles where is_active and not must_change_password order by (role='OWNER') desc limit 1";
  if (sql(`select exists(${ready});`) !== "t") throw new Error("No ready profile for RLS smoke");
  const claim = `select set_config('request.jwt.claim.sub',(${ready})::text,false);`;
  // Consume private query results in memory; print only aggregate pass/fail evidence.
  const calculated = sql(`${claim} select coalesce(bool_and((public.calculate_loan(id,(now() at time zone 'Asia/Ho_Chi_Minh')::date)->>'principalOutstandingVnd')::numeric>=0),true) from public.loans;`);
  if (calculated.split("\n").at(-1) !== "t") throw new Error("Financial calculation invariant");
  const total = sql("select count(*) from public.loans;");
  const visible = sql(`${claim} set role authenticated; select count(*) from public.loans;`).split("\n").at(-1);
  if (visible !== total) throw new Error("Restored authenticated RLS mismatch");
  const blocked = sql(`begin; ${claim} update public.profiles set must_change_password=true where user_id=auth.uid(); set local role authenticated; select count(*) from public.loans; rollback;`).split("\n").at(-1);
  if (blocked !== "0") throw new Error("Reset gate RLS invariant");
  if (sql("select count(*) from information_schema.role_table_grants where table_schema='public' and grantee in ('anon','authenticated') and privilege_type in ('TRUNCATE','TRIGGER','REFERENCES','MAINTAIN');") !== "0") throw new Error("Restored dangerous ACL");
  console.log(JSON.stringify({ checkpoint: mirror ? "C136" : "C128", source: mirror ? "mirror-download" : "primary", backupId, migrationVersion: manifest.migrationVersion,
    layout: manifest.dumpLayout, gcmAndMetadata: "PASS", rowCounts: "PASS", foreignKeys: "PASS", authProfileResetGate: "PASS",
    rlsAndAcl: "PASS", calculationAllLoans: "PASS", transactionInvariant: "PASS", restoreMs, totalMs: Date.now() - started,
    networkIsolated: true, dataOnTmpfs: true, privateDataPrinted: false }));
} finally {
  if (created) {
    const label = command(["inspect", "--format", '{{index .Config.Labels "qlv.checkpoint"}}', container]);
    if (label !== "C128") throw new Error("Refuse cleanup of unexpected container");
    command(["rm", "-f", container]);
    console.log("Removed only the offline C128 rehearsal container and its tmpfs database; encrypted source backup retained.");
  }
}
