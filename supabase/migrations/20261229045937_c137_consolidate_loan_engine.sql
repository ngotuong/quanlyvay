-- C137: freeze both parts of the effective C146/C151A engine in one place.
-- No changes to the function bodies, signatures, owners, grants or public RPC.
begin;

-- Refuse to overwrite a different engine, including changes made out of band.
do $guard$
begin
  if md5(pg_get_functiondef('private.calculate_with_pauses(uuid,date,datemultirange)'::regprocedure))
       is distinct from '24d2772c88b6c83cbfa0057b0bfd1c90'
     or md5(pg_get_functiondef('private.calculate_loan_json(uuid,date)'::regprocedure))
       is distinct from 'c4be4cec46e8a609ab9ddfaea854e895' then
    raise exception 'C137: unexpected loan engine definition';
  end if;
end;
$guard$;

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

CREATE OR REPLACE FUNCTION private.calculate_loan_json(p_loan_id uuid, p_as_of_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  state public.principal_wait_events;
  result jsonb;
  waiting boolean;
begin
  perform private.require_active_user();
  state := private.wait_state(p_loan_id);
  result := private.calculate_with_pauses(p_loan_id,p_as_of_date,coalesce(state.paused_days,'{}'::datemultirange));
  if state.id is null then return result; end if;
  waiting := result->>'status' <> 'SETTLED' and state.paused_days @> (p_as_of_date + 1);
  return result || jsonb_build_object('principalWait', jsonb_build_object(
    'id',state.id,'operation',state.operation,'waiting',waiting,
    'lastInterestDay',(select lower(r)-1 from unnest(state.paused_days) r where r @> (p_as_of_date+1)),
    'mode',state.reminder_mode,'monthDay',state.month_day,'onceOn',state.once_on,
    'nextReminder',case when waiting and (result->>'principalOutstandingVnd')::bigint > 0
      and (state.once_on is null or state.once_on >= p_as_of_date)
      then private.wait_reminder_on(state.reminder_mode,state.month_day,state.once_on,
        greatest(p_as_of_date,state.configured_on,state.effective_date)) end));
end;
$function$;

commit;
