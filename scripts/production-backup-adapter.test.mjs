import assert from "node:assert/strict";
import test from "node:test";
import { approvedDumpRole, assertOfflineRestoreContainer, parseDumpEnvironment, productionRef } from "./lib/production-backup-adapter.mjs";

const script = `export PGHOST="aws-0-ap-southeast-1.pooler.supabase.com"
export PGPORT="5432"
export PGUSER="postgres.${productionRef}"
export PGPASSWORD="synthetic-password"
export PGDATABASE="postgres"`;

test("backup adapter accepts only literal approved session connection and enforces TLS verification", () => {
  const env = parseDumpEnvironment(script);
  assert.equal(env.PGSSLMODE, "verify-full");
  assert.equal(env.PGPASSWORD, "synthetic-password");
  assert.equal(parseDumpEnvironment(script.replace('synthetic-password', 'fake\\$with\\`escaped\\\\chars')).PGPASSWORD, 'fake$with`escaped\\chars');
  const direct = script.replace('aws-0-ap-southeast-1.pooler.supabase.com', `db.${productionRef}.supabase.co`).replace(`postgres.${productionRef}`, 'postgres');
  assert.equal(parseDumpEnvironment(direct).PGUSER, "postgres");
});

test("backup adapter rejects shell expansion, missing/duplicate fields, wrong project and transaction pooler", () => {
  for (const invalid of [script.replace('synthetic-password', '$(sensitive-command)'), script.replace('synthetic-password', '`sensitive-command`'),
    script.replace(productionRef, 'wrong-project'), script.replace('5432', '6543'), script.replace('export PGDATABASE="postgres"', ''),
    script + '\nexport PGHOST="duplicate"', script + '\nexport PGOPTIONS="unexpected"']) {
    assert.throws(() => parseDumpEnvironment(invalid), error => !error.message.includes('synthetic-password'));
  }
});

test("backup adapter preserves the CLI's postgres role contract without granting new access", () => {
  assert.deepEqual(approvedDumpRole('--role "postgres"'), ['--role=postgres']);
  assert.throws(() => approvedDumpRole('--role "other"'));
  assert.throws(() => approvedDumpRole('pg_dump'));
});

test("restore guard requires offline tmpfs storage, no persistent mount and no Docker logging", () => {
  const config = { Config: { Labels: { 'qlv.checkpoint': 'C128' } }, HostConfig: { NetworkMode: 'none',
    Tmpfs: { '/var/lib/postgresql/data': 'rw,nosuid,noexec,size=1g' }, LogConfig: { Type: 'none' } }, Mounts: [] };
  assert.doesNotThrow(() => assertOfflineRestoreContainer(config));
  for(const change of [c=>c.HostConfig.NetworkMode='bridge',c=>c.HostConfig.Tmpfs={},c=>c.Mounts=[{Type:'volume'}],
    c=>c.HostConfig.LogConfig.Type='json-file',c=>c.Config.Labels={}]) {
    const invalid=structuredClone(config);change(invalid);assert.throws(()=>assertOfflineRestoreContainer(invalid));
  }
});
