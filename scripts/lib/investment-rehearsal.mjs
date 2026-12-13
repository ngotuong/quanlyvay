// Synthetic records for the isolated backup rehearsal only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const id = n => `13200000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const editor = id(90);
const asUser = user => `set request.jwt.claim.sub='${user}'; set role authenticated;`;
const read = user => `${asUser(user)} select public.read_investments();`;
const ledger = `select jsonb_agg(to_jsonb(e) order by e.id) from private.investment_entries e;`;
const audit = `select jsonb_agg(to_jsonb(a) order by a.id) from public.audit_logs a where table_name='investment_entries';`;
const fund = amount => `public.record_investment('${id(2)}','fund','2025-01-01','${id(1)}',${amount})`;

export function seedInvestments(query, owner) {
  query(`
    insert into auth.users(id,email) values ('${editor}','editor132@example.test');
    insert into public.profiles(user_id,username,display_name,role,is_active,must_change_password)
      values ('${editor}','editor132','Synthetic editor','EDITOR',true,false);
    ${asUser(owner)}
    select public.record_investment('${id(1)}','project','2025-01-01',p_note=>'C132');
    select ${fund(100000000)};
    select public.record_investment('${id(3)}','deposit_rate','2025-01-01','${id(1)}',p_rate=>3.65);
    select public.record_investment('${id(4)}','fund','2025-01-02','${id(1)}',50000000);
    select public.record_investment('${id(5)}','return','2025-01-03','${id(1)}',20000000);
    select public.record_investment('${id(6)}','deposit_rate','2025-01-03','${id(1)}',p_rate=>7.30);
    select public.record_investment('${id(7)}','period','2025-01-01','${id(1)}',12000000,p_until=>'2025-01-03');
    select public.record_investment('${id(8)}','receipt','2025-01-04','${id(1)}',9000000,p_target=>'${id(7)}');
    select public.record_investment('${id(9)}','reverse','2025-01-05','${id(1)}',p_target=>'${id(8)}',p_note=>'C132 correction');
    select public.record_investment('${id(10)}','receipt','2025-01-05','${id(1)}',8000000,p_target=>'${id(7)}');
    select public.record_investment('${id(11)}','borrow','2025-01-01','${id(1)}',30000000);
    select public.record_investment('${id(12)}','repay','2025-01-03','${id(1)}',10000000);
    select public.record_investment('${id(13)}','loan_rate','2025-01-01','${id(1)}',p_rate=>8.125);
    select public.record_investment('${id(14)}','interest','2025-01-05','${id(1)}',500000);
  `);
  const portfolio = JSON.parse(query(read(owner)));
  assert.deepEqual(portfolio.summary, {
    capital:"130000000", funded:"150000000", returned:"20000000", received:"8000000",
    allocated:"12000000", pending:"4000000", net:"7500000", debt:"20000000", interest:"500000",
  });
  const entries = portfolio.projects[0].entries;
  assert.equal(entries.find(e => e.id === id(7)).benchmark, "51000");
  assert.equal(entries.find(e => e.id === id(8)).reversed, true);
  assert.equal(entries.find(e => e.id === id(9)).target, id(8));
  assert.equal(entries.find(e => e.id === id(13)).rate, "8.125");
  return { portfolio, rows:query(ledger), logs:query(audit) };
}

export function mutateInvestment(owner) {
  return `set local request.jwt.claim.sub='${owner}';
    select public.record_investment('${id(15)}','fund','2025-01-06','${id(1)}',12345);`;
}

export function verifyInvestments(query, owner, before) {
  assert.deepEqual(JSON.parse(query(read(owner))), before.portfolio);
  assert.equal(query(ledger), before.rows);
  assert.equal(query(audit), before.logs);
  assert.equal(JSON.parse(before.logs).length, 14);
  assert.equal(query(`select relrowsecurity from pg_class where oid='private.investment_entries'::regclass;`), "t");
  assert.equal(query(`select has_table_privilege('authenticated','private.investment_entries','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
    or has_function_privilege('anon','public.read_investments()','execute')
    or has_function_privilege('anon','public.record_investment'::regproc,'execute');`), "f");
  query(`${asUser(editor)}
    do $$ begin
      begin perform public.read_investments(); raise exception 'editor read allowed';
      exception when insufficient_privilege then null; end;
      begin perform ${fund(100000000)}; raise exception 'editor write allowed';
      exception when insufficient_privilege then null; end;
    end $$;`);
  assert.equal(query(`${asUser(owner)} select ${fund(100000000)};`), id(2));
  query(`${asUser(owner)} do $$ begin
    perform ${fund(100000001)}; raise exception 'conflicting retry accepted';
    exception when raise_exception then if sqlerrm <> 'request_conflict' then raise; end if;
    end $$;`);
  assert.equal(query(ledger), before.rows);
  assert.equal(query(audit), before.logs);
  // Export from the restored database only. Never call a network service or open a workbook.
  const exportSql = `set local role service_role;
    set local request.jwt.claims='{"role":"service_role"}';
    select public.get_google_sync_snapshot();`;
  const original = JSON.parse(query(`begin; ${exportSql} rollback;`));
  const [newId, changed] = query(`begin; set local role authenticated; ${mutateInvestment(owner)}
    reset role; set local request.jwt.claim.sub=''; ${exportSql} rollback;`).split("\n");
  assert.equal(newId, id(15));
  const updated = JSON.parse(changed);
  assert.notEqual(updated.sourceVersion, original.sourceVersion);
  const { auditLogs, ...others } = original.tables;
  const { auditLogs: nextLogs, ...nextOthers } = updated.tables;
  assert.equal(Object.keys(others).length, 13);
  assert.deepEqual(others, nextOthers);
  const investmentLogs = auditLogs.filter(row => row.table_name === "investment_entries");
  assert.equal(investmentLogs.length, 14);
  assert.equal(nextLogs.length, auditLogs.length + 1);
  assert.equal(nextLogs.filter(row => row.record_id === newId).length, 1);
  for (const row of investmentLogs) {
    assert.deepEqual(Object.keys(row).sort(), ["action","actor_user_id","changed_at","id","record_id","request_id","table_name"]);
  }
  const code = ["Config", "Core"].map(name =>
    readFileSync(new URL(`../../apps/google-sync/src/${name}.js`,import.meta.url),"utf8")).join("\n");
  const mapped = runInNewContext(code + `
    validatePayload_(snapshot);
    SYNC_SHEETS.map(d => { buildSheetRows_(d, snapshot.tables[d.table]); return d.table; });`, { snapshot: original });
  assert.equal(new Set(mapped).size, 13);
  const unmapped = Object.keys(original.tables).filter(name => !mapped.includes(name));
  assert.deepEqual(unmapped, ["interestCycleResets"]);
  assert.equal(query(audit), before.logs);
  return { sync:{exported:14, mapped:mapped.length, unmapped, auditMetadataOnly:true, cursorChanged:true, otherTablesUnchanged:true},
    rows:14, auditRows:14, summary:before.portfolio.summary, benchmarkVnd:"51000",
    portfolioAndJournalExact:true, reversalAndRates:true, accessChecks:true, retryAndConflict:true, newWriteAndAudit:true };
}
