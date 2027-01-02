// C165 fixtures. Called only on the disposable databases in backup-consistency.integration.
import assert from "node:assert/strict";

const facility = "16500000-0000-4000-8000-000000000001";
const transfer = "16500000-0000-4000-8000-000000000002";
const undo = "16500000-0000-4000-8000-000000000003";

export function seedTransfer(query, user, party) {
  query(`set request.jwt.claim.sub='${user}';
    set role authenticated;
    do $$ declare loan uuid; version text; begin
      loan := public.create_loan_v3('${party}','C165','BORROWING',3650000,'2026-11-08',
        null,30::smallint,1.5,0::smallint,'c165-borrowing');
      perform public.record_overdraft('${facility}','OPEN','2026-11-01',null,5000000,10,
        '${party}','SHOPCASH',365,7);
      perform public.record_overdraft_statement('16500000-0000-4000-8000-000000000004',
        '${facility}','CONFIG','2026-11-01',p_notice_day=>18);
      version := public.transfer_overdraft('${transfer}',loan,'${facility}','2026-11-01')->>'version';
      perform public.transfer_overdraft('${transfer}',loan,'${facility}','2026-11-01',null,version);
    end $$;`);
  assert.equal(query("select count(*) from private.od_transferred;"), "1");
}

// Reproduce the original C128 error and the invalid partial reminder month on the restored fixture.
export function reproduceRegression(query, user) {
  query(`set request.jwt.claim.sub='${user}';
    do $$ begin
      begin
        perform bool_and((public.calculate_loan(id,(now() at time zone 'Asia/Ho_Chi_Minh')::date)
          ->>'principalOutstandingVnd')::numeric >= 0) from public.loans;
        raise exception 'Expected C128 baseline failure';
      exception when no_data_found then null; end;
      begin
        perform public.get_management_dashboard_bundle_v6(
          '2026-11-01','2026-11-15','2026-10-01','2026-10-15','2026-10-01','2026-10-31',
          '2026-11-01','2026-11-15','2026-11-15');
        raise exception 'Partial reminder month accepted';
      exception when sqlstate '22023' then null; end;
    end $$;`);
}

export function undoTransfer(query, user) {
  query(`set request.jwt.claim.sub='${user}';
    do $$ declare loan uuid; version text; begin
      select loan_id into strict loan from private.od_transferred where id='${transfer}';
      set local role authenticated;
      version := public.transfer_overdraft('${undo}',loan,'${facility}','2026-11-01','${transfer}')->>'version';
      perform public.transfer_overdraft('${undo}',loan,'${facility}','2026-11-01','${transfer}',version);
    end $$;`);
  assert.equal(query("select count(*) from private.od_transferred;"), "0");
  assert.equal(query(`set request.jwt.claim.sub='${user}'; set role authenticated;
    select count(*) from public.loans;`), "2");
}
