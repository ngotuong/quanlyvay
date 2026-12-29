-- C138: an empty rate on resume means inherit by effective date.
-- Preserve explicit rates (including 0) and every pre-existing snapshot.
begin;
set local lock_timeout = '5s';

do $guard$
begin
  if md5(pg_get_functiondef('private.calculate_with_pauses(uuid,date,datemultirange)'::regprocedure))
       is distinct from '24d2772c88b6c83cbfa0057b0bfd1c90'
    or md5(pg_get_functiondef('public.preview_principal_restructure(uuid,date,bigint)'::regprocedure))
       is distinct from '722e5f6d8dacf87113eed71282bf6bf0'
    or md5(pg_get_functiondef('public.record_lifecycle_event'::regproc))
       is distinct from '0fa74798ec073da6f38309814c4201e3'
    or md5(pg_get_functiondef('public.record_lifecycle_event_v3'::regproc))
       is distinct from 'bc25f16585931207ccaf6955b7656e92' then
    raise exception 'C138: unexpected definition, check the C137 baseline';
  end if;
end;
$guard$;

alter table public.loan_lifecycle_events
  drop constraint lifecycle_rate_payload,
  add constraint lifecycle_rate_payload check (
    (event_type = 'RATE_CHANGE' and daily_rate_percent is not null and daily_rate_percent >= 0)
    or (event_type = 'INTEREST_RESUME' and (daily_rate_percent is null or daily_rate_percent >= 0))
    or (event_type in ('BAD_DEBT_START','SETTLEMENT') and daily_rate_percent is null)
  );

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
    from public.loan_interest_cycle_resets reset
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
          from public.loan_lifecycle_events as event
          where event.loan_id = p_loan_id
            and event.event_type in ('RATE_CHANGE', 'INTEREST_RESUME')
            and event.daily_rate_percent is not null
            and event.effective_date <= generated.day::date
          order by event.effective_date desc, event.created_at desc, event.id desc
          limit 1
        ), loan_row.initial_daily_rate_percent) as daily_rate_percent,
        coalesce((
          select state_event.event_type <> 'BAD_DEBT_START'
          from public.loan_lifecycle_events as state_event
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
          from public.loan_lifecycle_events as event
          where event.loan_id = p_loan_id
            and event.event_type in ('RATE_CHANGE', 'INTEREST_RESUME')
            and event.daily_rate_percent is not null
            and event.effective_date <= generated.day::date
          order by event.effective_date desc, event.created_at desc, event.id desc
          limit 1
        ), loan_row.initial_daily_rate_percent) as daily_rate_percent,
        coalesce((
          select state_event.event_type <> 'BAD_DEBT_START'
          from public.loan_lifecycle_events as state_event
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
  from public.loan_lifecycle_events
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

-- The restructure quote must use the same inherited rate.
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

  select coalesce((select event.daily_rate_percent from public.loan_lifecycle_events event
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

-- Mixed-version clients: legacy writes still snapshot a rate. Skip new null rows.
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
      from public.loan_lifecycle_events as event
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
  from public.loan_lifecycle_events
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

-- A reset cannot reuse an implicit resume as if it explicitly set the requested rate.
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
  if exists(select 1 from public.loan_interest_cycle_resets where loan_id = p_loan_id and effective_date >= p_effective_date)
    or exists(select 1 from public.loan_lifecycle_events where loan_id = p_loan_id and effective_date > p_effective_date)
    or exists(select 1 from public.loan_lifecycle_events where loan_id = p_loan_id and event_type = 'SETTLEMENT')
    or exists(select 1 from public.loan_principal_restructures r where r.loan_id = p_loan_id
      and r.effective_date >= p_effective_date and not exists (
        select 1 from public.loan_principal_restructure_reversals v where v.restructure_id = r.id)) then
    raise exception 'Conflicting later history or schedule boundary' using errcode = '23514';
  end if;
  if p_event_type = 'RATE_CHANGE' and private.calculate_loan_json(p_loan_id, p_effective_date)->>'status' = 'BAD_DEBT' then
    raise exception 'Use interest resume while interest is paused' using errcode = '23514';
  end if;
  select * into existing from public.loan_lifecycle_events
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

-- Only the implicit, non-reset resume has new write semantics. All callers
-- still share the loan lock, immutable event table, audit and rebuild path.
create function public.record_lifecycle_event_v4(
  p_loan_id uuid,
  p_event_type public.lifecycle_event_type,
  p_effective_date date,
  p_idempotency_key text,
  p_period_rate_percent numeric default null,
  p_note text default null,
  p_reset_cycle boolean default false
) returns uuid
language plpgsql security definer set search_path = '' as $$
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
  from public.loan_lifecycle_events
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
$$;

revoke all on function public.record_lifecycle_event_v4(uuid,public.lifecycle_event_type,date,text,numeric,text,boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.record_lifecycle_event_v4(uuid,public.lifecycle_event_type,date,text,numeric,text,boolean)
  to authenticated;

commit;
