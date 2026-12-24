begin;

-- The transfer and its inverse share the journal ID of the DRAW or REVERSE.
-- No loan changes status and no cash payment is generated.
create table private.od_transfers (
  id uuid primary key references private.overdraft_entries(id) deferrable initially deferred,
  loan_id uuid not null references public.loans(id),
  facility uuid not null references private.overdraft_entries(id),
  draw_day date not null,
  actor uuid not null references public.profiles(user_id),
  reversal_of uuid unique references private.od_transfers(id),
  preview jsonb not null,
  created_at timestamptz not null default clock_timestamp()
);
create index od_transfer_source on private.od_transfers(loan_id);
create index od_transfer_destination on private.od_transfers(facility);
create index od_transfer_actor on private.od_transfers(actor);
alter table private.od_transfers enable row level security;
revoke all on private.od_transfers from public,anon,authenticated,service_role;
create trigger od_transfer_immutable before update or delete on private.od_transfers
  for each row execute function private.prevent_immutable_change();
create trigger od_transfer_audit after insert on private.od_transfers
  for each row execute function private.write_audit_log('id');

create view private.od_transferred with (security_invoker=true) as
  select t.* from private.od_transfers t where t.reversal_of is null
    and not exists(select from private.od_transfers r where r.reversal_of=t.id);
create view private.portfolio_loans with (security_invoker=true) as
  select l.* from public.loans l where not exists(select from private.od_transferred t where t.loan_id=l.id);
create view private.portfolio_transactions with (security_invoker=true) as
  select e.* from public.transactions e where not exists(select from private.od_transferred t where t.loan_id=e.loan_id);
revoke all on private.od_transferred,private.portfolio_loans,private.portfolio_transactions
  from public,anon,authenticated,service_role;

create function private.archived_loan_ids() returns setof uuid
language sql stable security definer set search_path='' as $$
  select loan_id from private.od_transferred where (select private.is_active_user())
$$;
revoke all on function private.archived_loan_ids from public,anon,authenticated,service_role;
grant execute on function private.archived_loan_ids to authenticated;
create policy loan_in_portfolio on public.loans as restrictive for select to authenticated
  using (id not in (select private.archived_loan_ids()));
create policy transaction_in_portfolio on public.transactions as restrictive for select to authenticated
  using (loan_id is null or loan_id not in (select private.archived_loan_ids()));

-- Route existing SECURITY DEFINER reads through the same scope. Never
-- rewrite the loan/transaction types, audit trail, or physical write targets.
do $patch$
declare
  fn regprocedure;
  body text;
  patched text;
begin
  foreach fn in array array[
    'private.calculate_with_pauses(uuid,date,datemultirange)'::regprocedure,
    'private.dashboard_interest_balance_at(uuid,jsonb,date)'::regprocedure,
    'private.dashboard_loan_state_at(uuid,date)'::regprocedure,
    'private.get_management_balance_comparison(date)'::regprocedure,
    'private.get_management_flow_comparison(date,date)'::regprocedure,
    'private.loan_listing_facts(date,text,date,date)'::regprocedure,
    'private.sync_due_cards(date,boolean)'::regprocedure,
    'private.sync_principal_wait(date)'::regprocedure,
    'private.post_overdraft_ui(uuid,uuid,text,jsonb)'::regprocedure,
    'private.overdraft_workspace(uuid,uuid)'::regprocedure,
    'public.get_dashboard(date,integer)'::regprocedure,
    'public.get_google_sync_snapshot()'::regprocedure,
    'public.get_loan_management_summary(uuid,date)'::regprocedure,
    'public.get_loan_schedule_summary(uuid,date)'::regprocedure,
    'public.get_loan_term_summary(uuid)'::regprocedure,
    'public.get_management_dashboard(date,date)'::regprocedure,
    'public.get_management_dashboard_bundle_v4(date,date,date,date,date,date)'::regprocedure,
    'public.get_management_dashboard_bundle_v5(date,date,date,date,date,date,date,date,date)'::regprocedure,
    'public.list_counterparties_with_financials(date)'::regprocedure,
    'public.list_loan_summaries(date,text,public.loan_direction,public.loan_status,date,date,text)'::regprocedure,
    'public.list_loan_summaries_page(date,text,public.loan_direction,public.loan_status,date,date,text,integer,integer)'::regprocedure,
    'public.preview_principal_restructure(uuid,date,bigint)'::regprocedure
  ] loop
    body := pg_get_functiondef(fn);
    patched := regexp_replace(body,'(from|join) public\.(loans|transactions)\M','\1 private.portfolio_\2','gi');
    if body=patched then raise exception 'C151A unexpected query %',fn; end if;
    if fn='private.overdraft_workspace(uuid,uuid)'::regprocedure then
      if position('return book ||' in patched)=0 then raise exception 'C151A unexpected workspace'; end if;
      patched := replace(patched,'return book ||',$sql$
        return book || jsonb_build_object('transfer',(
          select jsonb_build_object('id',t.id,'day',t.draw_day,
            'source',case when private.is_owner() then t.preview end)
          from private.od_transferred t where t.facility=selected
        )) ||$sql$);
    end if;
    execute patched;
  end loop;
end;
$patch$;

-- Serialise even when a client uses the earlier C147 RPC directly or creates
-- a conventional borrowing while a draw is being recorded.
create function private.guard_od_draw() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  opening private.overdraft_entries;
begin
  if new.kind='REVERSE' and exists(select from private.od_transferred where id=new.reversal_of) then
    raise exception 'Undo transfer first' using errcode='23514';
  end if;
  if new.kind<>'DRAW' then return new; end if;
  select * into strict opening from private.overdraft_entries where id=new.facility;
  perform private.lock_idempotency_key('od_bank',opening.counterparty_id::text);
  if exists(select from private.od_transferred where facility=new.facility and draw_day>new.business_day) then
    raise exception 'Earlier draw changes transfer' using errcode='23514';
  end if;
  if exists(select from private.portfolio_loans l where l.direction='BORROWING' and not l.is_test_data
      and l.status<>'SETTLED' and l.counterparty_id=opening.counterparty_id and l.original_principal_vnd=new.amount_vnd
      and l.disbursement_date between new.business_day and new.business_day+opening.grace_days) then
    raise exception 'Possible duplicate loan' using errcode='23514';
  end if;
  return new;
end;
$$;
create trigger protect_od_transfer before insert on private.overdraft_entries
  for each row execute function private.guard_od_draw();

create function private.guard_transfer_source() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  source_id uuid;
begin
  if tg_table_name='loans' then
    source_id := new.id;
    if new.direction='BORROWING' and not new.is_test_data and new.status<>'SETTLED'
      and (tg_op='INSERT' or old.status='SETTLED' or
        (old.counterparty_id,old.original_principal_vnd,old.disbursement_date,old.direction,old.is_test_data)
        is distinct from
        (new.counterparty_id,new.original_principal_vnd,new.disbursement_date,new.direction,new.is_test_data)) then
      perform private.lock_idempotency_key('od_bank',new.counterparty_id::text);
      if exists(select from private.overdraft_effective d join private.overdraft_entries o on o.id=d.facility
        where d.kind='DRAW' and o.counterparty_id=new.counterparty_id and d.amount_vnd=new.original_principal_vnd
        and new.disbursement_date between d.business_day and d.business_day+o.grace_days) then
        raise exception 'Possible duplicate draw' using errcode='23514';
      end if;
    end if;
  else
    source_id := new.loan_id;
    if source_id is null then return new; end if;
    perform from public.loans where id=source_id for update;
  end if;
  if exists(select from private.od_transferred where loan_id=source_id) then
    raise exception 'Loan transferred' using errcode='23514';
  end if;
  return new;
end;
$$;
create trigger protect_transferred_loan before insert or update on public.loans
  for each row execute function private.guard_transfer_source();
do $guards$
declare
  child text;
begin
  foreach child in array array['transactions','loan_lifecycle_events','loan_term_corrections',
    'loan_interest_cycle_resets','principal_wait_events','loan_principal_restructures',
    'legacy_loan_onboardings','interest_periods'] loop
    execute format('create trigger b_transfer_guard before insert on public.%I
      for each row execute function private.guard_transfer_source()',child);
  end loop;
end;
$guards$;
revoke all on function private.guard_transfer_source,private.guard_od_draw from public,anon,authenticated,service_role;

create policy period_in_portfolio on public.interest_periods as restrictive for select to authenticated
  using (loan_id not in (select private.archived_loan_ids()));

-- Null version means preview only. Bind confirmation to the actor, both
-- journals, source terms and history, the exact requested dates and operation.
create function private.transfer_overdraft(p_id uuid,p_loan uuid,p_facility uuid,p_day date,
  p_undo uuid,p_version text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  uid uuid := auth.uid();
  today date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
  old public.loans;
  opening private.overdraft_entries;
  prior private.od_transfers;
  link private.od_transfers;
  entries jsonb;
  result jsonb;
  version_token text;
  old_interest text;
  notice integer;
begin
  perform private.require_active_user();
  if uid is null or private.is_owner() is not true then raise insufficient_privilege; end if;
  if p_id is null or p_facility is null or p_loan is null or p_day is null
     or p_day not between date '1900-01-01' and today
     or current_setting('transaction_isolation') not in ('read committed','read uncommitted') then
    raise exception 'Invalid transfer' using errcode='22023';
  end if;
  perform private.lock_idempotency_key('overdraft_ui',p_id::text);
  perform private.lock_idempotency_key('overdraft',p_id::text);
  perform private.lock_idempotency_key('od_statement',p_id::text);
  select * into prior from private.od_transfers where id=p_id;
  if found then
    if (prior.loan_id,prior.facility,prior.draw_day,prior.actor,prior.reversal_of,prior.preview->>'version')
      is distinct from (p_loan,p_facility,p_day,uid,p_undo,p_version) then
      raise exception 'Transfer request conflict' using errcode='23505';
    end if;
    return prior.preview || '{"saved":true}'::jsonb;
  end if;
  if exists(select from private.overdraft_entries where id=p_id)
    or exists(select from private.overdraft_statement_entries where id=p_id) then
    raise exception 'Transfer request conflict' using errcode='23505';
  end if;
  -- Same order as the scheduler. Child writers also take the loan row lock.
  perform pg_advisory_xact_lock(hashtextextended('notifications.generate',145));
  select * into old from public.loans where id=p_loan for update;
  if not found or old.direction<>'BORROWING' or old.status<>'ACTIVE' or old.is_test_data
    or old.disbursement_date>today or (p_undo is null and old.maturity_date<today) then raise exception 'Invalid source loan' using errcode='23514'; end if;
  select * into opening from private.overdraft_entries where id=p_facility and kind='OPEN' for update;
  if not found or opening.counterparty_id<>old.counterparty_id or opening.amount_vnd<old.original_principal_vnd
    or p_day<opening.business_day or old.disbursement_date not in (p_day,p_day+opening.grace_days) then
    raise exception 'Invalid transfer terms' using errcode='23514';
  end if;
  perform private.lock_idempotency_key('od_bank',opening.counterparty_id::text);
  select * into link from private.od_transferred where loan_id=p_loan;
  if link.id is distinct from p_undo or (p_undo is not null and
      (link.facility<>p_facility or link.draw_day<>p_day)) then
    raise exception 'Transfer changed' using errcode='PT409';
  end if;

  select e.notice_day into notice from private.od_statement_active e
    where e.facility=p_facility and e.kind='CONFIG' and e.business_day<=today
    order by e.business_day desc,e.ordinal desc limit 1;
  -- Another facility at the same bank might already contain the draw.
  -- Never silently merge two real transactions or restore overlapping debt.
  if exists(select from private.overdraft_effective d join private.overdraft_entries o on o.id=d.facility
      where d.kind='DRAW' and o.counterparty_id=old.counterparty_id and d.facility<>p_facility
        and d.amount_vnd=old.original_principal_vnd
        and (d.business_day=p_day or old.disbursement_date between d.business_day and d.business_day+o.grace_days)) then
    raise exception 'Check competing draw' using errcode='23514';
  end if;
  if notice is null or exists(select from private.overdraft_effective e where e.facility=p_facility
      and e.kind<>'OPEN' and e.id is distinct from p_undo)
    or exists(select from private.od_statement_active e where e.facility=p_facility and e.kind<>'CONFIG') then
    raise exception 'Check destination journal' using errcode='23514';
  end if;
  if exists(select from public.transactions t where t.loan_id=p_loan and t.type not in ('DISBURSEMENT','REVERSAL')
      and not exists(select from public.transactions r where r.reversal_of_id=t.id))
    or (select count(*) from public.transactions where loan_id=p_loan and type='DISBURSEMENT')<>1
    or not exists(select from public.transactions t where t.loan_id=p_loan and t.type='DISBURSEMENT'
      and t.amount_vnd=old.original_principal_vnd and t.transaction_date=old.disbursement_date
      and not exists(select from public.transactions r where r.reversal_of_id=t.id))
    or exists(select from public.transactions where loan_id=p_loan and transaction_date>today)
    or exists(select from public.loan_lifecycle_events where loan_id=p_loan)
    or exists(select from public.principal_wait_events where loan_id=p_loan)
    or exists(select from public.legacy_loan_onboardings where loan_id=p_loan)
    or exists(select from public.loan_principal_restructures where loan_id=p_loan)
    or exists(select from public.loan_interest_cycle_resets where loan_id=p_loan) then
    raise exception 'Unresolved loan history' using errcode='23514';
  end if;
  select jsonb_agg(jsonb_build_object('id',t.id,'day',t.transaction_date,'kind',t.type,
    'amountVnd',t.amount_vnd::text,'reversalOf',t.reversal_of_id) order by t.transaction_date,t.id)
    into entries from public.transactions t where t.loan_id=p_loan;
  if p_undo is null then
    if exists(select from public.notifications where loan_id=p_loan and type='LOAN_OVERDUE' and superseded_at is null) then
      raise exception 'Unresolved loan history' using errcode='23514';
    end if;
    old_interest := private.calculate_loan_json(p_loan,today)->>'interestBalanceVnd';
  end if;
  result := jsonb_build_object('loan',p_loan,'name',old.name,'facility',p_facility,'product',opening.product,
    'day',p_day,'originalDay',old.disbursement_date,'firstCharged',p_day+opening.grace_days,
    'amountVnd',old.original_principal_vnd::text,'limitVnd',opening.amount_vnd::text,
    'rate',opening.annual_percent::text,'basis',opening.day_basis,'noticeDay',notice,
    'asOf',today,'oldInterestVnd',old_interest,'history',entries,'undo',p_undo);
  version_token := encode(sha256(convert_to(jsonb_build_array(result,uid,p_id,
    extract(epoch from old.updated_at),private.od_ui_version(p_facility),
    (select count(*) from private.od_transfers where loan_id=p_loan))::text,'UTF8')),'hex');
  result := result || jsonb_build_object('version',version_token);
  if p_version is null then return result; end if;
  if p_version<>version_token then raise exception 'Transfer changed' using errcode='PT409'; end if;

  insert into private.od_transfers(id,loan_id,facility,draw_day,actor,reversal_of,preview)
    values(p_id,p_loan,p_facility,p_day,uid,p_undo,result);
  if p_undo is null then
    perform private.record_overdraft(p_id,'DRAW',p_day,p_facility,old.original_principal_vnd,
      null,null,null,null,null,null,'Chuyển từ khoản đi vay');
    update public.notifications set superseded_at=now(),updated_at=now()
      where loan_id=p_loan and superseded_at is null and type in ('INTEREST_DUE','LOAN_OVERDUE','PRINCIPAL_REMINDER');
  else
    perform private.record_overdraft(p_id,'REVERSE',p_day,p_facility,null,
      null,null,null,null,null,p_undo,'Hoàn tác chuyển sổ');
  end if;
  return result || '{"saved":true}'::jsonb;
end;
$$;
create function public.transfer_overdraft(p_id uuid,p_loan uuid,p_facility uuid,p_day date,
  p_undo uuid default null,p_version text default null) returns jsonb
language sql security invoker set search_path=''
  return private.transfer_overdraft(p_id,p_loan,p_facility,p_day,p_undo,p_version);
revoke all on function private.transfer_overdraft,public.transfer_overdraft from public,anon,authenticated,service_role;
grant execute on function private.transfer_overdraft,public.transfer_overdraft to authenticated;
commit;
