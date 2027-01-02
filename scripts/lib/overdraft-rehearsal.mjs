// Synthetic C150 data plus the C165 transfer. The caller only provides queries bound to disposable databases.
import assert from "node:assert/strict";

const id = n => "15000000-0000-4000-8000-" + String(n).padStart(12, "0");
const login = user => `set request.jwt.claim.sub='${user}'; set role authenticated;`;
const tables = ["public.principal_wait_events","private.overdraft_entries","private.overdraft_statement_entries","private.od_transfers"];
const journals = tables.map(t => t.split(".")[1]);
const snapshot = `set role service_role; set request.jwt.claims='{"role":"service_role"}';
  select public.get_google_sync_snapshot();`;

function read(query, user, loan) {
  const data = JSON.parse(query(`${login(user)}
    select jsonb_build_object(
      'book',public.overdraft_workspace('${id(1)}'),
      'loan',public.calculate_loan('${loan}','2026-11-30'),
      'dashboard',public.get_management_dashboard_bundle_v5(
        '2026-11-01','2026-11-30','2026-10-01','2026-10-31','2026-10-01','2026-10-31',
        '2026-11-01','2026-11-30','2026-11-30')->'dashboard'
    );`));
  const rows = tables.map(t => JSON.parse(query(`select jsonb_agg(to_jsonb(e) order by id) from ${t} e;`)));
  const audit = JSON.parse(query(`select jsonb_agg(to_jsonb(a) order by id) from public.audit_logs a
    where table_name in ('${journals.join("','")}');`));
  const sync = JSON.parse(query(snapshot));
  const logs = sync.tables.auditLogs.filter(e => journals.includes(e.table_name));
  assert.deepEqual(logs.map(e => e.id).sort(), audit.map(e => String(e.id)).sort());
  for (const entry of logs) {
    assert.deepEqual(Object.keys(entry).sort(), ["action","actor_user_id","changed_at","id","record_id","request_id","table_name"]);
  }
  for (const name of journals) assert.ok(!(name in sync.tables));
  return { data, rows, audit, logs, version: sync.sourceVersion };
}

export function seedOverdrafts(query, user, party, loan) {
  const original = JSON.parse(query(snapshot));
  query(`${login(user)}
    do $$ declare p jsonb; begin
      p := public.change_principal_wait('${loan}','${id(10)}','PAUSE','2026-11-15','MONTHLY',24,null);
      perform public.change_principal_wait('${loan}','${id(10)}','PAUSE','2026-11-15','MONTHLY',24,null,p->>'token');
    end $$;
    select public.record_overdraft('${id(1)}','OPEN','2026-11-01',null,9000000,18.25,'${party}','SHOPCASH',365,3);
    select public.record_overdraft('${id(2)}','DRAW','2026-11-02','${id(1)}',4000000);
    select public.record_overdraft('${id(3)}','REPAY','2026-11-12','${id(1)}',500000);
    select public.record_overdraft_statement('${id(4)}','${id(1)}','CONFIG','2026-11-01',p_notice_day=>22);
    select public.record_overdraft_statement('${id(5)}','${id(1)}','STATEMENT','2026-11-02',
      p_through=>'2026-11-21',p_notice_month=>'2026-11-01',p_bank_total=>31500);
    select public.record_overdraft_statement('${id(6)}','${id(1)}','MONTH_END','2026-11-21','${id(5)}',
      p_amount_vnd=>31500,p_bank_ref=>'C150-1');
    select public.record_overdraft_statement('${id(7)}','${id(1)}','PAYMENT','2026-11-22','${id(5)}',
      p_amount_vnd=>20000,p_bank_ref=>'C150-2');
    select public.record_overdraft_statement('${id(8)}','${id(1)}','REVERSE','2026-11-22','${id(5)}',
      p_reversal_of=>'${id(7)}',p_reason=>'C150 synthetic correction');
    select public.record_overdraft_statement('${id(9)}','${id(1)}','AUTO_PAYMENT','2026-11-23','${id(5)}',
      p_amount_vnd=>15000,p_bank_ref=>'C150-3');`);
  const saved = read(query,user,loan);
  assert.notEqual(saved.version, original.sourceVersion);
  assert.deepEqual(saved.rows.map(r => r.length), [1,5,7,1]);
  assert.equal(saved.audit.length,14);
  const { dashboard, book, loan: paused } = saved.data;
  assert.equal(paused.principalWait.waiting,true);
  assert.equal(dashboard.activeLendingOutstandingVnd,"10000000");
  // 3,500,000 on the original facility plus one draw of 3,650,000, with no duplicate credit.
  assert.equal(dashboard.activeBorrowingOutstandingVnd,"7150000");
  assert.equal(dashboard.activeBorrowingOutstandingVnd,book.outstandingVnd);
  assert.equal(dashboard.borrowingAccruedVnd,"31500");
  assert.equal(dashboard.interestPaidVnd,"15000");
  assert.equal(book.billing.unpaidVnd,"16500");
  assert.equal(book.billing.statements[0].bankComparison,"MATCH");
  assert.equal(book.billing.statements[0].estimatedVnd,"31500");
  return saved;
}

export function verifyOverdrafts(query, user, loan, before, counts) {
  for (const [i, table] of tables.entries()) {
    assert.equal(counts[table],before.rows[i].length);
    assert.equal(query(`select relrowsecurity and not has_table_privilege('authenticated',oid,'INSERT,UPDATE,DELETE,TRUNCATE')
      from pg_class where oid='${table}'::regclass;`),"t");
  }
  assert.equal(query(`select bool_and(has_function_privilege('authenticated',oid,'execute')
    and not has_function_privilege('anon',oid,'execute')) and count(*)=8 from pg_proc
    where pronamespace='public'::regnamespace and proname in ('change_principal_wait','transfer_overdraft','overdraft_workspace',
    'post_overdraft_ui','record_overdraft','record_overdraft_statement','read_overdrafts','read_overdraft_statements');`),"t");
  const restored = read(query,user,loan);
  assert.deepEqual(restored,before);
  assert.equal(query(`${login(user)} select public.post_overdraft_ui('${id(2)}','${id(1)}','1:0',
    '{"kind":"DRAW","day":"2026-11-02","amount":"4000000"}');`),id(2));
  assert.deepEqual(read(query,user,loan),before);
  return { ledgerRows: before.rows.map(r => r.length), auditRows: before.audit.length,
    syncMetadata: before.logs.length, exactDashboardAndJournal: true, retry: true, aclAndRls: true };
}
