begin;

-- OPEN holds the terms, not a disbursement. The UUID supplied by the caller
-- is both the retry key and the identity of this immutable ledger entry.
create table private.overdraft_entries (
  id uuid primary key,
  facility uuid not null references private.overdraft_entries(id),
  ordinal bigint generated always as identity,
  actor uuid not null references public.profiles(user_id),
  kind text not null check (kind in ('OPEN','DRAW','REPAY','RATE','CLOSE','REVERSE')),
  business_day date not null check (isfinite(business_day)),
  amount_vnd bigint check (amount_vnd > 0),
  annual_percent numeric check (annual_percent between 0 and 100 and scale(annual_percent) <= 10),
  counterparty_id uuid references public.counterparties(id),
  product text check (product in ('SHOPCASH','MYCASH')),
  day_basis integer check (day_basis in (360,365,366)),
  grace_days integer check (grace_days between 0 and 366),
  reversal_of uuid references private.overdraft_entries(id),
  note text not null check (length(note) <= 500),
  created_at timestamptz not null default clock_timestamp(),
  check ((kind='OPEN') = (facility=id)),
  check ((kind='OPEN') = (counterparty_id is not null)),
  check ((kind='OPEN') = (product is not null)),
  check ((kind='OPEN') = (day_basis is not null)),
  check ((kind='OPEN') = (grace_days is not null)),
  check ((kind in ('OPEN','DRAW','REPAY')) = (amount_vnd is not null)),
  check ((kind in ('OPEN','RATE')) = (annual_percent is not null)),
  check ((kind='REVERSE') = (reversal_of is not null)),
  check (kind <> 'REVERSE' or btrim(note) <> '')
);
create index overdraft_timeline on private.overdraft_entries(facility,business_day,ordinal);
create index overdraft_actor on private.overdraft_entries(actor);
create index overdraft_bank on private.overdraft_entries(counterparty_id);
create unique index overdraft_reversal on private.overdraft_entries(reversal_of) where reversal_of is not null;
alter table private.overdraft_entries enable row level security;
revoke all on private.overdraft_entries from public,anon,authenticated,service_role;
revoke all on sequence private.overdraft_entries_ordinal_seq from public,anon,authenticated,service_role;
create trigger overdraft_immutable before update or delete on private.overdraft_entries
  for each row execute function private.prevent_immutable_change();
create trigger overdraft_audit after insert on private.overdraft_entries
  for each row execute function private.write_audit_log('id');

-- Corrections cancel the original business day, not the audit timestamp.
create view private.overdraft_effective with (security_invoker=true) as
select e.*, case kind when 'DRAW' then amount_vnd when 'REPAY' then -amount_vnd else 0 end as delta
from private.overdraft_entries e
where kind <> 'REVERSE' and not exists (
  select from private.overdraft_entries r where r.reversal_of=e.id
);
revoke all on private.overdraft_effective from public,anon,authenticated,service_role;

create function private.record_overdraft(
  p_id uuid,p_kind text,p_day date,p_facility uuid,p_amount_vnd numeric,p_annual_percent numeric,
  p_counterparty_id uuid,p_product text,p_day_basis integer,p_grace_days integer,p_reversal_of uuid,p_note text
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  uid uuid := auth.uid();
  fid uuid := coalesce(p_facility,p_id);
  prior private.overdraft_entries;
  opening private.overdraft_entries;
  closed_by uuid;
  lowest numeric;
  highest numeric;
  balance numeric;
begin
  perform private.require_writer();
  if uid is null then raise insufficient_privilege; end if;
  if p_id is null or p_day is null or p_day not between date '1900-01-01' and (now() at time zone 'Asia/Ho_Chi_Minh')::date
    or p_kind is null or p_kind not in ('OPEN','DRAW','REPAY','RATE','CLOSE','REVERSE')
    or (p_kind='OPEN') <> (p_facility is null) or p_facility=p_id
    or (p_kind='OPEN') <> (p_counterparty_id is not null)
    or (p_kind='OPEN') <> (p_product is not null) or p_product not in ('SHOPCASH','MYCASH')
    or (p_kind='OPEN') <> (p_day_basis is not null) or p_day_basis not in (360,365,366)
    or (p_kind='OPEN') <> (p_grace_days is not null) or p_grace_days not between 0 and 366
    or (p_kind in ('OPEN','DRAW','REPAY')) <> (p_amount_vnd is not null)
    or p_amount_vnd not between 1 and 9223372036854775807 or trunc(p_amount_vnd) <> p_amount_vnd
    or (p_kind in ('OPEN','RATE')) <> (p_annual_percent is not null)
    or p_annual_percent not between 0 and 100 or scale(p_annual_percent)>10
    or (p_kind='REVERSE') <> (p_reversal_of is not null)
    or p_note is null or length(p_note)>500 or (p_kind='REVERSE' and btrim(p_note)='')
  then raise exception 'Invalid overdraft input' using errcode='22023'; end if;

  perform private.lock_idempotency_key('overdraft',p_id::text);
  select * into prior from private.overdraft_entries where id=p_id;
  if found then
    if (prior.actor,prior.kind,prior.business_day,prior.facility,prior.amount_vnd,prior.annual_percent,
        prior.counterparty_id,prior.product,prior.day_basis,prior.grace_days,prior.reversal_of,prior.note)
      is distinct from
       (uid,p_kind,p_day,fid,p_amount_vnd,p_annual_percent,
        p_counterparty_id,p_product,p_day_basis,p_grace_days,p_reversal_of,btrim(p_note))
    then raise exception 'Overdraft request conflict' using errcode='23505'; end if;
    return p_id;
  end if;

  if p_kind='OPEN' then
    perform 1 from public.counterparties where id=p_counterparty_id and not is_test_data for key share;
    if not found then raise exception 'Unknown bank' using errcode='23503'; end if;
  else
    -- All posts for a facility take the same lock before reading the ledger.
    -- A new statement snapshot after waiting is essential for this check.
    if current_setting('transaction_isolation') not in ('read committed','read uncommitted') then
      raise exception 'Overdraft posting requires read committed' using errcode='25000';
    end if;
    select * into opening from private.overdraft_entries where id=fid and kind='OPEN' for update;
    if not found or p_day < opening.business_day then
      raise exception 'Invalid overdraft facility or day' using errcode='23514';
    end if;
    select id into closed_by from private.overdraft_effective where facility=fid and kind='CLOSE';
    if closed_by is not null and p_reversal_of is distinct from closed_by then
      raise exception 'Overdraft is closed' using errcode='23514';
    end if;
    if p_kind='REVERSE' then
      perform 1 from private.overdraft_effective
      where id=p_reversal_of and facility=fid and business_day=p_day and kind <> 'OPEN';
      if not found then raise exception 'Invalid overdraft reversal' using errcode='23514'; end if;
    elsif p_kind='RATE' and exists (
      select from private.overdraft_effective where facility=fid and business_day=p_day and kind in ('OPEN','RATE')
    ) then raise exception 'Rate already set for day' using errcode='23514';
    elsif p_kind='CLOSE' and exists (
      select from private.overdraft_effective where facility=fid and business_day>p_day
    ) then raise exception 'Activity after proposed close' using errcode='23514';
    end if;
  end if;

  insert into private.overdraft_entries(id,facility,actor,kind,business_day,amount_vnd,annual_percent,
    counterparty_id,product,day_basis,grace_days,reversal_of,note)
  values(p_id,fid,uid,p_kind,p_day,p_amount_vnd,p_annual_percent,p_counterparty_id,p_product,
    p_day_basis,p_grace_days,p_reversal_of,btrim(p_note));

  -- Recheck every prefix, including later dates affected by a correction.
  -- An illegal intraday overdraft cannot be hidden by a later repayment.
  if p_kind in ('DRAW','REPAY','REVERSE','CLOSE') then
    select min(running),max(running),sum(delta) into lowest,highest,balance
    from (
      select delta,sum(delta) over (order by business_day,ordinal rows unbounded preceding) as running
      from private.overdraft_effective where facility=fid
    ) ledger;
    if lowest < 0 or highest > opening.amount_vnd or (p_kind='CLOSE' and balance <> 0) then
      raise exception 'Overdraft balance outside bounds' using errcode='23514';
    end if;
  end if;
  return p_id;
end;
$$;

create function public.record_overdraft(
  p_id uuid,p_kind text,p_day date,p_facility uuid default null,p_amount_vnd numeric default null,
  p_annual_percent numeric default null,p_counterparty_id uuid default null,p_product text default null,
  p_day_basis integer default null,p_grace_days integer default null,p_reversal_of uuid default null,p_note text default ''
) returns uuid language sql security invoker set search_path=''
  return private.record_overdraft(p_id,p_kind,p_day,p_facility,p_amount_vnd,p_annual_percent,
    p_counterparty_id,p_product,p_day_basis,p_grace_days,p_reversal_of,p_note);
revoke all on function private.record_overdraft,public.record_overdraft from public,anon,authenticated,service_role;
grant execute on function private.record_overdraft,public.record_overdraft to authenticated;

-- Constant end-of-day balances and rates can be priced in spans. An idle
-- account therefore costs one row, regardless of its age. The first DRAW,
-- even if repaid the same day, starts the single calendar grace window.
create function private.overdraft_spans(p_start date,p_end date)
returns table(facility uuid,from_day date,through_day date,used_vnd numeric,
              annual_percent numeric,first_draw date,closed boolean,charged_days integer)
language sql stable set search_path='' as $$
  with daily as (
    select e.facility,e.business_day,sum(e.delta) as change_vnd,max(e.annual_percent) as new_rate,
      bool_or(e.kind='DRAW') as drawn,bool_or(e.kind='CLOSE') as closed
    from private.overdraft_effective e where e.business_day<=p_end
    group by e.facility,e.business_day
  ), periods as (
    select d.facility,greatest(d.business_day,p_start) as start_day,
      lead(d.business_day,1,p_end+1) over timeline - 1 as end_day,
      sum(d.change_vnd) over timeline as principal,
      max(d.business_day) filter (where d.new_rate is not null) over timeline as rate_day,
      min(d.business_day) filter (where d.drawn) over (partition by d.facility) as initial_use,d.closed
    from daily d window timeline as (partition by d.facility order by d.business_day)
  )
  select p.facility,p.start_day,p.end_day,p.principal,r.new_rate,p.initial_use,p.closed,
    case when p.principal=0 then 0
         else greatest(0,p.end_day-greatest(p.start_day,p.initial_use+o.grace_days)+1) end
  from periods p
  join daily r on r.facility=p.facility and r.business_day=p.rate_day
  join private.overdraft_entries o on o.id=p.facility
  where p.end_day>=p.start_day
$$;
revoke all on function private.overdraft_spans from public,anon,authenticated,service_role;

create function private.read_overdrafts(p_start date,p_end date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  result jsonb;
begin
  perform private.require_active_user();
  if auth.uid() is null then raise insufficient_privilege; end if;
  if p_start is null or p_end is null or p_start < date '1900-01-01' or p_start>p_end
     or p_end > (now() at time zone 'Asia/Ho_Chi_Minh')::date then
    raise exception 'Invalid overdraft window' using errcode='22007';
  end if;
  with totals as (
    select s.facility,max(s.first_draw) as first_draw,
      max(s.used_vnd) filter (where through_day=p_end) as principal,
      max(s.annual_percent) filter (where through_day=p_end) as end_rate,
      bool_or(s.closed) as closed,sum(s.charged_days) as charge_days,
      sum(s.used_vnd*s.annual_percent*s.charged_days) as weighted
    from private.overdraft_spans(p_start,p_end) s group by s.facility
  )
  select jsonb_build_object(
    'from',p_start,'through',p_end,'outstandingVnd',coalesce(sum(t.principal),0)::text,
    'facilities',coalesce(jsonb_agg(jsonb_build_object(
      'id',o.id,'counterpartyId',o.counterparty_id,'product',o.product,'openedOn',o.business_day,
      'limitVnd',o.amount_vnd::text,'outstandingVnd',t.principal::text,
      'availableVnd',case when t.closed then '0' else (o.amount_vnd-t.principal)::text end,
      'closed',t.closed,'annualPercent',t.end_rate::text,'dayBasis',o.day_basis,
      'graceDays',o.grace_days,'firstDrawOn',t.first_draw,
      'graceThrough',case when o.grace_days>0 then t.first_draw+o.grace_days-1 end,
      'chargedDays',t.charge_days,
      -- Half-up once per window for display. No interest is posted here.
      'estimatedInterestVnd',div(t.weighted + 50*o.day_basis,100*o.day_basis)::text
    ) order by o.ordinal),'[]'::jsonb)
  ) into result from totals t join private.overdraft_entries o on o.id=t.facility;
  return result;
end;
$$;
create function public.read_overdrafts(p_start date,p_end date)
returns jsonb language sql stable security invoker set search_path=''
  return private.read_overdrafts(p_start,p_end);
revoke all on function private.read_overdrafts,public.read_overdrafts from public,anon,authenticated,service_role;
grant execute on function private.read_overdrafts,public.read_overdrafts to authenticated;

-- Principal reports need no rate or calendar calculation.
create function private.overdraft_exposure(p_day date)
returns table(bank_id uuid,bank_name text,used_vnd numeric)
language sql stable set search_path='' as $$
  select c.id,c.name,sum(e.delta)
  from private.overdraft_effective e
  join private.overdraft_entries o on o.id=e.facility
  join public.counterparties c on c.id=o.counterparty_id
  where e.business_day<=p_day and e.kind in ('DRAW','REPAY') and not c.is_test_data
  group by c.id,c.name having sum(e.delta)>0
$$;
revoke all on function private.overdraft_exposure from public,anon,authenticated,service_role;

-- Keep the audited loan engines, RPC signatures and ACLs. Add used principal
-- before ranking counterparties, including the v4/v2 fallback paths. Fail
-- the migration if any expected insertion point or signature has drifted.
do $patch$
declare
  fn regprocedure;
  definition text;
  anchor text;
  addition text;
begin
  anchor := '  select coalesce(jsonb_agg(ranked.item order by ranked.total_vnd desc';
  addition := $body$
  for loan_row in select * from private.overdraft_exposure(p_period_end) loop
    active_borrowing_outstanding := active_borrowing_outstanding + loan_row.used_vnd;
    total_borrowing_exposure := total_borrowing_exposure + loan_row.used_vnd;
    counterparty_exposure_entry := coalesce(counterparty_exposure_map -> loan_row.bank_id::text,
      jsonb_build_object('counterpartyId',loan_row.bank_id,'name',loan_row.bank_name,
        'lendingVnd','0','badDebtVnd','0','borrowingVnd','0'));
    counterparty_exposure_map := jsonb_set(counterparty_exposure_map,array[loan_row.bank_id::text],
      counterparty_exposure_entry || jsonb_build_object('borrowingVnd',
        ((counterparty_exposure_entry->>'borrowingVnd')::numeric + loan_row.used_vnd)::text));
  end loop;

$body$;
  foreach fn in array array[
    'public.get_management_dashboard(date,date)'::regprocedure,
    'public.get_management_dashboard_bundle_v4(date,date,date,date,date,date)'::regprocedure,
    'public.get_management_dashboard_bundle_v5(date,date,date,date,date,date,date,date,date)'::regprocedure
  ] loop
    definition := pg_get_functiondef(fn);
    if array_length(string_to_array(definition,anchor),1) <> 2
       or position('loan_row record;' in definition)=0 then raise exception 'C147 unexpected dashboard %',fn; end if;
    -- Keep aggregates exact even when multiple large limits are used.
    definition := replace(definition,'active_borrowing_outstanding bigint','active_borrowing_outstanding numeric');
    definition := replace(definition,'total_borrowing_exposure bigint','total_borrowing_exposure numeric');
    definition := replace(definition,'->> ''borrowingVnd'')::bigint','->> ''borrowingVnd'')::numeric');
    execute replace(definition,anchor,addition || anchor);
  end loop;

  definition := pg_get_functiondef('private.get_management_balance_comparison(date)'::regprocedure);
  anchor := '  return jsonb_build_object(';
  if array_length(string_to_array(definition,anchor),1) <> 2 then raise exception 'C147 unexpected comparison'; end if;
  definition := replace(definition,'active_borrowing_outstanding bigint','active_borrowing_outstanding numeric');
  definition := replace(definition,'total_borrowing_exposure bigint','total_borrowing_exposure numeric');
  execute replace(definition,anchor,$body$
  select active_borrowing_outstanding+coalesce(sum(used_vnd),0),
         total_borrowing_exposure+coalesce(sum(used_vnd),0)
    into active_borrowing_outstanding,total_borrowing_exposure
    from private.overdraft_exposure(p_as_of_date);
$body$ || anchor);

  definition := pg_get_functiondef('public.list_counterparties_with_financials(date)'::regprocedure);
  anchor := 'coalesce(loan_financials.borrowing_outstanding_vnd, 0)::text';
  if array_length(string_to_array(definition,anchor),1) <> 2
     or array_length(string_to_array(definition,'  left join loan_financials on'),1) <> 2 then
    raise exception 'C147 unexpected counterparty financials';
  end if;
  definition := replace(definition,anchor,
    '(coalesce(loan_financials.borrowing_outstanding_vnd, 0) + coalesce(od.used_vnd,0))::text');
  execute replace(definition,'  left join loan_financials on',
    E'  left join private.overdraft_exposure(p_as_of_date) od on od.bank_id=counterparty.id\n  left join loan_financials on');
end;
$patch$;
commit;
