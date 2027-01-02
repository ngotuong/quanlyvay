// Opt-in C126 rehearsal: schema-only input from the guarded local test project;
// all data are generated here in newly created databases. Never uses linked/remote config.
import { seedTransfer, reproduceRegression, undoTransfer } from "./lib/portfolio-rehearsal.mjs";
import { seedOverdrafts, verifyOverdrafts } from "./lib/overdraft-rehearsal.mjs";
import { seedInvestments, mutateInvestment, verifyInvestments } from "./lib/investment-rehearsal.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createConsistentBackup } from "./lib/consistent-backup.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const container = "supabase_db_QuanLyVayCaNhan-C20-test";
const label = execFileSync("docker", ["inspect", "--format", '{{index .Config.Labels "com.supabase.cli.project"}}', container], { encoding: "utf8" }).trim();
assert.equal(label, "QuanLyVayCaNhan-C20-test", "Refuse non-disposable project");
const nonce = randomBytes(4).toString("hex");
const source = `qlv_c126_source_${nonce}`;
const restored = `qlv_c126_restored_${nonce}`;
const created = [];
const started = Date.now();
await mkdir(join(root, ".cache"), { recursive: true });
const directory = await mkdtemp(join(root, ".cache/c126-rehearsal-"));
const key = randomBytes(32).toString("base64"); // Synthetic-only, ephemeral; never persisted.
const user = "10000000-0000-0000-0000-000000000126";
const party = "20000000-0000-0000-0000-000000000126";
const loan = "30000000-0000-0000-0000-000000000126";

function docker(args, input) {
  return execFileSync("docker", ["exec", "-i", container, ...args], {
    input, encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"], timeout: 120000,
  });
}
function sql(database, input) {
  assert(database === "postgres" || created.includes(database), "Refuse unexpected database");
  return docker(["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-U", "supabase_admin", "-d", database], input).trim();
}
function bootstrap(database) {
  sql(database, 'drop schema public; create schema extensions; create extension pgcrypto with schema extensions; create extension citext with schema extensions; create extension "uuid-ossp" with schema extensions;');
}
const checks = await readFile(new URL("./lib/restore-portfolio.sql", import.meta.url), "utf8");
function checkPortfolio(database, calculation, denial) {
  const report = JSON.parse(sql(database, checks));
  assert.deepEqual(report, {
    portfolioCalculation: calculation, transferredSourceDenied: denial, dashboardReminderMonth: "PASS",
  });
  assert.equal(sql(database, `select must_change_password from public.profiles where user_id='${user}';`), "f");
  return report;
}
const calculation = `set request.jwt.claim.sub='${user}'; select public.calculate_loan('${loan}',date '2026-11-15')::text;`;
try {
  // Read schema only, not user/financial rows from the existing local test database.
  const schema = docker(["pg_dump", "-U", "supabase_admin", "-d", "postgres", "--schema-only", "--quote-all-identifiers",
    "--schema=auth", "--schema=private", "--schema=public", "--schema=supabase_migrations"]);
  for (const name of [source, restored]) {
    assert(/^qlv_c126_(source|restored)_[a-f0-9]{8}$/.test(name));
    sql("postgres", `create database ${name};`);
    created.push(name);
    bootstrap(name);
  }
  sql(source, schema);
  const versions = (await readdir(join(root, "supabase/migrations"))).map(name => name.match(/^(\d{14})_/i)?.[1]).filter(Boolean).sort();
  assert.equal(sql("postgres", "select max(version) from supabase_migrations.schema_migrations;"),
    versions.at(-1), "Update the disposable test schema before rehearsing");
  sql(source, `
    insert into supabase_migrations.schema_migrations(version) values ${versions.map(v => `('${v}')`).join(",")};
    insert into auth.users(id,email,encrypted_password) values ('${user}','c126@example.test',extensions.crypt('SyntheticPasswordV1!',extensions.gen_salt('bf')));
    insert into public.profiles(user_id,username,display_name,role,is_active,must_change_password,password_reset_generation)
      values('${user}','c126_owner','Synthetic C126','OWNER',true,false,1);
    insert into public.counterparties(id,name) values('${party}','Synthetic C126');
  `);
  const empty = checkPortfolio(source, "NO_ELIGIBLE_LOANS", "NOT_APPLICABLE");
  seedTransfer(input => sql(source, input), user, party);
  const transferredOnly = checkPortfolio(source, "NO_ELIGIBLE_LOANS", "PASS");
  sql(source, `
    insert into public.loans(id,counterparty_id,name,direction,original_principal_vnd,disbursement_date,term_days,interest_cycle_days,initial_daily_rate_percent)
      values('${loan}','${party}','Synthetic C126','LENDING',10000000,'2026-11-01',90,15,0.1);
    insert into public.transactions(loan_id,type,transaction_date,amount_vnd,idempotency_key)
      values('${loan}','DISBURSEMENT','2026-11-01',10000000,'c126-disbursement');
    set request.jwt.claim.sub='${user}';
    select public.record_financial_transaction('${loan}','PRINCIPAL_PAYMENT','2026-11-05',1000000,'c126-payment');
    select public.reverse_transaction((select id from public.transactions where idempotency_key='c126-payment'),'2026-11-06','synthetic reversal','c126-reversal');
    create table public.c126_padding(id integer primary key, padding text);
    insert into public.c126_padding select i,repeat(md5(i::text),128) from generate_series(1,2000) i;
  `);
  const investments = seedInvestments(input => sql(source, input), user);
  const overdrafts = seedOverdrafts(input => sql(source, input), user, party, loan);
  const before = JSON.parse(sql(source, calculation));
  assert.equal(before.principalOutstandingVnd, "10000000");
  let mutated = false;
  const result = await createConsistentBackup({ directory, backupId: `qlv-rehearsal-${nonce}`, projectRef: "synthetic-c126",
    key, transport: { command: "docker", args: ["exec", "-e", "PGAPPNAME=qlv-c126-dump", container, "pg_dump", "-U", "supabase_admin", "-d", source] },
    onDumpChunk() {
      if (mutated) return;
      mutated = true;
      assert.equal(sql(source, "select count(*) from pg_stat_activity where application_name='qlv-c126-dump' and backend_xmin is not null;"), "1");
      sql(source, `begin;
        ${mutateInvestment(user)}
        update auth.users set encrypted_password=extensions.crypt('SyntheticPasswordV2!',extensions.gen_salt('bf')) where id='${user}';
        update public.profiles set password_reset_generation=2,must_change_password=true where user_id='${user}';
        insert into supabase_migrations.schema_migrations(version) values('20990101000000');
        commit;`);
    },
  });
  assert(mutated, "Mutation must occur while pg_dump owns a snapshot");
  assert.equal(result.manifest.migrationVersion, versions.at(-1));
  assert.equal(result.manifest.rowCounts["public.transactions"], 4);
  assert.equal(result.manifest.rowCounts["private.investment_entries"], 14);
  assert.equal(sql(source, "select count(*) from private.investment_entries;"), "15");
  const ciphertext = join(result.destination, result.manifest.files[0].path);
  const decryptArgs = [join(root, "scripts/backup-crypto.mjs"), "decrypt", ciphertext];
  // Authenticate the entire ciphertext before piping any SQL into the restore destination.
  execFileSync(process.execPath, [...decryptArgs, "/dev/null"], { env: { ...process.env, QLV_BACKUP_KEY_BASE64: key }, stdio: "pipe" });
  const plaintext = execFileSync(process.execPath, [...decryptArgs, "-"], {
    env: { ...process.env, QLV_BACKUP_KEY_BASE64: key }, maxBuffer: 64 * 1024 * 1024, encoding: "utf8", stdio: "pipe",
  });
  const restoreStarted = Date.now();
  sql(restored, plaintext);
  const restoredQuery = input => sql(restored, input);
  reproduceRegression(restoredQuery, user);
  assert.equal(result.manifest.rowCounts["private.od_transfers"], 1);
  const mixed = checkPortfolio(restored, "PASS", "PASS");
  const after = JSON.parse(sql(restored, calculation));
  assert.deepEqual(after, before, "Actual financial RPC output must round-trip exactly");
  assert.equal(sql(restored, `select password_reset_generation || ':' || must_change_password from public.profiles where user_id='${user}';`), "1:false");
  assert.equal(sql(source, `select password_reset_generation || ':' || must_change_password from public.profiles where user_id='${user}';`), "2:true");
  assert.equal(sql(restored, `select encrypted_password = extensions.crypt('SyntheticPasswordV1!',encrypted_password) from auth.users where id='${user}';`), "t");
  assert.equal(sql(restored, "select max(version) from supabase_migrations.schema_migrations;"), versions.at(-1));
  assert.equal(sql(restored, `set request.jwt.claim.sub='${user}'; set role authenticated; select count(*) from public.loans;`), "1");
  assert.equal(sql(source, `set request.jwt.claim.sub='${user}'; set role authenticated; select count(*) from public.loans;`), "0");
  assert.equal(sql(restored, "select has_table_privilege('authenticated','public.loan_term_corrections','TRUNCATE');"), "f");
  // Validate every restored FK using actual table rows, not only pg_constraint.convalidated.
  sql(restored, `do $$ declare c record; condition text; nonnull text; bad boolean; begin
    for c in select * from pg_constraint where contype='f' and connamespace in ('public'::regnamespace,'auth'::regnamespace,'private'::regnamespace) loop
      select string_agg(format('s.%I=t.%I',a.attname,b.attname),' and '),string_agg(format('s.%I is not null',a.attname),' and ')
        into condition,nonnull from unnest(c.conkey,c.confkey) k(a,b)
        join pg_attribute a on a.attrelid=c.conrelid and a.attnum=k.a
        join pg_attribute b on b.attrelid=c.confrelid and b.attnum=k.b;
      execute format('select exists(select 1 from %s s where %s and not exists(select 1 from %s t where %s))',c.conrelid::regclass,nonnull,c.confrelid::regclass,condition) into bad;
      if bad then raise exception 'Synthetic restore orphan'; end if;
    end loop; end $$;`);
  const investmentChecks = verifyInvestments(input => sql(restored, input), user, investments);
  const overdraftChecks = verifyOverdrafts(input => sql(restored, input), user, loan, overdrafts, result.manifest.rowCounts);
  undoTransfer(restoredQuery, user);
  const reversed = checkPortfolio(restored, "PASS", "NOT_APPLICABLE");
  restoredQuery(`set request.jwt.claim.sub='${user}'; set role authenticated;
    select public.create_loan_v3('${party}','C165 scheduled','LENDING',1000000,
      (now() at time zone 'Asia/Ho_Chi_Minh')::date + 1,null,30::smallint,1.5,0::smallint,'c165-scheduled');`);
  const scheduled = checkPortfolio(restored, "PASS", "NOT_APPLICABLE");
  const evidence = { checkpoint: "C165", baseline: ["P0002", "22023"],
    portfolio: { empty, transferredOnly, mixed, reversed, scheduled },
    investmentChecks, overdraftChecks, syntheticOnly: true, snapshotMutationObserved: mutated,
    migrationVersion: result.manifest.migrationVersion, files: result.manifest.files.length,
    schemaAndDataSingleSnapshot: true, authGenerationAndPassword: "PASS", rlsAndAcl: "PASS", foreignKeys: "PASS",
    financialRpcRoundTrip: "PASS", principalVnd: after.principalOutstandingVnd,
    reversalRoundTrip: "PASS", restoreMs: Date.now() - restoreStarted, totalMs: Date.now() - started };
  await writeFile(join(directory, "evidence.json"), JSON.stringify(evidence, null, 2) + "\n");
  console.log(JSON.stringify({ ...evidence, evidenceDirectory: resolve(directory) }));
} finally {
  for (const name of created.reverse()) sql("postgres", `drop database ${name} with (force);`);
  console.log("Removed only the two newly created synthetic C126 databases; existing local databases unchanged.");
}
