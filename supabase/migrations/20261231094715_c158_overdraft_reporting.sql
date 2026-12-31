begin;

-- Opening metadata stays separate from the free-form journal note.
create table private.od_opening_names (
  facility uuid primary key references private.overdraft_entries(id),
  nickname text check (length(nickname) between 1 and 40 and nickname !~ '[[:cntrl:]]'),
  additional boolean not null,
  check (not additional or nickname is not null)
);
alter table private.od_opening_names enable row level security;
revoke all on private.od_opening_names from public,anon,authenticated,service_role;
create trigger od_names_immutable before update or delete on private.od_opening_names
  for each row execute function private.prevent_immutable_change();
create trigger od_names_audit after insert on private.od_opening_names
  for each row execute function private.write_audit_log('facility');

-- Include closed and unnamed legacy facilities. Sequence is independent of
-- rate, business day and the ordering chosen for display.
create view private.od_account_names with (security_invoker=true) as
select o.id,o.counterparty_id,o.product,c.name as bank,n.nickname,
  row_number() over (partition by o.counterparty_id,o.product order by o.ordinal) as sequence_no,
  count(*) over (partition by o.counterparty_id,o.product) as siblings
from private.overdraft_entries o join public.counterparties c on c.id=o.counterparty_id
left join private.od_opening_names n on n.facility=o.id
where o.kind='OPEN' and not c.is_test_data;
revoke all on private.od_account_names from public,anon,authenticated,service_role;

create function private.open_overdraft_c158(p_id uuid,p_version text,p_input jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  bank_id uuid := (p_input->>'bank')::uuid;
  label text := nullif(btrim(regexp_replace(p_input->>'nickname','[[:space:]]+',' ','g')),'');
  confirmed boolean := p_input ? 'additional';
  retry boolean;
begin
  perform private.require_writer();
  if auth.uid() is null then raise insufficient_privilege; end if;
  if p_id is null or p_version is null or p_input->>'kind' is distinct from 'OPEN'
    or current_setting('transaction_isolation') not in ('read committed','read uncommitted')
    or (p_input ? 'nickname' and jsonb_typeof(p_input->'nickname')<>'string')
    or length(label)>40 or label ~ '[[:cntrl:]]'
    or (confirmed and (p_input->>'additional' is distinct from 'yes' or label is null))
  then raise exception 'Invalid opening name or confirmation' using errcode='22023'; end if;

  -- Match C149 lock order, including the legacy first-open path.
  perform private.lock_idempotency_key('overdraft_ui',p_id::text);
  perform private.lock_idempotency_key('overdraft',p_id::text);
  perform private.lock_idempotency_key('overdraft_ui','open');
  retry := exists(select from private.overdraft_entries where id=p_id);
  if exists(select from private.overdraft_statement_entries where id=p_id)
    or (retry and not exists(select from private.od_opening_names n where n.facility=p_id
      and n.nickname is not distinct from label and n.additional=confirmed))
  then raise exception 'Overdraft request conflict' using errcode='23505'; end if;

  if not retry then
    if p_version is distinct from private.od_ui_version(null) then
      raise exception 'Overdraft snapshot changed' using errcode='PT409';
    end if;
    if confirmed <> exists(select from private.od_account_names a
      where a.counterparty_id=bank_id and a.product=p_input->>'product')
    then raise exception 'Check additional facility' using errcode='23505'; end if;
    if exists(select from private.od_account_names a where a.counterparty_id=bank_id
      and a.product=p_input->>'product' and lower(normalize(a.nickname))=lower(normalize(label)))
    then raise exception 'Nickname already used' using errcode='23505'; end if;
  end if;
  -- C147 verifies the complete original terms and actor on retries.
  perform private.record_overdraft(p_id,'OPEN',(p_input->>'day')::date,null,(p_input->>'amount')::numeric,
    (p_input->>'rate')::numeric,bank_id,p_input->>'product',(p_input->>'basis')::integer,
    (p_input->>'grace')::integer,null,coalesce(p_input->>'note',''));
  if not retry then
    insert into private.od_opening_names(facility,nickname,additional) values(p_id,label,confirmed);
  end if;
  return p_id;
end;
$$;

create function public.open_overdraft_c158(p_id uuid,p_version text,p_input jsonb)
returns uuid language sql security invoker set search_path=''
return private.open_overdraft_c158(p_id,p_version,p_input);

-- Only compact totals travel to the browser. All periods use the same cutoff.
create function private.od_report_rows(p_start date,p_end date,p_today date)
returns table(id uuid,estimated numeric,accrued numeric,posted numeric,paid numeric,
  unposted numeric,unpaid numeric,needs_review boolean,inferred boolean)
language sql stable set search_path='' as $$
  select p.facility,sum(p.estimated),sum(p.accrued),sum(p.posted),sum(p.paid),
    sum(p.segment_accrued-p.segment_posted),sum(p.segment_posted-p.segment_paid),
    bool_or(p.status in ('MISMATCH','NO_WEIGHT')),bool_or(p.status='REMAINDER')
  from private.od_accrual_parts(greatest(p_start,date '1900-01-01'),least(p_end,p_today),p_today) p
  group by p.facility
$$;

create function private.overdraft_workspace_c158(p_facility uuid,p_loan uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  book jsonb := private.overdraft_workspace(p_facility,p_loan);
  today date := (book->>'through')::date;
  accounts jsonb;
begin
  select jsonb_agg(f.item || jsonb_build_object(
    'nickname',n.nickname,'number',case when n.siblings>1 then n.sequence_no end,
    'unpostedAsOfVnd',r.unposted::text,'needsReview',r.needs_review,'inferred',r.inferred
  ) order by f.pos) into accounts
  from jsonb_array_elements(book->'facilities') with ordinality f(item,pos)
  join private.od_account_names n on n.id=(f.item->>'id')::uuid
  join private.od_report_rows(today,today,today) r on r.id=n.id;
  return book || jsonb_build_object('facilities',coalesce(accounts,'[]'::jsonb),'namedOpenings',true);
end;
$$;

create function public.overdraft_workspace_c158(p_facility uuid default null,p_loan uuid default null)
returns jsonb language sql stable security invoker set search_path=''
return private.overdraft_workspace_c158(p_facility,p_loan);

create function private.od_profit_period(d jsonb,cutoff date,details boolean)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  paid numeric;
  accrued numeric;
  other_borrowing numeric;
  profit numeric;
  rows_json jsonb;
begin
  select coalesce(sum(r.paid),0),coalesce(sum(r.accrued),0),
    (d->>'borrowingAccruedVnd')::numeric-coalesce(sum(r.posted),0),
    jsonb_agg(jsonb_build_object(
      'id',n.id,'product',n.product,'nickname',n.nickname,'bank',n.bank,
      'number',case when n.siblings>1 then n.sequence_no end,
      'estimatedVnd',r.estimated::text,'adjustmentVnd',(r.accrued-r.estimated)::text,
      'accruedVnd',r.accrued::text,'postedVnd',r.posted::text,'paidVnd',r.paid::text,
      'unpostedAsOfVnd',r.unposted::text,'postedUnpaidAsOfVnd',r.unpaid::text,
      'needsReview',r.needs_review,'inferred',r.inferred
    ) order by n.bank,n.product,n.sequence_no) filter(where details)
  into paid,accrued,other_borrowing,rows_json
  from private.od_report_rows((d->>'periodStartDate')::date,(d->>'periodEndDate')::date,cutoff) r
  join private.od_account_names n using(id);

  -- v5 already includes the paid amounts in cash and posted amounts in accrual.
  profit := (d->>'lendingAccruedVnd')::numeric-other_borrowing-accrued-(d->>'expensesPaidVnd')::numeric;
  d := d || jsonb_build_object('borrowingAccruedVnd',(other_borrowing+accrued)::text,
    'accrualProfitVnd',profit::text);
  if not details then return d; end if;
  return d || jsonb_build_object('profitBridge',jsonb_build_object(
    'asOf',cutoff,'gapVnd',(profit-(d->>'cashProfitVnd')::numeric)::text,
    'lendingVnd',((d->>'lendingAccruedVnd')::numeric-(d->>'interestCollectedVnd')::numeric)::text,
    'borrowingVnd',((d->>'interestPaidVnd')::numeric-paid-other_borrowing)::text,
    'overdraftVnd',(paid-accrued)::text,'facilities',coalesce(rows_json,'[]'::jsonb)
  ));
end;
$$;

create function private.dashboard_c158(p_period_start date,p_period_end date,p_previous_start date,
  p_previous_end date,p_balance_start date,p_balance_end date,p_reminder_start date,
  p_reminder_end date,p_reminder_as_of date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  cutoff date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
  bundle jsonb;
  dashboard jsonb;
begin
  perform private.require_active_user();
  if auth.uid() is null then raise insufficient_privilege; end if;
  bundle := public.get_management_dashboard_bundle_v5(p_period_start,p_period_end,p_previous_start,
    p_previous_end,p_balance_start,p_balance_end,p_reminder_start,p_reminder_end,p_reminder_as_of);
  dashboard := private.od_profit_period(bundle->'dashboard',cutoff,true);
  return bundle || jsonb_build_object('dashboard',dashboard,
    'previousDashboard',private.od_profit_period(bundle->'previousDashboard',cutoff,false),
    'analytics',(bundle->'analytics') || jsonb_build_object('borrowingAccruedVnd',dashboard->>'borrowingAccruedVnd'));
end;
$$;

create function public.get_management_dashboard_bundle_c158(p_period_start date,p_period_end date,
  p_previous_start date,p_previous_end date,p_balance_start date,p_balance_end date,p_reminder_start date,
  p_reminder_end date,p_reminder_as_of date)
returns jsonb language sql stable security invoker set search_path=''
return private.dashboard_c158(p_period_start,p_period_end,p_previous_start,p_previous_end,
  p_balance_start,p_balance_end,p_reminder_start,p_reminder_end,p_reminder_as_of);

revoke all on function private.od_report_rows(date,date,date), private.od_profit_period(jsonb,date,boolean),
  private.open_overdraft_c158(uuid,text,jsonb),public.open_overdraft_c158(uuid,text,jsonb),
  private.overdraft_workspace_c158(uuid,uuid),public.overdraft_workspace_c158(uuid,uuid),
  private.dashboard_c158(date,date,date,date,date,date,date,date,date),
  public.get_management_dashboard_bundle_c158(date,date,date,date,date,date,date,date,date)
  from public,anon,authenticated,service_role;
grant execute on function private.open_overdraft_c158(uuid,text,jsonb),public.open_overdraft_c158(uuid,text,jsonb),
  private.overdraft_workspace_c158(uuid,uuid),public.overdraft_workspace_c158(uuid,uuid),
  private.dashboard_c158(date,date,date,date,date,date,date,date,date),
  public.get_management_dashboard_bundle_c158(date,date,date,date,date,date,date,date,date)
  to authenticated;
commit;
