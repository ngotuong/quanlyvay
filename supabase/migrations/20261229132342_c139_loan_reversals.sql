-- C139: replace reviewed reader definitions atomically. Keep all existing RPC signatures.
begin;
set local lock_timeout='5s';
do $guard$
begin
  if md5(pg_get_functiondef('private.calculate_with_pauses'::regproc)) is distinct from '9da56bc8e8196d6402c8592c80e54ad1'
    or md5(pg_get_functiondef('private.interest_schedule_anchor_date'::regproc)) is distinct from 'fb7c83e52f68116e962863b3b79bc432'
    or md5(pg_get_functiondef('private.change_principal_wait'::regproc)) is distinct from 'a066aacde70ade39387a4f8eb367354d'
    or md5(pg_get_functiondef('private.dashboard_loan_state_at'::regproc)) is distinct from '32604890c3e14011641cfd4f33ee9f4a'
    or md5(pg_get_functiondef('private.loan_listing_facts'::regproc)) is distinct from '925fb1794a98df2545527cde38e4bb4b'
    or md5(pg_get_functiondef('public.preview_principal_restructure'::regproc)) is distinct from 'f5b71d1290e6ffe857c152da5b0b7b82'
    or md5(pg_get_functiondef('public.record_lifecycle_event'::regproc)) is distinct from 'fb971e8244427baf1cb4464d580773b8'
    or md5(pg_get_functiondef('public.record_lifecycle_event_v3'::regproc)) is distinct from '1c27a0f2f27360f3dc64ad674057d68b'
    or md5(pg_get_functiondef('public.record_lifecycle_event_v4'::regproc)) is distinct from '614c048ccd2d13fed37b43ce8e86d727'
    or md5(pg_get_functiondef('public.restructure_loan_principal'::regproc)) is distinct from '136a8f21329326827e9e4715eac63972'
    or md5(pg_get_functiondef('public.reverse_principal_restructure'::regproc)) is distinct from '54d61d6c5f96f0795a39620d7a8bf8d4'
    or md5(pg_get_functiondef('public.get_google_sync_snapshot'::regproc)) is distinct from '841c26b2c0b5b713152e1c3db8700af3' then
    raise exception 'C139: unexpected function definition on C138';
  end if;
end;
$guard$;

-- C139. The event and its attached cycle boundary remain immutable, even on correction.
create table public.loan_lifecycle_event_reversals (
  id uuid primary key default gen_random_uuid(),
  loan_id uuid not null references public.loans(id),
  event_id uuid not null unique references public.loan_lifecycle_events(id),
  reason text not null check (length(btrim(reason)) between 1 and 500),
  idempotency_key text not null unique check (length(btrim(idempotency_key)) between 1 and 200),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);
create index lifecycle_reversals_loan on public.loan_lifecycle_event_reversals(loan_id);
create index lifecycle_reversals_actor on public.loan_lifecycle_event_reversals(created_by);
alter table public.loan_lifecycle_event_reversals enable row level security;
revoke all on public.loan_lifecycle_event_reversals from public, anon, authenticated, service_role;
grant select on public.loan_lifecycle_event_reversals to authenticated;
create policy lifecycle_reversals_read on public.loan_lifecycle_event_reversals
  for select to authenticated using ((select private.is_active_user()));
create trigger lifecycle_reversals_immutable before update or delete on public.loan_lifecycle_event_reversals
  for each row execute function private.prevent_immutable_change();
create trigger lifecycle_reversals_audit after insert on public.loan_lifecycle_event_reversals
  for each row execute function private.write_audit_log('id');

create view private.effective_lifecycle_events with (security_invoker=true) as
  select e.* from public.loan_lifecycle_events e where not exists (
    select from public.loan_lifecycle_event_reversals r where r.event_id=e.id);
create view private.effective_cycle_resets with (security_invoker=true) as
  select c.* from public.loan_interest_cycle_resets c where not exists (
    select from public.loan_lifecycle_event_reversals r where r.event_id=c.lifecycle_event_id);
revoke all on private.effective_lifecycle_events, private.effective_cycle_resets
  from public, anon, authenticated, service_role;

-- Partial indexes cannot query a second table. Maintain only uniqueness keys here.
-- No amounts, dates or flags on the source ledgers are ever updated.
lock table public.loan_lifecycle_events, public.loan_interest_cycle_resets,
  public.loan_principal_restructures, public.loan_principal_restructure_reversals in access exclusive mode;
create table private.loan_history_slots (
  source_id uuid not null,
  slot text not null,
  loan_id uuid not null,
  effective_date date not null,
  released_by uuid,
  primary key(source_id, slot)
);
alter table private.loan_history_slots enable row level security;
revoke all on private.loan_history_slots from public, anon, authenticated, service_role;
create unique index history_active_kind on private.loan_history_slots(loan_id, effective_date, slot)
  where released_by is null;
create unique index history_active_state on private.loan_history_slots(loan_id, effective_date)
  where released_by is null and slot in ('BAD_DEBT_START','INTEREST_RESUME','SETTLEMENT');
insert into private.loan_history_slots(source_id,slot,loan_id,effective_date,released_by)
  select id,event_type::text,loan_id,effective_date,null::uuid from public.loan_lifecycle_events
  union all select lifecycle_event_id,'RESET',loan_id,effective_date,null from public.loan_interest_cycle_resets
  union all select s.id,'RESTRUCTURE',s.loan_id,s.effective_date,r.id
    from public.loan_principal_restructures s left join public.loan_principal_restructure_reversals r on r.restructure_id=s.id;

create function private.sync_history_slot() returns trigger
language plpgsql security definer set search_path='' as $$
declare conflict text;
begin
  if tg_table_name='loan_lifecycle_event_reversals' then
    update private.loan_history_slots set released_by=new.id
      where source_id=new.event_id and loan_id=new.loan_id and slot not in ('SETTLEMENT','RESTRUCTURE') and released_by is null;
    if not found then raise exception 'EVENT_NOT_ACTIVE' using errcode='23514'; end if;
  elsif tg_table_name='loan_principal_restructure_reversals' then
    update private.loan_history_slots set released_by=new.id
      where source_id=new.restructure_id and loan_id=new.loan_id and slot='RESTRUCTURE' and released_by is null;
    if not found then raise exception 'RESTRUCTURE_NOT_ACTIVE' using errcode='23514'; end if;
  elsif tg_table_name='loan_interest_cycle_resets' then
    if not exists (select from private.effective_lifecycle_events e
      where e.id=new.lifecycle_event_id and e.loan_id=new.loan_id and e.effective_date=new.effective_date
        and e.event_type in ('RATE_CHANGE','INTEREST_RESUME')) then
      raise exception 'RESET_EVENT_NOT_ACTIVE' using errcode='23514';
    end if;
    insert into private.loan_history_slots(source_id,slot,loan_id,effective_date)
      values(new.lifecycle_event_id,'RESET',new.loan_id,new.effective_date);
  elsif tg_table_name='loan_lifecycle_events' then
    insert into private.loan_history_slots(source_id,slot,loan_id,effective_date)
      values(new.id,new.event_type::text,new.loan_id,new.effective_date);
  elsif tg_table_name='loan_principal_restructures' then
    insert into private.loan_history_slots(source_id,slot,loan_id,effective_date)
      values(new.id,'RESTRUCTURE',new.loan_id,new.effective_date);
  end if;
  return new;
exception when unique_violation then
  get stacked diagnostics conflict = constraint_name;
  if conflict not in ('history_active_kind','history_active_state') then raise; end if;
  raise exception 'HISTORY_DATE_CONFLICT' using errcode='23505', constraint=conflict;
end;
$$;
revoke all on function private.sync_history_slot() from public, anon, authenticated, service_role;
create trigger lifecycle_slot after insert on public.loan_lifecycle_events
  for each row execute function private.sync_history_slot();
create trigger reset_slot after insert on public.loan_interest_cycle_resets
  for each row execute function private.sync_history_slot();
create trigger release_lifecycle_slot after insert on public.loan_lifecycle_event_reversals
  for each row execute function private.sync_history_slot();
create trigger restructure_slot after insert on public.loan_principal_restructures
  for each row execute function private.sync_history_slot();
create trigger release_restructure_slot after insert on public.loan_principal_restructure_reversals
  for each row execute function private.sync_history_slot();

-- Swap the old date constraints only after the equivalent live indexes are populated.
alter table public.loan_lifecycle_events drop constraint lifecycle_unique_kind_per_day;
drop index public.lifecycle_one_state_event_per_day;
alter table public.loan_interest_cycle_resets drop constraint loan_interest_cycle_resets_loan_id_effective_date_key;
alter table public.loan_principal_restructures drop constraint loan_principal_restructures_one_per_day;
create index cycle_resets_by_event on public.loan_interest_cycle_resets(lifecycle_event_id);
create index cycle_resets_by_loan on public.loan_interest_cycle_resets(loan_id,effective_date);

create function private.check_history_reversal(p_loan uuid, p_effective date) returns void
language plpgsql set search_path='' as $$
begin
  if exists(select from private.od_transferred where loan_id=p_loan) then
    raise exception 'LOAN_TRANSFERRED' using errcode='23514';
  end if;
  if exists(select from public.loan_lifecycle_events e where e.loan_id=p_loan and e.event_type='SETTLEMENT'
    and not exists(select from public.loan_settlement_reversals r where r.settlement_event_id=e.id)) then
    raise exception 'UNDO_SETTLEMENT_FIRST' using errcode='23514';
  end if;
  if exists(select from private.wait_state(p_loan) w where w.effective_date>p_effective) then
    raise exception 'UNDO_WAIT_FIRST' using errcode='23514';
  end if;
end;
$$;
create function private.retire_interest_notice(p_loan uuid) returns void
language sql set search_path='' as $$
  -- The existing trigger closes outstanding deliveries, the scheduler reevaluates the loan.
  update public.notifications set superseded_at=now(),updated_at=now()
    where loan_id=p_loan and type='INTEREST_DUE' and superseded_at is null;
$$;
revoke all on function private.check_history_reversal(uuid,date), private.retire_interest_notice(uuid)
  from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.calculate_with_pauses(p_loan_id uuid, p_as_of_date date, p_pauses datemultirange)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  loan_row public.loans%rowtype;
  settlement_date date;
  calculation_end date;
  period_start date;
  period_end date;
  scheduled_limit date;
  period_kind public.interest_period_kind;
  opening_interest_balance bigint := 0;
  closing_interest_balance bigint := 0;
  accrued_interest bigint := 0;
  interest_payments bigint := 0;
  principal_outstanding bigint := 0;
  segments jsonb := '[]'::jsonb;
  periods jsonb := '[]'::jsonb;
  calculated_status public.loan_status;
  latest_state public.lifecycle_event_type;
  next_restructure_date date;
begin
  perform private.require_active_user();

  if p_as_of_date is null then
    raise exception 'as_of_date is required' using errcode = '22004';
  end if;

  select * into strict loan_row
  from private.portfolio_loans
  where id = p_loan_id;

  if p_as_of_date < loan_row.disbursement_date then
    raise exception 'as_of_date cannot precede loan disbursement'
      using errcode = '22007';
  end if;

  select min(settlement.effective_date) into settlement_date
  from public.loan_lifecycle_events as settlement
  where settlement.loan_id = p_loan_id
    and settlement.event_type = 'SETTLEMENT'
    and settlement.effective_date <= p_as_of_date
    and not exists (
      select 1
      from public.loan_settlement_reversals as settlement_reversal
      where settlement_reversal.settlement_event_id = settlement.id
    );

  calculation_end := least(p_as_of_date, coalesce(settlement_date, p_as_of_date));

  select loan_row.original_principal_vnd - coalesce(sum(t.amount_vnd), 0)
  into principal_outstanding
  from private.portfolio_transactions as t
  where t.loan_id = p_loan_id
    and t.type = 'PRINCIPAL_PAYMENT'
    and t.transaction_date <= calculation_end
    and not exists (
      select 1
      from private.portfolio_transactions as reversal
      where reversal.type = 'REVERSAL'
        and reversal.reversal_of_id = t.id
    );

  if principal_outstanding < 0 then
    raise exception 'Principal outstanding cannot be negative'
      using errcode = '23514';
  end if;

  scheduled_limit := least(loan_row.maturity_date, calculation_end);
  period_start := loan_row.disbursement_date;

  while period_start <= scheduled_limit loop
    period_end := least(
      period_start + loan_row.interest_cycle_days - 1,
      scheduled_limit
    );

    select min(restructure.effective_date)
    into next_restructure_date
    from public.loan_principal_restructures as restructure
    where restructure.loan_id = p_loan_id
      and restructure.effective_date > period_start
      and restructure.effective_date <= period_end
      and not exists (
        select 1
        from public.loan_principal_restructure_reversals as reversal
        where reversal.restructure_id = restructure.id
      );

    select least(next_restructure_date, min(reset.effective_date))
    into next_restructure_date
    from private.effective_cycle_resets reset
    where reset.loan_id = p_loan_id
      and reset.effective_date > period_start
      and reset.effective_date <= period_end;

    if next_restructure_date is not null then
      period_end := next_restructure_date - 1;
    end if;

    if settlement_date is not null and period_end = settlement_date then
      period_kind := 'SETTLEMENT';
    else
      period_kind := 'SCHEDULED';
    end if;

    with effective_transactions as (
      select t.*
      from private.portfolio_transactions as t
      where t.loan_id = p_loan_id
        and t.type <> 'REVERSAL'
        and not exists (
          select 1
          from private.portfolio_transactions as reversal
          where reversal.type = 'REVERSAL'
            and reversal.reversal_of_id = t.id
        )
    ),
    days as (
      select
        generated.day::date as business_date,
        loan_row.original_principal_vnd - coalesce((
          select sum(t.amount_vnd)
          from effective_transactions as t
          where t.type = 'PRINCIPAL_PAYMENT'
            and private.principal_payment_effective_date(t.id, t.transaction_date) <= generated.day::date
        ), 0) as principal_vnd,
        coalesce((
          select event.daily_rate_percent
          from private.effective_lifecycle_events as event
          where event.loan_id = p_loan_id
            and event.event_type in ('RATE_CHANGE', 'INTEREST_RESUME')
            and event.daily_rate_percent is not null
            and event.effective_date <= generated.day::date
          order by event.effective_date desc, event.created_at desc, event.id desc
          limit 1
        ), loan_row.initial_daily_rate_percent) as daily_rate_percent,
        coalesce((
          select state_event.event_type <> 'BAD_DEBT_START'
          from private.effective_lifecycle_events as state_event
          where state_event.loan_id = p_loan_id
            and state_event.event_type in ('BAD_DEBT_START', 'INTEREST_RESUME')
            and case
              when state_event.event_type = 'BAD_DEBT_START'
                then state_event.effective_date + 1
              else state_event.effective_date
            end <= generated.day::date
          order by
            case
              when state_event.event_type = 'BAD_DEBT_START'
                then state_event.effective_date + 1
              else state_event.effective_date
            end desc,
            case when state_event.event_type = 'INTEREST_RESUME' then 1 else 0 end desc,
            state_event.created_at desc,
            state_event.id desc
          limit 1
        ), true) as accrues_interest
      from generate_series(
        period_start::timestamp,
        period_end::timestamp,
        interval '1 day'
      ) as generated(day)
    ),
    accruing_days as (
      select *
      from days
      where accrues_interest and not (p_pauses @> business_date)
        and principal_vnd > 0
    ),
    with_previous as (
      select
        *,
        lag(business_date) over (order by business_date) as previous_date,
        lag(principal_vnd) over (order by business_date) as previous_principal,
        lag(daily_rate_percent) over (order by business_date) as previous_rate
      from accruing_days
    ),
    marked as (
      select
        *,
        case
          when previous_date is null
            or business_date <> previous_date + 1
            or principal_vnd <> previous_principal
            or daily_rate_percent <> previous_rate
          then 1
          else 0
        end as starts_new_segment
      from with_previous
    ),
    numbered as (
      select
        *,
        sum(starts_new_segment) over (order by business_date) as segment_number
      from marked
    ),
    grouped as (
      select
        segment_number,
        min(business_date) as start_date,
        max(business_date) as end_date,
        count(*)::integer as day_count,
        principal_vnd,
        daily_rate_percent
      from numbered
      group by segment_number, principal_vnd, daily_rate_percent
    )
    select
      coalesce(round((
        select sum(
          principal_vnd::numeric * daily_rate_percent / 100
        )
        from accruing_days
      ))::bigint, 0),
      coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'startDate', start_date::text,
            'endDate', end_date::text,
            'dayCount', day_count,
            'principalVnd', principal_vnd::text,
            'dailyRatePercent', private.decimal_text(daily_rate_percent)
          ) order by start_date
        )
        from grouped
      ), '[]'::jsonb)
    into accrued_interest, segments;

    select coalesce(sum(t.amount_vnd), 0)
    into interest_payments
    from private.portfolio_transactions as t
    where t.loan_id = p_loan_id
      and t.type = 'INTEREST_PAYMENT'
      and private.interest_payment_allocation_date(t.id, t.transaction_date) between period_start and period_end
      and t.transaction_date <= calculation_end
      and not exists (
        select 1
        from private.portfolio_transactions as reversal
        where reversal.type = 'REVERSAL'
          and reversal.reversal_of_id = t.id
      );

    closing_interest_balance :=
      opening_interest_balance + accrued_interest - interest_payments;

    periods := periods || jsonb_build_array(jsonb_build_object(
      'kind', period_kind::text,
      'startDate', period_start::text,
      'endDate', period_end::text,
      'dayCount', period_end - period_start + 1,
      'segments', segments,
      'openingInterestBalanceVnd', opening_interest_balance::text,
      'accruedInterestVnd', accrued_interest::text,
      'interestPaymentsVnd', interest_payments::text,
      'closingInterestBalanceVnd', closing_interest_balance::text,
      'openingPrincipalVnd', (
        loan_row.original_principal_vnd - coalesce((
          select sum(t.amount_vnd)
          from private.portfolio_transactions as t
          where t.loan_id = p_loan_id
            and t.type = 'PRINCIPAL_PAYMENT'
            and private.principal_payment_effective_date(t.id, t.transaction_date) <= period_start
            and not exists (
              select 1
              from private.portfolio_transactions as reversal
              where reversal.type = 'REVERSAL'
                and reversal.reversal_of_id = t.id
            )
        ), 0)
      )::text,
      'closingPrincipalVnd', (
        loan_row.original_principal_vnd - coalesce((
          select sum(t.amount_vnd)
          from private.portfolio_transactions as t
          where t.loan_id = p_loan_id
            and t.type = 'PRINCIPAL_PAYMENT'
            and t.transaction_date <= period_end
            and not exists (
              select 1
              from private.portfolio_transactions as reversal
              where reversal.type = 'REVERSAL'
                and reversal.reversal_of_id = t.id
            )
        ), 0)
      )::text
    ));

    opening_interest_balance := closing_interest_balance;
    period_start := period_end + 1;
  end loop;

  if calculation_end > loan_row.maturity_date then
    period_start := loan_row.maturity_date + 1;
    period_end := calculation_end;

    if settlement_date is not null and period_end = settlement_date then
      period_kind := 'SETTLEMENT';
    else
      period_kind := 'OVERDUE';
    end if;

    with effective_transactions as (
      select t.*
      from private.portfolio_transactions as t
      where t.loan_id = p_loan_id
        and t.type <> 'REVERSAL'
        and not exists (
          select 1
          from private.portfolio_transactions as reversal
          where reversal.type = 'REVERSAL'
            and reversal.reversal_of_id = t.id
        )
    ),
    days as (
      select
        generated.day::date as business_date,
        loan_row.original_principal_vnd - coalesce((
          select sum(t.amount_vnd)
          from effective_transactions as t
          where t.type = 'PRINCIPAL_PAYMENT'
            and private.principal_payment_effective_date(t.id, t.transaction_date) <= generated.day::date
        ), 0) as principal_vnd,
        coalesce((
          select event.daily_rate_percent
          from private.effective_lifecycle_events as event
          where event.loan_id = p_loan_id
            and event.event_type in ('RATE_CHANGE', 'INTEREST_RESUME')
            and event.daily_rate_percent is not null
            and event.effective_date <= generated.day::date
          order by event.effective_date desc, event.created_at desc, event.id desc
          limit 1
        ), loan_row.initial_daily_rate_percent) as daily_rate_percent,
        coalesce((
          select state_event.event_type <> 'BAD_DEBT_START'
          from private.effective_lifecycle_events as state_event
          where state_event.loan_id = p_loan_id
            and state_event.event_type in ('BAD_DEBT_START', 'INTEREST_RESUME')
            and case
              when state_event.event_type = 'BAD_DEBT_START'
                then state_event.effective_date + 1
              else state_event.effective_date
            end <= generated.day::date
          order by
            case
              when state_event.event_type = 'BAD_DEBT_START'
                then state_event.effective_date + 1
              else state_event.effective_date
            end desc,
            case when state_event.event_type = 'INTEREST_RESUME' then 1 else 0 end desc,
            state_event.created_at desc,
            state_event.id desc
          limit 1
        ), true) as accrues_interest
      from generate_series(
        period_start::timestamp,
        period_end::timestamp,
        interval '1 day'
      ) as generated(day)
    ),
    accruing_days as (
      select *
      from days
      where accrues_interest and not (p_pauses @> business_date)
        and principal_vnd > 0
    ),
    with_previous as (
      select
        *,
        lag(business_date) over (order by business_date) as previous_date,
        lag(principal_vnd) over (order by business_date) as previous_principal,
        lag(daily_rate_percent) over (order by business_date) as previous_rate
      from accruing_days
    ),
    marked as (
      select
        *,
        case
          when previous_date is null
            or business_date <> previous_date + 1
            or principal_vnd <> previous_principal
            or daily_rate_percent <> previous_rate
          then 1
          else 0
        end as starts_new_segment
      from with_previous
    ),
    numbered as (
      select
        *,
        sum(starts_new_segment) over (order by business_date) as segment_number
      from marked
    ),
    grouped as (
      select
        segment_number,
        min(business_date) as start_date,
        max(business_date) as end_date,
        count(*)::integer as day_count,
        principal_vnd,
        daily_rate_percent
      from numbered
      group by segment_number, principal_vnd, daily_rate_percent
    )
    select
      coalesce(round((
        select sum(
          principal_vnd::numeric * daily_rate_percent / 100
        )
        from accruing_days
      ))::bigint, 0),
      coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'startDate', start_date::text,
            'endDate', end_date::text,
            'dayCount', day_count,
            'principalVnd', principal_vnd::text,
            'dailyRatePercent', private.decimal_text(daily_rate_percent)
          ) order by start_date
        )
        from grouped
      ), '[]'::jsonb)
    into accrued_interest, segments;

    select coalesce(sum(t.amount_vnd), 0)
    into interest_payments
    from private.portfolio_transactions as t
    where t.loan_id = p_loan_id
      and t.type = 'INTEREST_PAYMENT'
      and private.interest_payment_allocation_date(t.id, t.transaction_date) between period_start and period_end
      and t.transaction_date <= calculation_end
      and not exists (
        select 1
        from private.portfolio_transactions as reversal
        where reversal.type = 'REVERSAL'
          and reversal.reversal_of_id = t.id
      );

    closing_interest_balance :=
      opening_interest_balance + accrued_interest - interest_payments;

    periods := periods || jsonb_build_array(jsonb_build_object(
      'kind', period_kind::text,
      'startDate', period_start::text,
      'endDate', period_end::text,
      'dayCount', period_end - period_start + 1,
      'segments', segments,
      'openingInterestBalanceVnd', opening_interest_balance::text,
      'accruedInterestVnd', accrued_interest::text,
      'interestPaymentsVnd', interest_payments::text,
      'closingInterestBalanceVnd', closing_interest_balance::text,
      'openingPrincipalVnd', (
        loan_row.original_principal_vnd - coalesce((
          select sum(t.amount_vnd)
          from private.portfolio_transactions as t
          where t.loan_id = p_loan_id
            and t.type = 'PRINCIPAL_PAYMENT'
            and private.principal_payment_effective_date(t.id, t.transaction_date) <= period_start
            and not exists (
              select 1
              from private.portfolio_transactions as reversal
              where reversal.type = 'REVERSAL'
                and reversal.reversal_of_id = t.id
            )
        ), 0)
      )::text,
      'closingPrincipalVnd', principal_outstanding::text
    ));

    opening_interest_balance := closing_interest_balance;
  end if;

  select event_type into latest_state
  from private.effective_lifecycle_events
  where loan_id = p_loan_id
    and event_type in ('BAD_DEBT_START', 'INTEREST_RESUME')
    and effective_date <= calculation_end
  order by effective_date desc, created_at desc, id desc
  limit 1;

  calculated_status := case
    when settlement_date is not null then 'SETTLED'::public.loan_status
    when latest_state = 'BAD_DEBT_START' then 'BAD_DEBT'::public.loan_status
    when p_as_of_date > loan_row.maturity_date then 'OVERDUE'::public.loan_status
    else 'ACTIVE'::public.loan_status
  end;

  return jsonb_build_object(
    'loanId', p_loan_id::text,
    'asOfDate', p_as_of_date::text,
    'maturityDate', loan_row.maturity_date::text,
    'status', calculated_status::text,
    'principalOutstandingVnd', principal_outstanding::text,
    'interestBalanceVnd', opening_interest_balance::text,
    'periods', periods
  );
end;
$function$;
CREATE OR REPLACE FUNCTION private.interest_schedule_anchor_date(p_loan_id uuid, p_disbursement_date date, p_as_of_date date)
 RETURNS date
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(max(boundary), p_disbursement_date) from (
    select r.effective_date as boundary from public.loan_principal_restructures r
    where r.loan_id = p_loan_id and r.effective_date <= p_as_of_date
      and not exists (select 1 from public.loan_principal_restructure_reversals v where v.restructure_id = r.id)
    union all
    select r.effective_date from private.effective_cycle_resets r
    where r.loan_id = p_loan_id and r.effective_date <= p_as_of_date
  ) boundaries
$function$;
CREATE OR REPLACE FUNCTION private.change_principal_wait(p_loan_id uuid, p_key uuid, p_operation text, p_date date, p_mode text, p_day integer, p_once date, p_expected text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  today date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
  actor uuid := auth.uid();
  loan public.loans;
  current_state public.principal_wait_events;
  previous_state public.principal_wait_events;
  existing public.principal_wait_events;
  ranges datemultirange;
  start_wait date;
  configured date := today;
  effective date;
  request_data jsonb;
  before_calc jsonb;
  after_calc jsonb;
  result jsonb;
  token text;
  version_no integer;
  target_id uuid;
begin
  perform private.require_writer();
  if actor is null then raise exception 'Login required' using errcode='42501'; end if;
  if p_operation is null or p_operation not in ('PAUSE','RESUME','UNDO','REMINDER')
     or p_key is null or p_mode is null or p_mode not in ('MONTHLY','OFF','ONCE')
     or (p_operation in ('PAUSE','RESUME')) <> (p_date is not null)
     or (p_mode='MONTHLY') <> (p_day is not null) or (p_mode='ONCE') <> (p_once is not null)
     or p_day not between 1 and 31 or (p_operation in ('UNDO','RESUME') and p_mode <> 'OFF')
     or not isfinite(p_date) or not isfinite(p_once)
    then raise exception 'Invalid wait request' using errcode='22023'; end if;

  request_data := jsonb_build_array(p_loan_id,actor,p_operation,p_date,p_mode,p_day,p_once);
  perform private.lock_idempotency_key('principal_wait',p_key::text);
  select * into existing from public.principal_wait_events where idempotency_key=p_key;
  if found then
    if existing.request <> request_data or existing.preview->>'token' is distinct from p_expected then
      raise exception 'Wait key reused' using errcode='23505';
    end if;
    return existing.preview;
  end if;

  select * into strict loan from public.loans where id=p_loan_id for update;
  if p_date < loan.disbursement_date or p_date > today or p_once < today then
    raise exception 'Invalid wait date' using errcode='22007';
  end if;
  current_state := private.wait_state(p_loan_id);
  select coalesce(max(revision),0)+1 into version_no from public.principal_wait_events where loan_id=p_loan_id;
  ranges := coalesce(current_state.paused_days,'{}'::datemultirange);
  select lower(r) into start_wait from unnest(ranges) r where upper_inf(r);
  before_calc := private.calculate_loan_json(p_loan_id,today);
  if loan.status='SETTLED' or before_calc->>'status' in ('SETTLED','BAD_DEBT') then
    raise exception 'Inactive loan' using errcode='23514';
  end if;

  case p_operation
    when 'PAUSE' then
      if start_wait is not null or p_date < current_state.effective_date
        or (before_calc->>'principalOutstandingVnd')::bigint <= 0 then
        raise exception 'Cannot pause here' using errcode='23514';
      end if;
      effective := p_date + 1;
      ranges := ranges + datemultirange(daterange(effective,null,'[)'));
    when 'RESUME' then
      if start_wait is null or p_date <= start_wait then raise exception 'Invalid resume' using errcode='23514'; end if;
      effective := p_date;
      ranges := ranges - datemultirange(daterange(effective,null,'[)'));
    when 'REMINDER' then
      if start_wait is null then raise exception 'Not waiting' using errcode='23514'; end if;
      effective := start_wait;
    when 'UNDO' then
      if current_state.id is null then raise exception 'Nothing to undo' using errcode='23514'; end if;
      previous_state := private.wait_state(p_loan_id,current_state.revision);
      target_id := current_state.id;
      ranges := coalesce(previous_state.paused_days,'{}'::datemultirange);
      effective := current_state.effective_date;
      p_mode := coalesce(previous_state.reminder_mode,'OFF');
      p_day := previous_state.month_day;
      p_once := previous_state.once_on;
      configured := coalesce(previous_state.configured_on,today);
  end case;
  if p_operation <> 'UNDO' and p_once < effective then
    raise exception 'Reminder before start of wait' using errcode='22007';
  end if;
  if exists(select 1 from private.effective_lifecycle_events e where e.loan_id=p_loan_id
      and (e.effective_date >= effective or (e.event_type='BAD_DEBT_START' and e.effective_date=effective-1))
      and not exists(select 1 from public.loan_settlement_reversals r where r.settlement_event_id=e.id))
    or exists(select 1 from public.loan_principal_restructures s where s.loan_id=p_loan_id and s.effective_date >= effective
      and not exists(select 1 from public.loan_principal_restructure_reversals r where r.restructure_id=s.id))
    or exists(select 1 from public.legacy_loan_onboardings o where o.loan_id=p_loan_id and o.as_of_date >= effective)
    then raise exception 'Wait conflicts with later events' using errcode='23514'; end if;

  after_calc := private.calculate_with_pauses(p_loan_id,today,ranges);
  if (after_calc->>'interestBalanceVnd')::bigint < 0 and
     (after_calc->>'interestBalanceVnd')::bigint < (before_calc->>'interestBalanceVnd')::bigint then
    raise exception 'Wait creates prepaid credit' using errcode='23514';
  end if;
  result := jsonb_build_object('asOf',today,'effective',effective,'operation',p_operation,
    'principal',before_calc->>'principalOutstandingVnd','before',before_calc->>'interestBalanceVnd',
    'after',after_calc->>'interestBalanceVnd',
    'delta',((after_calc->>'interestBalanceVnd')::bigint-(before_calc->>'interestBalanceVnd')::bigint)::text,
    'mode',p_mode,'next',case when p_once is null or p_once >= today then
       private.wait_reminder_on(p_mode,p_day,p_once,greatest(today,configured,effective)) end);
  token := encode(sha256(convert_to(jsonb_build_array(request_data,p_key,version_no,target_id,
    loan.updated_at,before_calc,after_calc,result)::text,'UTF8')),'hex');
  result := result || jsonb_build_object('token',token);
  if p_expected is null then return result; end if;
  if p_expected <> token then raise exception 'Stale wait preview' using errcode='40001'; end if;

  insert into public.principal_wait_events(loan_id,revision,operation,effective_date,paused_days,
    reminder_mode,month_day,once_on,configured_on,reversal_of,request,preview,idempotency_key,created_by)
  values(p_loan_id,version_no,p_operation,effective,ranges,p_mode,p_day,p_once,configured,
    target_id,request_data,result,p_key,actor);
  perform private.rebuild_loan_interest_periods(p_loan_id,today);
  -- Invalidate old amounts immediately; the scheduler creates remaining obligations.
  update public.notifications set superseded_at=now(), updated_at=now()
  where loan_id=p_loan_id and superseded_at is null and
    (type='PRINCIPAL_REMINDER' or (type='INTEREST_DUE' and p_operation <> 'REMINDER'
      and (after_calc->>'interestBalanceVnd')::bigint <= 0));
  return result;
end;
$function$;
CREATE OR REPLACE FUNCTION private.dashboard_loan_state_at(p_loan_id uuid, p_as_of_date date)
 RETURNS TABLE(calculated_status public.loan_status, principal_outstanding_vnd bigint, calculation_end date)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with loan_row as (
    select loan.*
    from private.portfolio_loans as loan
    where loan.id = p_loan_id
  ), settlement as (
    select min(event.effective_date) as effective_date
    from private.effective_lifecycle_events as event
    where event.loan_id = p_loan_id
      and event.event_type = 'SETTLEMENT'
      and event.effective_date <= p_as_of_date
      and not exists (
        select 1
        from public.loan_settlement_reversals as reversal
        where reversal.settlement_event_id = event.id
      )
  ), snapshot as (
    select
      loan.*,
      settlement.effective_date as settlement_date,
      least(p_as_of_date, coalesce(settlement.effective_date, p_as_of_date)) as effective_end
    from loan_row as loan
    cross join settlement
  ), latest_state as (
    select event.event_type
    from snapshot
    join lateral (
      select state_event.event_type
      from private.effective_lifecycle_events as state_event
      where state_event.loan_id = snapshot.id
        and state_event.event_type in ('BAD_DEBT_START', 'INTEREST_RESUME')
        and state_event.effective_date <= snapshot.effective_end
      order by state_event.effective_date desc, state_event.created_at desc, state_event.id desc
      limit 1
    ) as event on true
  )
  select
    case
      when snapshot.settlement_date is not null then 'SETTLED'::public.loan_status
      when (select event_type from latest_state) = 'BAD_DEBT_START' then 'BAD_DEBT'::public.loan_status
      when p_as_of_date > snapshot.maturity_date then 'OVERDUE'::public.loan_status
      else 'ACTIVE'::public.loan_status
    end,
    snapshot.original_principal_vnd - coalesce((
      select sum(transaction.amount_vnd)
      from private.portfolio_transactions as transaction
      where transaction.loan_id = snapshot.id
        and transaction.type = 'PRINCIPAL_PAYMENT'
        and transaction.transaction_date <= snapshot.effective_end
        and not exists (
          select 1
          from private.portfolio_transactions as reversal
          where reversal.type = 'REVERSAL'
            and reversal.reversal_of_id = transaction.id
        )
    ), 0),
    snapshot.effective_end
  from snapshot;
$function$;
CREATE OR REPLACE FUNCTION private.loan_listing_facts(p_as_of_date date, p_query text DEFAULT NULL::text, p_disbursed_from date DEFAULT NULL::date, p_disbursed_to date DEFAULT NULL::date)
 RETURNS TABLE(loan_id uuid, calculated_status public.loan_status, principal_outstanding_vnd bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select
    loan.id,
    case
      when settlement.effective_date is not null then 'SETTLED'::public.loan_status
      when state.event_type = 'BAD_DEBT_START' then 'BAD_DEBT'::public.loan_status
      when p_as_of_date > loan.maturity_date then 'OVERDUE'::public.loan_status
      else 'ACTIVE'::public.loan_status
    end,
    loan.original_principal_vnd - coalesce(principal.paid_vnd, 0)
  from private.portfolio_loans as loan
  join public.counterparties as counterparty on counterparty.id = loan.counterparty_id
  left join lateral (
    select event.effective_date
    from private.effective_lifecycle_events as event
    where event.loan_id = loan.id
      and event.event_type = 'SETTLEMENT'
      and event.effective_date <= p_as_of_date
      and not exists (
        select 1 from public.loan_settlement_reversals as reversal
        where reversal.settlement_event_id = event.id
          and reversal.reversal_date <= p_as_of_date
      )
    order by event.effective_date, event.created_at, event.id
    limit 1
  ) as settlement on true
  left join lateral (
    select event.event_type
    from private.effective_lifecycle_events as event
    where event.loan_id = loan.id
      and event.event_type in ('BAD_DEBT_START', 'INTEREST_RESUME')
      and event.effective_date <= least(p_as_of_date, coalesce(settlement.effective_date, p_as_of_date))
    order by event.effective_date desc, event.created_at desc, event.id desc
    limit 1
  ) as state on true
  left join lateral (
    select coalesce(sum(transaction.amount_vnd), 0)::bigint as paid_vnd
    from private.portfolio_transactions as transaction
    where transaction.loan_id = loan.id
      and transaction.type = 'PRINCIPAL_PAYMENT'
      and transaction.transaction_date <= least(p_as_of_date, coalesce(settlement.effective_date, p_as_of_date))
      and not exists (
        select 1 from private.portfolio_transactions as reversal
        where reversal.type = 'REVERSAL' and reversal.reversal_of_id = transaction.id
          and reversal.transaction_date <= p_as_of_date
      )
  ) as principal on true
  where not loan.is_test_data
    and (nullif(btrim(p_query), '') is null
      or loan.name ilike '%' || btrim(p_query) || '%'
      or counterparty.name ilike '%' || btrim(p_query) || '%')
    and (p_disbursed_from is null or loan.disbursement_date >= p_disbursed_from)
    and (p_disbursed_to is null or loan.disbursement_date <= p_disbursed_to);
$function$;
CREATE OR REPLACE FUNCTION public.preview_principal_restructure(p_loan_id uuid, p_effective_date date, p_principal_payment_vnd bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  loan_row public.loans%rowtype;
  closing_calculation jsonb;
  principal_before bigint;
  principal_after bigint;
  interest_balance bigint;
  interest_to_settle bigint;
  principal_paid_on_effective_date bigint;
  interest_paid_on_effective_date bigint;
  daily_rate numeric;
  new_period_end date;
  new_period_days integer;
  new_period_interest bigint;
  today_vietnam date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
begin
  perform private.require_active_user();
  if p_effective_date is null then raise exception 'effective_date is required' using errcode = '22004'; end if;
  if p_principal_payment_vnd is null or p_principal_payment_vnd <= 0 then raise exception 'principal_payment_vnd must be positive' using errcode = '22023'; end if;
  select * into strict loan_row from private.portfolio_loans where id = p_loan_id;
  if p_effective_date <= loan_row.disbursement_date then raise exception 'Restructure date must be after disbursement' using errcode = '22007'; end if;
  if p_effective_date > today_vietnam then raise exception 'Restructure date cannot be in the future' using errcode = '22007'; end if;
  if loan_row.maturity_date is not null and p_effective_date > loan_row.maturity_date then raise exception 'Restructure date cannot be after maturity' using errcode = '22007'; end if;

  closing_calculation := private.calculate_loan_json(p_loan_id, p_effective_date - 1);
  if closing_calculation ->> 'status' <> 'ACTIVE' then raise exception 'Only active loans can reset principal and interest cycle' using errcode = '23514'; end if;
  principal_before := (closing_calculation ->> 'principalOutstandingVnd')::bigint;
  interest_balance := (closing_calculation ->> 'interestBalanceVnd')::bigint;

  select coalesce(sum(t.amount_vnd), 0) into principal_paid_on_effective_date
  from private.portfolio_transactions t
  where t.loan_id = p_loan_id and t.type = 'PRINCIPAL_PAYMENT' and t.transaction_date = p_effective_date
    and not exists (select 1 from private.portfolio_transactions r where r.type = 'REVERSAL' and r.reversal_of_id = t.id);
  select coalesce(sum(t.amount_vnd), 0) into interest_paid_on_effective_date
  from private.portfolio_transactions t
  where t.loan_id = p_loan_id and t.type = 'INTEREST_PAYMENT' and t.transaction_date = p_effective_date
    and not exists (select 1 from private.portfolio_transactions r where r.type = 'REVERSAL' and r.reversal_of_id = t.id);

  principal_before := principal_before - principal_paid_on_effective_date;
  interest_balance := interest_balance - interest_paid_on_effective_date;
  principal_after := principal_before - p_principal_payment_vnd;
  if principal_before <= 0 or principal_after <= 0 then raise exception 'Use settlement when paying all remaining principal' using errcode = '23514'; end if;
  interest_to_settle := greatest(interest_balance, 0);

  select coalesce((select event.daily_rate_percent from private.effective_lifecycle_events event
    where event.loan_id = p_loan_id and event.event_type in ('RATE_CHANGE', 'INTEREST_RESUME')
      and event.daily_rate_percent is not null and event.effective_date <= p_effective_date
    order by event.effective_date desc, event.created_at desc, event.id desc limit 1), loan_row.initial_daily_rate_percent) into daily_rate;
  new_period_end := least(coalesce(loan_row.maturity_date, 'infinity'::date), p_effective_date + loan_row.interest_cycle_days - 1);
  new_period_days := new_period_end - p_effective_date + 1;
  new_period_interest := round(principal_after::numeric * daily_rate / 100 * new_period_days)::bigint;
  return jsonb_build_object(
    'loanId', p_loan_id::text, 'effectiveDate', p_effective_date::text, 'interestThroughDate', (p_effective_date - 1)::text,
    'principalBeforeVnd', principal_before::text, 'principalPaymentVnd', p_principal_payment_vnd::text, 'principalAfterVnd', principal_after::text,
    'interestBalanceBeforeVnd', interest_balance::text, 'interestToSettleVnd', interest_to_settle::text,
    'newPeriodStartDate', p_effective_date::text, 'newPeriodEndDate', new_period_end::text, 'newPeriodDayCount', new_period_days,
    'newPeriodInterestVnd', new_period_interest::text, 'dailyRatePercent', private.decimal_text(daily_rate)
  );
end;
$function$;
CREATE OR REPLACE FUNCTION public.record_lifecycle_event(p_loan_id uuid, p_event_type public.lifecycle_event_type, p_effective_date date, p_idempotency_key text, p_daily_rate_percent numeric DEFAULT NULL::numeric, p_note text DEFAULT NULL::text, p_recalculate_through date DEFAULT NULL::date)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  existing public.loan_lifecycle_events%rowtype;
  event_id uuid;
  calculation_date date;
  resolved_daily_rate_percent numeric;
  latest_state public.lifecycle_event_type;
begin
  perform private.require_writer();

  perform 1 from public.loans where id = p_loan_id for update;
  if not found then
    raise exception 'Loan does not exist' using errcode = 'P0002';
  end if;

  if p_event_type not in ('RATE_CHANGE', 'BAD_DEBT_START', 'INTEREST_RESUME') then
    raise exception 'Use the settlement RPC for SETTLEMENT events'
      using errcode = '22023';
  end if;

  if btrim(coalesce(p_idempotency_key, '')) = '' then
    raise exception 'idempotency_key is required' using errcode = '22023';
  end if;

  resolved_daily_rate_percent := p_daily_rate_percent;

  if p_event_type = 'RATE_CHANGE' and resolved_daily_rate_percent is null then
    raise exception 'RATE_CHANGE requires daily_rate_percent'
      using errcode = '22023';
  end if;

  if p_event_type = 'INTEREST_RESUME' and resolved_daily_rate_percent is null then
    select coalesce((
      select event.daily_rate_percent
      from private.effective_lifecycle_events as event
      where event.loan_id = p_loan_id
        and event.event_type in ('RATE_CHANGE', 'INTEREST_RESUME')
        and event.daily_rate_percent is not null
        and event.effective_date < p_effective_date
      order by event.effective_date desc, event.created_at desc, event.id desc
      limit 1
    ), loan.initial_daily_rate_percent)
    into resolved_daily_rate_percent
    from public.loans as loan
    where loan.id = p_loan_id;
  end if;

  if p_event_type = 'BAD_DEBT_START' and resolved_daily_rate_percent is not null then
    raise exception 'BAD_DEBT_START does not accept daily_rate_percent'
      using errcode = '22023';
  end if;

  select * into existing
  from public.loan_lifecycle_events
  where idempotency_key = p_idempotency_key;

  if found then
    if existing.loan_id is distinct from p_loan_id
       or existing.event_type is distinct from p_event_type
       or existing.effective_date is distinct from p_effective_date
       or existing.daily_rate_percent is distinct from resolved_daily_rate_percent
       or existing.note is distinct from p_note then
      raise exception 'Idempotency key is already used with different input'
        using errcode = '23505';
    end if;

    return existing.id;
  end if;

  select event_type into latest_state
  from private.effective_lifecycle_events
  where loan_id = p_loan_id
    and event_type in ('BAD_DEBT_START', 'INTEREST_RESUME')
    and effective_date < p_effective_date
  order by effective_date desc, created_at desc, id desc
  limit 1;

  if p_event_type = 'BAD_DEBT_START' and latest_state = 'BAD_DEBT_START' then
    raise exception 'Interest accrual is already paused for bad debt'
      using errcode = '23514';
  end if;

  if p_event_type = 'INTEREST_RESUME'
     and latest_state is distinct from 'BAD_DEBT_START' then
    raise exception 'Interest can only resume after a bad-debt pause'
      using errcode = '23514';
  end if;

  insert into public.loan_lifecycle_events (
    loan_id,
    event_type,
    effective_date,
    daily_rate_percent,
    note,
    idempotency_key,
    created_by
  ) values (
    p_loan_id,
    p_event_type,
    p_effective_date,
    resolved_daily_rate_percent,
    p_note,
    p_idempotency_key,
    (select auth.uid())
  ) returning id into event_id;

  calculation_date := greatest(
    p_effective_date,
    coalesce(
      p_recalculate_through,
      (now() at time zone 'Asia/Ho_Chi_Minh')::date
    )
  );
  perform private.rebuild_loan_interest_periods(p_loan_id, calculation_date);

  return event_id;
end;
$function$;
CREATE OR REPLACE FUNCTION public.record_lifecycle_event_v3(p_loan_id uuid, p_event_type public.lifecycle_event_type, p_effective_date date, p_idempotency_key text, p_period_rate_percent numeric DEFAULT NULL::numeric, p_note text DEFAULT NULL::text, p_reset_cycle boolean DEFAULT false)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  loan public.loans%rowtype;
  existing public.loan_lifecycle_events%rowtype;
  prior public.loan_interest_cycle_resets%rowtype;
  event_id uuid;
begin
  perform private.require_writer();
  select * into strict loan from public.loans where id = p_loan_id for update;
  if not coalesce(p_reset_cycle, false) then
    return public.record_lifecycle_event_v2(p_loan_id, p_event_type, p_effective_date,
      p_idempotency_key, p_period_rate_percent, p_note);
  end if;
  if p_event_type is null or p_event_type not in ('RATE_CHANGE', 'INTEREST_RESUME')
    or p_effective_date is null or p_effective_date <= loan.disbursement_date
    or p_effective_date > (now() at time zone 'Asia/Ho_Chi_Minh')::date
    or (loan.maturity_date is not null and p_effective_date > loan.maturity_date)
    or p_period_rate_percent is null or p_period_rate_percent <= 0 or p_period_rate_percent > 100
    or btrim(coalesce(p_idempotency_key, '')) = '' then
    raise exception 'Invalid interest cycle reset input' using errcode = '22023';
  end if;
  select * into prior from public.loan_interest_cycle_resets where idempotency_key = p_idempotency_key;
  if found then
    select * into strict existing from public.loan_lifecycle_events where id = prior.lifecycle_event_id;
    if prior.loan_id <> p_loan_id or prior.effective_date <> p_effective_date
      or existing.event_type <> p_event_type
      or existing.daily_rate_percent is distinct from (p_period_rate_percent / loan.interest_cycle_days)::numeric(18,10) then
      raise exception 'Idempotency key input mismatch' using errcode = '23505';
    end if;
    return existing.id;
  end if;
  if exists(select 1 from private.effective_cycle_resets where loan_id = p_loan_id and effective_date >= p_effective_date)
    or exists(select 1 from private.effective_lifecycle_events where loan_id = p_loan_id and effective_date > p_effective_date)
    or exists(select 1 from private.effective_lifecycle_events where loan_id = p_loan_id and event_type = 'SETTLEMENT'
      and not exists (select from public.loan_settlement_reversals sr where sr.settlement_event_id=effective_lifecycle_events.id))
    or exists(select 1 from public.loan_principal_restructures r where r.loan_id = p_loan_id
      and r.effective_date >= p_effective_date and not exists (
        select 1 from public.loan_principal_restructure_reversals v where v.restructure_id = r.id)) then
    raise exception 'Conflicting later history or schedule boundary' using errcode = '23514';
  end if;
  if p_event_type = 'RATE_CHANGE' and private.calculate_loan_json(p_loan_id, p_effective_date)->>'status' = 'BAD_DEBT' then
    raise exception 'Use interest resume while interest is paused' using errcode = '23514';
  end if;
  select * into existing from private.effective_lifecycle_events
    where loan_id = p_loan_id and effective_date = p_effective_date and event_type = p_event_type;
  if found then
    if existing.daily_rate_percent is distinct from (p_period_rate_percent / loan.interest_cycle_days)::numeric(18,10) then
      raise exception 'Existing rate differs from requested rate' using errcode = '23514';
    end if;
    event_id := existing.id;
  else
    event_id := public.record_lifecycle_event_v2(p_loan_id, p_event_type, p_effective_date,
      p_idempotency_key, p_period_rate_percent, p_note);
  end if;
  insert into public.loan_interest_cycle_resets(loan_id, lifecycle_event_id, effective_date, idempotency_key, created_by)
    values(p_loan_id, event_id, p_effective_date, p_idempotency_key, auth.uid());
  perform private.rebuild_loan_interest_periods(p_loan_id, (now() at time zone 'Asia/Ho_Chi_Minh')::date);
  return event_id;
end;
$function$;
CREATE OR REPLACE FUNCTION public.record_lifecycle_event_v4(p_loan_id uuid, p_event_type public.lifecycle_event_type, p_effective_date date, p_idempotency_key text, p_period_rate_percent numeric DEFAULT NULL::numeric, p_note text DEFAULT NULL::text, p_reset_cycle boolean DEFAULT false)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  prior public.loan_lifecycle_events%rowtype;
  latest_state public.lifecycle_event_type;
  event_id uuid;
  today date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
begin
  perform private.require_writer();
  if p_event_type is null or p_effective_date is null
     or btrim(coalesce(p_idempotency_key, '')) = '' then
    raise exception 'Missing lifecycle input' using errcode = '22023';
  end if;

  perform 1 from public.loans where id = p_loan_id for update;
  if not found then
    raise exception 'Loan does not exist' using errcode = 'P0002';
  end if;

  if p_event_type <> 'INTEREST_RESUME' or p_period_rate_percent is not null or coalesce(p_reset_cycle,false) then
    return public.record_lifecycle_event_v3(p_loan_id, p_event_type, p_effective_date,
      p_idempotency_key, p_period_rate_percent, p_note, p_reset_cycle);
  end if;

  select * into prior from public.loan_lifecycle_events where idempotency_key = p_idempotency_key;
  if found then
    if prior.loan_id is distinct from p_loan_id or prior.event_type <> p_event_type
       or prior.effective_date <> p_effective_date or prior.daily_rate_percent is not null
       or prior.note is distinct from p_note then
      raise exception 'Idempotency key input mismatch' using errcode = '23505';
    end if;
    return prior.id;
  end if;
  if exists (select 1 from public.loan_interest_cycle_resets where idempotency_key = p_idempotency_key) then
    raise exception 'Idempotency key input mismatch' using errcode = '23505';
  end if;

  select event_type into latest_state
  from private.effective_lifecycle_events
  where loan_id = p_loan_id and event_type in ('BAD_DEBT_START','INTEREST_RESUME')
    and effective_date < p_effective_date
  order by effective_date desc, created_at desc, id desc
  limit 1;
  if latest_state is distinct from 'BAD_DEBT_START' then
    raise exception 'Interest can only resume after a bad-debt pause' using errcode = '23514';
  end if;

  insert into public.loan_lifecycle_events(
    loan_id, event_type, effective_date, daily_rate_percent, note, idempotency_key, created_by
  ) values (
    p_loan_id, p_event_type, p_effective_date, null, p_note, p_idempotency_key, auth.uid()
  ) returning id into event_id;
  perform private.rebuild_loan_interest_periods(p_loan_id, greatest(p_effective_date,today));
  return event_id;
end;
$function$;
CREATE OR REPLACE FUNCTION public.restructure_loan_principal(p_loan_id uuid, p_effective_date date, p_principal_payment_vnd bigint, p_expected_principal_before_vnd bigint, p_expected_interest_vnd bigint, p_idempotency_key text, p_note text DEFAULT NULL::text, p_recalculate_through date DEFAULT NULL::date)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  existing public.loan_principal_restructures%rowtype;
  preview jsonb;
  restructure_id uuid;
  principal_transaction_id uuid;
  interest_transaction_id uuid;
  principal_before bigint;
  principal_after bigint;
  interest_to_settle bigint;
  calculation_date date;
begin
  perform private.require_writer();
  if btrim(coalesce(p_idempotency_key, '')) = '' then raise exception 'idempotency_key is required' using errcode = '22023'; end if;
  perform 1 from public.loans where id = p_loan_id for update;
  if not found then raise exception 'Loan does not exist' using errcode = 'P0002'; end if;
  select * into existing from public.loan_principal_restructures where idempotency_key = p_idempotency_key;
  if found then
    if existing.loan_id is distinct from p_loan_id or existing.effective_date is distinct from p_effective_date
       or existing.principal_payment_vnd is distinct from p_principal_payment_vnd
       or existing.principal_before_vnd is distinct from p_expected_principal_before_vnd
       or existing.interest_settled_vnd is distinct from p_expected_interest_vnd or existing.note is distinct from p_note
    then raise exception 'Idempotency key is already used with different input' using errcode = '23505'; end if;
    return existing.id;
  end if;
  if exists (select 1 from public.transactions t where t.loan_id = p_loan_id and t.transaction_date > p_effective_date
      and t.type <> 'REVERSAL' and not exists (select 1 from public.transactions r where r.type = 'REVERSAL' and r.reversal_of_id = t.id))
     or exists (select 1 from private.effective_lifecycle_events e where e.loan_id = p_loan_id and e.effective_date >= p_effective_date
      and not exists (select 1 from public.loan_settlement_reversals sr where sr.settlement_event_id = e.id))
  then raise exception 'Later loan activity must be reversed before backdating this operation' using errcode = '23514'; end if;

  preview := public.preview_principal_restructure(p_loan_id, p_effective_date, p_principal_payment_vnd);
  principal_before := (preview ->> 'principalBeforeVnd')::bigint;
  principal_after := (preview ->> 'principalAfterVnd')::bigint;
  interest_to_settle := (preview ->> 'interestToSettleVnd')::bigint;
  if principal_before is distinct from p_expected_principal_before_vnd or interest_to_settle is distinct from p_expected_interest_vnd then
    raise exception 'Loan values changed after preview; reload before confirming' using errcode = '40001';
  end if;

  insert into public.transactions (loan_id, type, transaction_date, amount_vnd, note, idempotency_key, created_by)
    values (p_loan_id, 'PRINCIPAL_PAYMENT', p_effective_date, p_principal_payment_vnd, p_note, p_idempotency_key || ':principal', auth.uid()) returning id into principal_transaction_id;
  if interest_to_settle > 0 then
    insert into public.transactions (loan_id, type, transaction_date, amount_vnd, note, idempotency_key, created_by)
      values (p_loan_id, 'INTEREST_PAYMENT', p_effective_date, interest_to_settle, p_note, p_idempotency_key || ':interest', auth.uid()) returning id into interest_transaction_id;
  end if;
  insert into public.loan_principal_restructures (loan_id, effective_date, principal_before_vnd, principal_payment_vnd, principal_after_vnd, interest_settled_vnd, principal_transaction_id, interest_transaction_id, note, idempotency_key, created_by)
    values (p_loan_id, p_effective_date, principal_before, p_principal_payment_vnd, principal_after, interest_to_settle, principal_transaction_id, interest_transaction_id, p_note, p_idempotency_key, auth.uid()) returning id into restructure_id;
  calculation_date := greatest(p_effective_date, coalesce(p_recalculate_through, (now() at time zone 'Asia/Ho_Chi_Minh')::date));
  perform private.rebuild_loan_interest_periods(p_loan_id, calculation_date);
  return restructure_id;
end;
$function$;
CREATE OR REPLACE FUNCTION public.reverse_principal_restructure(p_restructure_id uuid, p_reversal_date date, p_reason text, p_idempotency_key text, p_recalculate_through date DEFAULT NULL::date)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  restructure public.loan_principal_restructures%rowtype;
  existing public.loan_principal_restructure_reversals%rowtype;
  component public.transactions%rowtype;
  ledger_id uuid;
  calculation_date date;
begin
  perform private.require_writer();
  if p_reversal_date is null or btrim(coalesce(p_reason, '')) = '' or btrim(coalesce(p_idempotency_key, '')) = '' then raise exception 'reversal_date, reason and idempotency_key are required' using errcode = '22023'; end if;
  select * into strict restructure from public.loan_principal_restructures where id = p_restructure_id;
  perform 1 from public.loans where id = restructure.loan_id for update;
  select * into existing from public.loan_principal_restructure_reversals where idempotency_key = p_idempotency_key;
  if found then
    if existing.restructure_id is distinct from p_restructure_id or existing.reversal_date is distinct from p_reversal_date or existing.reason is distinct from p_reason then raise exception 'Idempotency key is already used with different input' using errcode = '23505'; end if;
    return existing.id;
  end if;
  if exists (select 1 from public.loan_principal_restructure_reversals where restructure_id = p_restructure_id) then raise exception 'This principal restructure was already reversed' using errcode = '23514'; end if;
  perform private.check_history_reversal(restructure.loan_id, restructure.effective_date);
  if p_reversal_date < restructure.effective_date then raise exception 'Reversal cannot precede the restructure date' using errcode = '23514'; end if;
  if exists (select 1 from public.transactions t where t.loan_id = restructure.loan_id and t.transaction_date > restructure.effective_date
      and t.type <> 'REVERSAL'
      and t.id is distinct from restructure.principal_transaction_id
      and t.id is distinct from restructure.interest_transaction_id
      and not exists (select 1 from public.transactions r where r.type = 'REVERSAL' and r.reversal_of_id = t.id))
     or exists (select 1 from private.effective_lifecycle_events e where e.loan_id = restructure.loan_id and e.effective_date > restructure.effective_date
      and not exists (select 1 from public.loan_settlement_reversals sr where sr.settlement_event_id = e.id))
  then raise exception 'Later loan activity must be reversed before reversing this restructure' using errcode = '23514'; end if;

  insert into public.loan_principal_restructure_reversals (restructure_id, loan_id, reversal_date, reason, idempotency_key, created_by)
    values (restructure.id, restructure.loan_id, p_reversal_date, p_reason, p_idempotency_key, auth.uid()) returning id into ledger_id;
  for component in select t.* from public.transactions t where t.id in (restructure.principal_transaction_id, restructure.interest_transaction_id) order by t.type, t.id loop
    insert into public.transactions (loan_id, type, transaction_date, amount_vnd, note, reversal_of_id, idempotency_key, created_by)
      values (restructure.loan_id, 'REVERSAL', p_reversal_date, component.amount_vnd, p_reason, component.id, p_idempotency_key || ':' || lower(component.type::text), auth.uid());
  end loop;
  calculation_date := greatest(p_reversal_date, coalesce(p_recalculate_through, (now() at time zone 'Asia/Ho_Chi_Minh')::date));
  perform private.rebuild_loan_interest_periods(restructure.loan_id, calculation_date);
  perform private.retire_interest_notice(restructure.loan_id);
  return ledger_id;
end;
$function$;
CREATE OR REPLACE FUNCTION public.get_google_sync_snapshot()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with snapshot as (
    select jsonb_build_object(
    'counterparties', (select coalesce(jsonb_agg(to_jsonb(row) order by row.id), '[]'::jsonb) from (select id, name, notes, created_at, updated_at from public.counterparties where not is_test_data) row),
    'loans', (select coalesce(jsonb_agg(to_jsonb(row) order by row.id), '[]'::jsonb) from (select id, counterparty_id, name, direction, status, original_principal_vnd::text as original_principal_vnd, disbursement_date, term_days, maturity_date, interest_cycle_days, interest_reminder_offset_days, initial_daily_rate_percent::text as initial_daily_rate_percent, settled_on, notes, created_at, updated_at from private.portfolio_loans where not is_test_data) row),
    'transactions', (select coalesce(jsonb_agg(to_jsonb(row) order by row.id), '[]'::jsonb) from (select transaction.id, transaction.loan_id, transaction.type, transaction.transaction_date, transaction.amount_vnd::text as amount_vnd, transaction.note, transaction.reversal_of_id, transaction.idempotency_key, transaction.created_at from private.portfolio_transactions as transaction left join private.portfolio_loans as loan on loan.id = transaction.loan_id where loan.id is null or not loan.is_test_data) row),

    'interestCycleResets', (select coalesce(jsonb_agg(to_jsonb(row) order by row.id), '[]'::jsonb)
      from (select r.id, r.loan_id, r.lifecycle_event_id, r.effective_date, r.idempotency_key, r.created_at
        from private.effective_cycle_resets r join private.portfolio_loans l on l.id = r.loan_id
        where not l.is_test_data) row),
    'lifecycleEvents', (select coalesce(jsonb_agg(to_jsonb(row) order by row.id), '[]'::jsonb) from (select event.id, event.loan_id, event.event_type, event.effective_date, event.daily_rate_percent::text as daily_rate_percent, event.note, event.created_at from private.effective_lifecycle_events as event join private.portfolio_loans as loan on loan.id = event.loan_id where not loan.is_test_data) row),
    'loanTermCorrections', (select coalesce(jsonb_agg(to_jsonb(row) order by row.id), '[]'::jsonb) from (select correction.id, correction.loan_id, correction.direction, correction.original_principal_vnd::text as original_principal_vnd, correction.disbursement_date, correction.term_days, correction.interest_cycle_days, correction.initial_period_rate_percent::text as initial_period_rate_percent, correction.reason, correction.idempotency_key, correction.created_at from public.loan_term_corrections as correction join private.portfolio_loans as loan on loan.id = correction.loan_id where not loan.is_test_data) row),
    'settlementReversals', (select coalesce(jsonb_agg(to_jsonb(row) order by row.id), '[]'::jsonb) from (select reversal.id, reversal.loan_id, reversal.settlement_event_id, reversal.reversal_date, reversal.reason, reversal.idempotency_key, reversal.created_at from public.loan_settlement_reversals as reversal join private.portfolio_loans as loan on loan.id = reversal.loan_id where not loan.is_test_data) row),
    'principalRestructures', (select coalesce(jsonb_agg(to_jsonb(row) order by row.id), '[]'::jsonb) from (select restructure.id, restructure.loan_id, restructure.effective_date, restructure.principal_before_vnd::text as principal_before_vnd, restructure.principal_payment_vnd::text as principal_payment_vnd, restructure.principal_after_vnd::text as principal_after_vnd, restructure.interest_settled_vnd::text as interest_settled_vnd, restructure.principal_transaction_id, restructure.interest_transaction_id, restructure.note, restructure.idempotency_key, restructure.created_at from public.loan_principal_restructures as restructure join private.portfolio_loans as loan on loan.id = restructure.loan_id where not loan.is_test_data) row),
    'principalRestructureReversals', (select coalesce(jsonb_agg(to_jsonb(row) order by row.id), '[]'::jsonb) from (select reversal.id, reversal.restructure_id, reversal.loan_id, reversal.reversal_date, reversal.reason, reversal.idempotency_key, reversal.created_at from public.loan_principal_restructure_reversals as reversal join private.portfolio_loans as loan on loan.id = reversal.loan_id where not loan.is_test_data) row),
    'legacyLoanOnboardings', (select coalesce(jsonb_agg(to_jsonb(row) order by row.id), '[]'::jsonb) from (select onboarding.id, onboarding.loan_id, onboarding.as_of_date, onboarding.principal_outstanding_vnd::text as principal_outstanding_vnd, onboarding.interest_collected_vnd::text as interest_collected_vnd, onboarding.bad_debt_since, onboarding.note, onboarding.idempotency_key, onboarding.created_at from public.legacy_loan_onboardings as onboarding join private.portfolio_loans as loan on loan.id = onboarding.loan_id where not loan.is_test_data) row),
    'interestPeriods', (select coalesce(jsonb_agg(to_jsonb(row) order by row.id), '[]'::jsonb) from (select period.id, period.loan_id, period.kind, period.start_date, period.end_date, period.day_count, period.opening_principal_vnd::text as opening_principal_vnd, period.closing_principal_vnd::text as closing_principal_vnd, period.accrued_interest_vnd::text as accrued_interest_vnd, period.interest_payments_vnd::text as interest_payments_vnd, period.closing_interest_balance_vnd::text as closing_interest_balance_vnd, period.calculated_at from public.interest_periods as period join private.portfolio_loans as loan on loan.id = period.loan_id where not loan.is_test_data) row),
    'expenses', (select coalesce(jsonb_agg(to_jsonb(row) order by row.transaction_id), '[]'::jsonb) from (select expense.transaction_id, expense.category from public.expenses as expense join private.portfolio_transactions as transaction on transaction.id = expense.transaction_id left join private.portfolio_loans as loan on loan.id = transaction.loan_id where loan.id is null or not loan.is_test_data) row),
    'notifications', (select coalesce(jsonb_agg(to_jsonb(row) order by row.id), '[]'::jsonb) from (select notification.id, notification.user_id, notification.loan_id, notification.type, notification.notification_date, notification.title, notification.body, notification.read_at, notification.created_at from public.notifications as notification left join private.portfolio_loans as loan on loan.id = notification.loan_id where loan.id is null or not loan.is_test_data) row),
    'auditLogs', (select coalesce(jsonb_agg(to_jsonb(row) order by row.id), '[]'::jsonb) from (select id, actor_user_id, table_name, record_id, action, changed_at, request_id from public.get_audit_logs_sanitized()) row)
    ) as tables
  )
  select jsonb_build_object('schemaVersion', 3, 'sourceVersion', md5(tables::text),
    'generatedAt', statement_timestamp(), 'unchanged', false, 'tables', tables)
  from snapshot;
$function$;

-- The public SQL wrappers below are the only new Data API entry points.
create function private.reverse_lifecycle_event(p_event_id uuid, p_reason text, p_idempotency_key text)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  ev public.loan_lifecycle_events;
  prior public.loan_lifecycle_event_reversals;
  reversal uuid;
  today date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
begin
  perform private.require_writer();
  if actor is null then raise exception 'WRITER_REQUIRED' using errcode='42501'; end if;
  if p_event_id is null or length(btrim(coalesce(p_reason,''))) not between 1 and 500
      or p_reason !~ '[^[:space:]]' or length(btrim(coalesce(p_idempotency_key,''))) not between 1 and 200 then
    raise exception 'INVALID_REVERSAL' using errcode='22023';
  end if;
  select * into strict ev from public.loan_lifecycle_events where id=p_event_id;
  perform from public.loans where id=ev.loan_id for update;
  perform private.lock_idempotency_key('history_reversal',p_idempotency_key);
  select * into prior from public.loan_lifecycle_event_reversals where idempotency_key=p_idempotency_key;
  if found then
    if (prior.event_id,prior.reason,prior.created_by) is distinct from (ev.id,btrim(p_reason),actor) then
      raise exception 'REVERSAL_KEY_CONFLICT' using errcode='23505';
    end if;
    return prior.id;
  end if;
  if ev.event_type='SETTLEMENT' then raise exception 'UNDO_SETTLEMENT_FIRST' using errcode='23514'; end if;
  if exists(select from public.loan_lifecycle_event_reversals where event_id=ev.id) then
    raise exception 'EVENT_NOT_ACTIVE' using errcode='23514';
  end if;
  perform private.check_history_reversal(ev.loan_id,ev.effective_date);
  if exists(select from public.legacy_loan_onboardings o where o.loan_id=ev.loan_id
            and o.idempotency_key||':bad-debt'=ev.idempotency_key) then
    raise exception 'ONBOARDING_COMPONENT' using errcode='23514';
  end if;
  if ev.event_type in ('BAD_DEBT_START','INTEREST_RESUME') and exists(
    select from private.effective_lifecycle_events e where e.loan_id=ev.loan_id
      and e.effective_date>ev.effective_date and e.event_type in ('BAD_DEBT_START','INTEREST_RESUME')) then
    raise exception 'UNDO_LATER_STATE_FIRST' using errcode='23514';
  end if;
  if exists(select from public.loan_principal_restructures s where s.loan_id=ev.loan_id
    and s.effective_date>ev.effective_date
    and not exists(select from public.loan_principal_restructure_reversals r where r.restructure_id=s.id)) then
    raise exception 'UNDO_RESTRUCTURE_FIRST' using errcode='23514';
  end if;
  insert into public.loan_lifecycle_event_reversals(loan_id,event_id,reason,idempotency_key,created_by)
    values(ev.loan_id,ev.id,btrim(p_reason),p_idempotency_key,actor) returning id into reversal;
  perform private.rebuild_loan_interest_periods(ev.loan_id,today);
  perform private.retire_interest_notice(ev.loan_id);
  return reversal;
end;
$$;

create function public.reverse_lifecycle_event(p_event_id uuid, p_reason text, p_idempotency_key text)
returns uuid language sql security invoker set search_path=''
return private.reverse_lifecycle_event(p_event_id,p_reason,p_idempotency_key);

-- Simulate the actual reversal in a rolled-back subtransaction. Only a matching
-- confirmation commits. No duplicate formulas or durable preview rows.
create function private.undo_loan_history(p_loan_id uuid,p_kind text,p_target uuid,p_reason text,
  p_key uuid,p_expected text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  today date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
  loan public.loans;
  prior record;
  before_calc jsonb;
  after_calc jsonb;
  result jsonb;
  token text;
  event_revision bigint;
  transaction_revision bigint;
  has_reset boolean := false;
begin
  perform private.require_writer();
  if actor is null then raise exception 'WRITER_REQUIRED' using errcode='42501'; end if;
  if p_kind is null or p_kind not in ('event','restructure') or p_key is null or p_target is null
    or length(btrim(coalesce(p_reason,''))) not between 1 and 500 or p_reason !~ '[^[:space:]]'
    or (p_expected is not null and p_expected !~ '^[a-f0-9]{64}$') then
    raise exception 'INVALID_REVERSAL' using errcode='22023';
  end if;
  select * into strict loan from public.loans where id=p_loan_id for update;
  perform private.lock_idempotency_key('history_reversal',p_key::text);
  if p_kind='event' then
    perform from public.loan_lifecycle_events where id=p_target and loan_id=p_loan_id;
    if not found then raise exception 'INVALID_TARGET' using errcode='P0002'; end if;
    has_reset := exists(select from public.loan_interest_cycle_resets where lifecycle_event_id=p_target);
    select event_id as target, reason, created_by into prior from public.loan_lifecycle_event_reversals
      where idempotency_key=p_key::text;
  else
    perform from public.loan_principal_restructures where id=p_target and loan_id=p_loan_id;
    if not found then raise exception 'INVALID_TARGET' using errcode='P0002'; end if;
    select restructure_id as target, reason, created_by into prior from public.loan_principal_restructure_reversals
      where idempotency_key=p_key::text;
  end if;
  if found then
    if p_expected is null or (prior.target,prior.reason,prior.created_by)
      is distinct from (p_target,btrim(p_reason),actor) then
      raise exception 'REVERSAL_KEY_CONFLICT' using errcode='23505';
    end if;
    return jsonb_build_object('confirmed',true);
  end if;

  before_calc := private.calculate_loan_json(p_loan_id,today);
  select count(*)+count(released_by) into event_revision from private.loan_history_slots where loan_id=p_loan_id;
  select count(*) into transaction_revision from public.transactions where loan_id=p_loan_id;
  begin
    if p_kind='event' then
      perform private.reverse_lifecycle_event(p_target,p_reason,p_key::text);
    else
      perform public.reverse_principal_restructure(p_target,today,btrim(p_reason),p_key::text,today);
    end if;
    after_calc := private.calculate_loan_json(p_loan_id,today);
    token := encode(sha256(convert_to(jsonb_build_array(actor,p_loan_id,p_kind,p_target,btrim(p_reason),p_key,today,
      loan.updated_at,event_revision,transaction_revision,before_calc,after_calc)::text,'UTF8')),'hex');
    if p_expected is null then
      result := jsonb_build_object('token',token,'asOf',today,'reset',has_reset,
        'principalBefore',before_calc->>'principalOutstandingVnd','principalAfter',after_calc->>'principalOutstandingVnd',
        'interestBefore',before_calc->>'interestBalanceVnd','interestAfter',after_calc->>'interestBalanceVnd',
        'statusAfter',after_calc->>'status');
      raise exception 'PREVIEW_ONLY' using errcode='P0139';
    end if;
    if token<>p_expected then raise exception 'STALE_PREVIEW' using errcode='40001'; end if;
    return jsonb_build_object('confirmed',true);
  exception when sqlstate 'P0139' then
    if result is null or p_expected is not null then raise; end if;
    return result;
  end;
end;
$$;

create function public.undo_loan_history(p_loan_id uuid,p_kind text,p_target uuid,p_reason text,
  p_key uuid,p_expected text default null)
returns jsonb language sql security invoker set search_path=''
return private.undo_loan_history(p_loan_id,p_kind,p_target,p_reason,p_key,p_expected);

revoke all on function private.reverse_lifecycle_event(uuid,text,text),public.reverse_lifecycle_event(uuid,text,text),
  private.undo_loan_history(uuid,text,uuid,text,uuid,text),public.undo_loan_history(uuid,text,uuid,text,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function private.reverse_lifecycle_event(uuid,text,text),public.reverse_lifecycle_event(uuid,text,text),
  private.undo_loan_history(uuid,text,uuid,text,uuid,text),public.undo_loan_history(uuid,text,uuid,text,uuid,text)
  to authenticated;

commit;
