-- C141. Expand only. The existing write engine, v5/C158, scheduler and list RPCs
-- remain available throughout rollout. All amounts/rounding stay in Postgres.
begin;
set local lock_timeout = '5s';

create function private.segment_c141(a date,b date,principal bigint,rate numeric)
returns jsonb language sql stable set search_path=''
return jsonb_build_object('startDate',a::text,'endDate',b::text,'dayCount',b-a+1,
  'principalVnd',principal::text,'dailyRatePercent',private.decimal_text(rate));

-- A sweep over dates where principal, rate, accrual or cycle changes.
-- A payment affects the closing principal on its transaction date, but
-- interest uses the effective date. Carry both balances independently.
-- p_from is only used for accrual after a complete persisted prefix.
create function private.periods_c141(
  l public.loans, stop_day date, settled boolean, pauses datemultirange, p_from date
) returns table(start_day date, end_day date, accrued bigint, parts jsonb, detail jsonb)
language plpgsql stable set search_path='' as $$
declare
  change record;
  principal bigint := l.original_principal_vnd;
  closing bigint := principal;
  opening bigint;
  rate numeric := l.initial_daily_rate_percent;
  enabled boolean := true;
  accrued_raw numeric := 0;
  paid bigint := 0;
  balance bigint := 0;
  cursor_day date := p_from;
  last_day date;
  due date;
  segment_day date;
  segment_rate numeric;
  segment_principal bigint;
  is_overdue boolean;
  full_detail boolean := p_from = l.disbursement_date;
begin
  start_day := p_from;
  parts := '[]';
  due := least(stop_day, l.maturity_date, start_day + l.interest_cycle_days - 1);
  if start_day > l.maturity_date then due := stop_day; end if;
  for change in
    with tx as materialized (
      select t.transaction_date, t.type, t.amount_vnd,
        case t.type
          when 'PRINCIPAL_PAYMENT' then private.principal_payment_effective_date(t.id,t.transaction_date)
          else private.interest_payment_allocation_date(t.id,t.transaction_date)
        end effective
      from private.portfolio_transactions t
      where t.loan_id=l.id and t.type in ('PRINCIPAL_PAYMENT','INTEREST_PAYMENT')
        and (t.type='PRINCIPAL_PAYMENT' or t.transaction_date<=stop_day)
        and not exists (select from private.portfolio_transactions r
          where r.type='REVERSAL' and r.reversal_of_id=t.id)
    ), events as materialized (
      select e.* from private.effective_lifecycle_events e where e.loan_id=l.id
    ), changes(d,principal_delta,cash_delta,interest,new_rate,on_off,reset_cycle) as (
      select effective,amount_vnd,0::bigint,0::bigint,null::numeric,null::boolean,false
        from tx where type='PRINCIPAL_PAYMENT'
      union all select transaction_date,0,amount_vnd,0,null,null,false from tx where type='PRINCIPAL_PAYMENT'
      union all select effective,0,0,amount_vnd,null,null,false from tx where type='INTEREST_PAYMENT'
      union all
      (select distinct on (effective_date) effective_date,0,0,0,daily_rate_percent,null,false
        from events where event_type in ('RATE_CHANGE','INTEREST_RESUME') and daily_rate_percent is not null
        order by effective_date,created_at desc,id desc)
      union all select effective_date + (event_type='BAD_DEBT_START')::int,0,0,0,null,
        event_type='INTEREST_RESUME',false from events where event_type in ('BAD_DEBT_START','INTEREST_RESUME')
      union all select r.effective_date,0,0,0,null,null,true from public.loan_principal_restructures r
        where r.loan_id=l.id and not exists (select from public.loan_principal_restructure_reversals v where v.restructure_id=r.id)
      union all select r.effective_date,0,0,0,null,null,true from private.effective_cycle_resets r where r.loan_id=l.id
      union all select lower(r),0,0,0,null,null,false from unnest(pauses) r
      union all select upper(r),0,0,0,null,null,false from unnest(pauses) r
      union all select p_from,0,0,0,null,null,false
    )
    select d, sum(principal_delta) principal_delta,sum(cash_delta) cash_delta,sum(interest) interest,
      max(new_rate) new_rate,bool_or(on_off) on_off,
      lead(d,1,stop_day+1) over w next_day,lead(bool_or(reset_cycle),1,false) over w next_reset
    from changes where d<=stop_day group by d window w as (order by d) order by d
  loop
    principal := principal-change.principal_delta;
    closing := closing-change.cash_delta;
    rate := coalesce(change.new_rate,rate);
    enabled := coalesce(change.on_off,enabled);
    continue when change.d < p_from;
    paid := paid + change.interest;
    while cursor_day < change.next_day loop
      if cursor_day=start_day then opening := principal; end if;
      is_overdue := coalesce(start_day > l.maturity_date,false);
      last_day := least(due,change.next_day-1);
      if segment_day is not null and (not enabled or pauses @> cursor_day
        or segment_principal<>principal or segment_rate<>rate) then
        parts := parts || private.segment_c141(segment_day,cursor_day-1,segment_principal,segment_rate);
        segment_day := null;
      end if;
      if enabled and not (pauses @> cursor_day) and principal>0 then
        segment_day := coalesce(segment_day,cursor_day);
        segment_principal := principal;
        segment_rate := rate;
        accrued_raw := accrued_raw + principal::numeric * rate / 100 * (last_day-cursor_day+1);
      end if;
      cursor_day := last_day+1;
      if last_day=due or (not is_overdue and cursor_day=change.next_day and change.next_reset) then
        if segment_day is not null then
          parts := parts || private.segment_c141(segment_day,last_day,segment_principal,segment_rate);
          segment_day := null;
        end if;
        end_day := last_day;
        accrued := round(accrued_raw)::bigint;
        if full_detail then
          detail := jsonb_build_object(
            'kind',case when settled and end_day=stop_day then 'SETTLEMENT' when is_overdue then 'OVERDUE' else 'SCHEDULED' end,
            'startDate',start_day::text,'endDate',end_day::text,'dayCount',end_day-start_day+1,
            'segments',parts,'openingInterestBalanceVnd',balance::text,'accruedInterestVnd',accrued::text,
            'interestPaymentsVnd',paid::text,'closingInterestBalanceVnd',(balance+accrued-paid)::text,
            'openingPrincipalVnd',opening::text,'closingPrincipalVnd',closing::text);
        end if;
        return next;
        balance := balance+accrued-paid;
        start_day := cursor_day;
        due := case when start_day>l.maturity_date then stop_day
          else least(stop_day,l.maturity_date,start_day+l.interest_cycle_days-1) end;
        parts := '[]';
        accrued_raw := 0;
        paid := 0;
      end if;
    end loop;
  end loop;
  if closing<0 then raise exception 'Principal outstanding cannot be negative' using errcode='23514'; end if;
end;
$$;
create function private.calculate_c141(p_loan_id uuid, p_as_of_date date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  l public.loans;
  state public.principal_wait_events;
  result jsonb;
  waiting boolean;
  status public.loan_status;
  effective_end date;
  rows_json jsonb;
begin
  perform private.require_active_user();
  if p_as_of_date is null then raise exception 'as_of_date is required' using errcode='22004'; end if;
  select * into strict l from private.portfolio_loans where id=p_loan_id;
  if p_as_of_date < l.disbursement_date then
    raise exception 'as_of_date cannot precede loan disbursement' using errcode='22007';
  end if;
  state := private.wait_state(p_loan_id);
  select s.calculated_status,s.calculation_end into strict status,effective_end
    from private.dashboard_loan_state_at(p_loan_id,p_as_of_date) s;
  select jsonb_agg(detail order by start_day) into rows_json from private.periods_c141(
    l,effective_end,status='SETTLED',coalesce(state.paused_days,'{}'),l.disbursement_date);
  result := jsonb_build_object('loanId',l.id::text,'asOfDate',p_as_of_date::text,'maturityDate',l.maturity_date::text,
    'status',status::text,'principalOutstandingVnd',rows_json->-1->>'closingPrincipalVnd',
    'interestBalanceVnd',rows_json->-1->>'closingInterestBalanceVnd','periods',rows_json);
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
$$;
-- Only trust contiguous, complete stored periods rebuilt transactionally with
-- mutations. A partial last period (including overdue) cannot be rounded twice.
create function private.accrual_rows_c141(l public.loans, stop_day date)
returns table(a date,b date,amount bigint,segments jsonb)
language plpgsql stable set search_path='' as $$
declare
  row_data record;
  next_day date := l.disbursement_date;
begin
  for row_data in
    select p.start_date,p.end_date,p.accrued_interest_vnd,p.segments,p.kind,
      lead(p.start_date) over (order by p.start_date) following_start
    from public.interest_periods p where p.loan_id=l.id order by p.start_date
  loop
    exit when row_data.start_date<>next_day;
    exit when row_data.end_date<stop_day and row_data.following_start is distinct from row_data.end_date+1
      and (row_data.kind<>'SCHEDULED' or row_data.end_date<>least(l.maturity_date,next_day+l.interest_cycle_days-1));
    a := next_day;
    b := row_data.end_date;
    amount := row_data.accrued_interest_vnd;
    segments := row_data.segments;
    return next;
    next_day := b+1;
    if next_day>stop_day then return; end if;
  end loop;
  return query select t.start_day,t.end_day,t.accrued,t.parts from private.periods_c141(
    l,stop_day,false,coalesce((private.wait_state(l.id)).paused_days,'{}'),next_day) t;
end;
$$;

-- Each requested cutoff maps to [accrued, unpaid]. A later restructuring
-- payment allocated backwards still requires the cash date to be in range.
create function private.cutoffs_c141(loan uuid, calc_day date, cutoffs date[])
returns jsonb language plpgsql stable set search_path='' as $$
declare
  l public.loans;
  stop_day date;
  days date[];
  idx int := 1;
  running bigint := 0;
  partial bigint;
  r record;
  totals jsonb := '{}';
  paid bigint := 0;
  payment_days date[];
  payments bigint[];
  pos integer := 1;
  cutoff date;
begin
  select * into strict l from private.portfolio_loans where id=loan;
  if calc_day<l.disbursement_date then raise exception 'as_of_date cannot precede loan disbursement' using errcode='22007'; end if;
  select least(calc_day,min(e.effective_date)) into stop_day
    from private.effective_lifecycle_events e where e.loan_id=loan and e.event_type='SETTLEMENT'
      and not exists (select from public.loan_settlement_reversals v where v.settlement_event_id=e.id);
  select array_agg(distinct d order by d) into days from unnest(cutoffs) d where d is not null;
  select array_agg(d order by d,id),array_agg(amount_vnd order by d,id) into payment_days,payments
  from (
    select t.id,t.amount_vnd,greatest(t.transaction_date,coalesce(s.effective_date-1,t.transaction_date)) d
    from private.portfolio_transactions t
    left join (select x.* from public.loan_principal_restructures x where not exists
      (select from public.loan_principal_restructure_reversals v where v.restructure_id=x.id)) s
      on s.interest_transaction_id=t.id
    where t.loan_id=loan and t.type='INTEREST_PAYMENT' and t.transaction_date<=stop_day
      and coalesce(s.effective_date-1,t.transaction_date)>=l.disbursement_date
      and not exists (select from private.portfolio_transactions v where v.type='REVERSAL' and v.reversal_of_id=t.id)
  ) applied;
  for r in select * from private.accrual_rows_c141(l,stop_day) loop
    while least(days[idx],stop_day)<=r.b and days[idx] is not null loop
      cutoff := least(days[idx],stop_day);
      if cutoff>=r.b then partial := r.amount;
      elsif cutoff<r.a then partial := 0;
      else
        select coalesce(round(sum((s->>'principalVnd')::numeric*(s->>'dailyRatePercent')::numeric/100
          * (least((s->>'endDate')::date,cutoff)-(s->>'startDate')::date+1))),0)::bigint
        into partial from jsonb_array_elements(r.segments) s where (s->>'startDate')::date<=cutoff;
      end if;
      while payment_days[pos]<=cutoff loop
        paid := paid + payments[pos];
        pos := pos+1;
      end loop;
      totals := totals || jsonb_build_object(days[idx]::text,jsonb_build_array(running+partial,running+partial-paid));
      idx := idx+1;
    end loop;
    running := running+r.amount;
  end loop;
  if days[idx] is not null then raise exception 'Missing accrual cutoff'; end if;
  return totals;
end;
$$;

-- v5 projection, exposure, reminder and cash-flow rules; one snapshot per loan.
create function private.bundle_c141(p_period_start date, p_period_end date, p_previous_start date, p_previous_end date, p_balance_start date, p_balance_end date, p_reminder_start date, p_reminder_end date, p_reminder_as_of date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  loan_row record;
  calculation jsonb;
  calculation_date date;
  current_status public.loan_status;
  current_principal bigint;
  current_calculation_end date;
  current_accrued bigint;
  current_before bigint;
  current_in_period bigint;
  current_interest_balance bigint;
  previous_accrued bigint;
  previous_before bigint;
  previous_in_period bigint;
  projection_reminder_date date;
  projection_period_end date;
  reminder_candidates jsonb;
  reminder_candidate jsonb;
  reminder_cursor date;
  reminder_date date;
  upcoming_period_end date;
  reminder_status public.loan_status;
  reminder_principal bigint;
  due_interest_balance bigint;
  payments_after_due bigint;
  active_lending_outstanding bigint := 0;
  bad_debt_lending_outstanding bigint := 0;
  total_lending_exposure bigint := 0;
  active_borrowing_outstanding numeric := 0;
  bad_debt_borrowing_outstanding bigint := 0;
  total_borrowing_exposure numeric := 0;
  lending_accrued bigint := 0;
  borrowing_accrued numeric := 0;
  previous_lending_accrued bigint := 0;
  previous_borrowing_accrued numeric := 0;
  projected_lending_interest bigint := 0;
  projected_borrowing_interest bigint := 0;
  interest_collected bigint := 0;
  interest_paid numeric := 0;
  expenses_paid bigint := 0;
  previous_interest_collected bigint := 0;
  previous_interest_paid numeric := 0;
  previous_expenses_paid bigint := 0;
  upcoming jsonb := '[]'::jsonb;
  overdue jsonb := '[]'::jsonb;
  cash_flow jsonb;
  counterparty_exposure_map jsonb := '{}'::jsonb;
  counterparty_exposure_entry jsonb;
  counterparty_exposure jsonb := '[]'::jsonb;
  dashboard jsonb;
  previous_dashboard jsonb;
  previous_balance_dashboard jsonb;
begin
  perform private.require_active_user();

  if p_period_start is null or p_period_end is null
     or p_previous_start is null or p_previous_end is null
     or p_balance_start is null or p_balance_end is null
     or p_reminder_start is null or p_reminder_end is null
     or p_reminder_as_of is null then
    raise exception 'dashboard dates are required' using errcode = '22023';
  end if;
  if p_period_start > p_period_end
     or p_previous_start > p_previous_end
     or p_balance_start > p_balance_end
     or p_reminder_start > p_reminder_end then
    raise exception 'dashboard period start cannot be after period end' using errcode = '22007';
  end if;
  if p_reminder_start <> date_trunc('month', p_reminder_start)::date
     or p_reminder_end <> (date_trunc('month', p_reminder_start) + interval '1 month - 1 day')::date
     or p_reminder_as_of not between p_reminder_start and p_reminder_end then
    raise exception 'dashboard reminder window must be the calendar month containing reminder as-of date'
      using errcode = '22023';
  end if;
  if p_period_end - p_period_start > 1826
     or p_previous_end - p_previous_start > 1826 then
    raise exception 'dashboard period cannot exceed five years' using errcode = '22023';
  end if;

  for loan_row in
    select loan.*, counterparty.name as counterparty_name
    from private.portfolio_loans as loan
    join public.counterparties as counterparty on counterparty.id = loan.counterparty_id
    where not loan.is_test_data
      and loan.disbursement_date <= greatest(p_period_end, p_previous_end, p_reminder_end)
    order by loan.maturity_date nulls last, loan.id
  loop
    current_calculation_end := null;
    projection_reminder_date := null;
    projection_period_end := null;
    reminder_candidates := '[]'::jsonb;
    calculation_date := case
      when loan_row.disbursement_date <= p_period_end then p_period_end
      else p_previous_end
    end;

    reminder_cursor := greatest(p_reminder_start, loan_row.disbursement_date);
    while reminder_cursor <= p_reminder_end loop
      reminder_date := private.next_interest_reminder_date(
        private.interest_schedule_anchor_date(loan_row.id, loan_row.disbursement_date, reminder_cursor),
        loan_row.maturity_date,
        loan_row.interest_cycle_days,
        loan_row.interest_reminder_offset_days,
        reminder_cursor
      );
      exit when reminder_date is null;
      if private.interest_schedule_anchor_date(loan_row.id, loan_row.disbursement_date, least(reminder_date, p_reminder_end))
        > private.interest_schedule_anchor_date(loan_row.id, loan_row.disbursement_date, reminder_cursor) then
        reminder_cursor := private.interest_schedule_anchor_date(loan_row.id, loan_row.disbursement_date, least(reminder_date, p_reminder_end));
        continue;
      end if;
      exit when reminder_date > p_reminder_end;

      upcoming_period_end := private.next_interest_due_date(
        private.interest_schedule_anchor_date(loan_row.id, loan_row.disbursement_date, reminder_date),
        loan_row.maturity_date,
        loan_row.interest_cycle_days,
        reminder_date
      );
      reminder_candidates := reminder_candidates || jsonb_build_array(jsonb_build_object(
        'reminderDate', reminder_date::text,
        'periodEndDate', upcoming_period_end::text
      ));
      calculation_date := greatest(calculation_date, upcoming_period_end);
      reminder_cursor := reminder_date + 1;
    end loop;

    continue when loan_row.disbursement_date > greatest(p_period_end, p_previous_end)
      and jsonb_array_length(reminder_candidates) = 0;

    if loan_row.disbursement_date <= p_period_end then
      select state.calculated_status, state.principal_outstanding_vnd, state.calculation_end
      into current_status, current_principal, current_calculation_end
      from private.dashboard_loan_state_at(loan_row.id, p_period_end) as state;

      if current_status = 'ACTIVE' then
        projection_reminder_date := private.next_interest_reminder_date(
          private.interest_schedule_anchor_date(loan_row.id, loan_row.disbursement_date, p_period_end),
          loan_row.maturity_date,
          loan_row.interest_cycle_days,
          loan_row.interest_reminder_offset_days,
          p_period_end
        );
        projection_period_end := case when projection_reminder_date is null then null else private.next_interest_due_date(
          private.interest_schedule_anchor_date(loan_row.id, loan_row.disbursement_date, p_period_end),
          loan_row.maturity_date,
          loan_row.interest_cycle_days,
          projection_reminder_date
        ) end;
        calculation_date := greatest(calculation_date, coalesce(projection_period_end, p_period_end));
      end if;
    end if;

    if loan_row.disbursement_date <= p_previous_end then
      calculation_date := greatest(calculation_date, p_previous_end);
    end if;

    calculation := private.cutoffs_c141(loan_row.id,calculation_date,
      array[p_period_end,p_period_start-1,p_previous_end,p_previous_start-1,
        coalesce(projection_period_end,p_period_end),current_calculation_end] ||
      array(select (item->>'periodEndDate')::date from jsonb_array_elements(reminder_candidates) item));

    if loan_row.disbursement_date <= p_period_end then
      current_accrued := (calculation -> (p_period_end)::text ->> 0)::bigint;
      current_before := case
        when p_period_start > loan_row.disbursement_date
          then (calculation -> (p_period_start - 1)::text ->> 0)::bigint
        else 0
      end;
      current_in_period := greatest(current_accrued - current_before, 0);
      current_interest_balance := (calculation -> (current_calculation_end)::text ->> 1)::bigint;

      if loan_row.direction = 'LENDING' then
        total_lending_exposure := total_lending_exposure + current_principal;
        lending_accrued := lending_accrued + current_in_period;
        if current_status = 'BAD_DEBT' then
          bad_debt_lending_outstanding := bad_debt_lending_outstanding + current_principal;
        else
          active_lending_outstanding := active_lending_outstanding + current_principal;
        end if;
      else
        total_borrowing_exposure := total_borrowing_exposure + current_principal;
        borrowing_accrued := borrowing_accrued + current_in_period;
        if current_status = 'BAD_DEBT' then
          bad_debt_borrowing_outstanding := bad_debt_borrowing_outstanding + current_principal;
        else
          active_borrowing_outstanding := active_borrowing_outstanding + current_principal;
        end if;
      end if;

      counterparty_exposure_entry := coalesce(
        counterparty_exposure_map -> loan_row.counterparty_id::text,
        jsonb_build_object(
          'counterpartyId', loan_row.counterparty_id::text,
          'name', loan_row.counterparty_name,
          'lendingVnd', '0',
          'badDebtVnd', '0',
          'borrowingVnd', '0'
        )
      );
      counterparty_exposure_entry := counterparty_exposure_entry || jsonb_build_object(
        'lendingVnd', (
          (counterparty_exposure_entry ->> 'lendingVnd')::bigint
          + case when loan_row.direction = 'LENDING' and current_status <> 'BAD_DEBT' then current_principal else 0 end
        )::text,
        'badDebtVnd', (
          (counterparty_exposure_entry ->> 'badDebtVnd')::bigint
          + case when loan_row.direction = 'LENDING' and current_status = 'BAD_DEBT' then current_principal else 0 end
        )::text,
        'borrowingVnd', (
          (counterparty_exposure_entry ->> 'borrowingVnd')::numeric
          + case when loan_row.direction = 'BORROWING' then current_principal else 0 end
        )::text
      );
      counterparty_exposure_map := jsonb_set(
        counterparty_exposure_map,
        array[loan_row.counterparty_id::text],
        counterparty_exposure_entry,
        true
      );

      if current_status = 'OVERDUE' then
        overdue := overdue || jsonb_build_array(jsonb_build_object(
          'id', loan_row.id::text,
          'name', loan_row.name,
          'counterpartyName', coalesce(nullif(loan_row.counterparty_name,''),loan_row.name),
          'disbursementDate', loan_row.disbursement_date::text,
          'direction', loan_row.direction::text,
          'status', 'OVERDUE',
          'attentionType', 'PRINCIPAL_OVERDUE',
          'reminderDate', null,
          'periodEndDate', loan_row.maturity_date::text,
          'dueDate', loan_row.maturity_date::text,
          'principalVnd', current_principal::text,
          'interestVnd', current_interest_balance::text
        ));
      elsif current_status = 'ACTIVE' then
        due_interest_balance := (calculation -> (coalesce(projection_period_end, p_period_end))::text ->> 1)::bigint;
        if loan_row.direction = 'LENDING' then
          projected_lending_interest := projected_lending_interest + greatest(due_interest_balance, 0);
        else
          projected_borrowing_interest := projected_borrowing_interest + greatest(due_interest_balance, 0);
        end if;

      end if;
    end if;

    if jsonb_array_length(reminder_candidates) > 0 then
      for reminder_candidate in
        select value
        from jsonb_array_elements(reminder_candidates)
        order by (value ->> 'reminderDate')::date
      loop
        reminder_date := (reminder_candidate ->> 'reminderDate')::date;
        upcoming_period_end := (reminder_candidate ->> 'periodEndDate')::date;

        select state.calculated_status, state.principal_outstanding_vnd
        into reminder_status, reminder_principal
        from private.dashboard_loan_state_at(
          loan_row.id,
          greatest(p_reminder_as_of, reminder_date)
        ) as state;

        continue when reminder_status <> 'ACTIVE';

        due_interest_balance := (calculation -> (upcoming_period_end)::text ->> 1)::bigint;

        payments_after_due := 0;
        if upcoming_period_end < p_reminder_as_of then
          select coalesce(sum(transaction.amount_vnd), 0)
          into payments_after_due
          from private.portfolio_transactions as transaction
          where transaction.loan_id = loan_row.id
            and transaction.type = 'INTEREST_PAYMENT'
            and transaction.transaction_date > upcoming_period_end
            and transaction.transaction_date <= p_reminder_as_of
            and not exists (
              select 1
              from private.portfolio_transactions as reversal
              where reversal.type = 'REVERSAL'
                and reversal.reversal_of_id = transaction.id
                and reversal.transaction_date <= p_reminder_as_of
            );
        end if;

        due_interest_balance := greatest(due_interest_balance - payments_after_due, 0);
        if due_interest_balance > 0 then
          upcoming := upcoming || jsonb_build_array(jsonb_build_object(
            'id', loan_row.id::text,
            'name', loan_row.name,
            'counterpartyName', coalesce(nullif(loan_row.counterparty_name,''),loan_row.name),
            'disbursementDate', loan_row.disbursement_date::text,
            'direction', loan_row.direction::text,
            'status', 'ACTIVE',
            'attentionType', 'INTEREST_DUE',
            'reminderDate', reminder_date::text,
            'periodEndDate', upcoming_period_end::text,
            'dueDate', reminder_date::text,
            'principalVnd', greatest(reminder_principal, 0)::text,
            'interestVnd', due_interest_balance::text
          ));
          exit;
        end if;
      end loop;
    end if;

    if loan_row.disbursement_date <= p_previous_end then
      previous_accrued := (calculation -> (p_previous_end)::text ->> 0)::bigint;
      previous_before := case
        when p_previous_start > loan_row.disbursement_date
          then (calculation -> (p_previous_start - 1)::text ->> 0)::bigint
        else 0
      end;
      previous_in_period := greatest(previous_accrued - previous_before, 0);
      if loan_row.direction = 'LENDING' then
        previous_lending_accrued := previous_lending_accrued + previous_in_period;
      else
        previous_borrowing_accrued := previous_borrowing_accrued + previous_in_period;
      end if;
    end if;
  end loop;

  select coalesce(jsonb_agg(item order by (item ->> 'dueDate')::date, (item ->> 'principalVnd')::bigint desc, item ->> 'name'), '[]'::jsonb)
  into overdue
  from jsonb_array_elements(overdue) as item;

  select coalesce(jsonb_agg(item order by (item ->> 'reminderDate')::date, (item ->> 'interestVnd')::bigint desc, item ->> 'name'), '[]'::jsonb)
  into upcoming
  from jsonb_array_elements(upcoming) as item;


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

  select coalesce(jsonb_agg(ranked.item order by ranked.total_vnd desc, ranked.item ->> 'name'), '[]'::jsonb)
  into counterparty_exposure
  from (
    select
      exposure.value || jsonb_build_object(
        'totalVnd', (
          (exposure.value ->> 'lendingVnd')::bigint
          + (exposure.value ->> 'badDebtVnd')::bigint
          + (exposure.value ->> 'borrowingVnd')::numeric
        )::text
      ) as item,
      (exposure.value ->> 'lendingVnd')::bigint
        + (exposure.value ->> 'badDebtVnd')::bigint
        + (exposure.value ->> 'borrowingVnd')::numeric as total_vnd
    from jsonb_each(counterparty_exposure_map) as exposure
    where (exposure.value ->> 'lendingVnd')::bigint
      + (exposure.value ->> 'badDebtVnd')::bigint
      + (exposure.value ->> 'borrowingVnd')::numeric > 0
    order by total_vnd desc, exposure.value ->> 'name'
    limit 10
  ) as ranked;

  with effective as (
    select transaction.*, loan.direction
    from private.portfolio_transactions as transaction
    left join private.portfolio_loans as loan on loan.id = transaction.loan_id
    where (loan.id is null or not loan.is_test_data)
      and transaction.type <> 'REVERSAL'
      and transaction.transaction_date between p_period_start and p_period_end
      and not exists (
        select 1 from private.portfolio_transactions as reversal
        where reversal.type = 'REVERSAL'
          and reversal.reversal_of_id = transaction.id
          and reversal.transaction_date <= p_period_end
      )
      and not exists (
        select 1 from private.legacy_onboarding_transactions opening
        where opening.transaction_id = transaction.id
      )
  )
  select
    coalesce(sum(effective.amount_vnd) filter (
      where effective.type = 'INTEREST_PAYMENT' and effective.direction = 'LENDING'
    ), 0),
    coalesce(sum(effective.amount_vnd) filter (
      where effective.type = 'INTEREST_PAYMENT' and effective.direction = 'BORROWING'
    ), 0),
    coalesce(sum(effective.amount_vnd) filter (where effective.type = 'EXPENSE'), 0)
  into interest_collected, interest_paid, expenses_paid
  from effective;
  select interest_paid+coalesce(sum(f.paid),0),borrowing_accrued+coalesce(sum(f.posted),0)
  into interest_paid,borrowing_accrued from private.od_statement_flows f
  where f.business_day between p_period_start and p_period_end;


  with effective as (
    select transaction.*, loan.direction
    from private.portfolio_transactions as transaction
    left join private.portfolio_loans as loan on loan.id = transaction.loan_id
    where (loan.id is null or not loan.is_test_data)
      and transaction.type <> 'REVERSAL'
      and transaction.transaction_date between p_previous_start and p_previous_end
      and not exists (
        select 1 from private.portfolio_transactions as reversal
        where reversal.type = 'REVERSAL'
          and reversal.reversal_of_id = transaction.id
          and reversal.transaction_date <= p_previous_end
      )
      and not exists (
        select 1 from private.legacy_onboarding_transactions opening
        where opening.transaction_id = transaction.id
      )
  )
  select
    coalesce(sum(effective.amount_vnd) filter (
      where effective.type = 'INTEREST_PAYMENT' and effective.direction = 'LENDING'
    ), 0),
    coalesce(sum(effective.amount_vnd) filter (
      where effective.type = 'INTEREST_PAYMENT' and effective.direction = 'BORROWING'
    ), 0),
    coalesce(sum(effective.amount_vnd) filter (where effective.type = 'EXPENSE'), 0)
  into previous_interest_collected, previous_interest_paid, previous_expenses_paid
  from effective;
  select previous_interest_paid+coalesce(sum(f.paid),0),previous_borrowing_accrued+coalesce(sum(f.posted),0)
  into previous_interest_paid,previous_borrowing_accrued from private.od_statement_flows f
  where f.business_day between p_previous_start and p_previous_end;


  with months as (
    select generate_series(
      date_trunc('month', p_period_start)::date,
      date_trunc('month', p_period_end)::date,
      interval '1 month'
    )::date as month_start
  ), effective as (
    select transaction.*, loan.direction
    from private.portfolio_transactions as transaction
    left join private.portfolio_loans as loan on loan.id = transaction.loan_id
    where (loan.id is null or not loan.is_test_data)
      and transaction.type <> 'REVERSAL'
      and transaction.transaction_date between p_period_start and p_period_end
      and not exists (
        select 1 from private.portfolio_transactions as reversal
        where reversal.type = 'REVERSAL'
          and reversal.reversal_of_id = transaction.id
          and reversal.transaction_date <= p_period_end
      )
      and not exists (
        select 1 from private.legacy_onboarding_transactions opening
        where opening.transaction_id = transaction.id
      )
  ), monthly as (
    select
      month.month_start,
      coalesce(sum(effective.amount_vnd) filter (where
        (effective.type = 'DISBURSEMENT' and effective.direction = 'BORROWING')
        or (effective.type in ('INTEREST_PAYMENT', 'PRINCIPAL_PAYMENT') and effective.direction = 'LENDING')
      ), 0)::bigint as inflow,
      coalesce(sum(effective.amount_vnd) filter (where
        effective.type = 'EXPENSE'
        or (effective.type = 'DISBURSEMENT' and effective.direction = 'LENDING')
        or (effective.type in ('INTEREST_PAYMENT', 'PRINCIPAL_PAYMENT') and effective.direction = 'BORROWING')
      ), 0)::bigint as outflow
    from months as month
    left join effective on date_trunc('month', effective.transaction_date)::date = month.month_start
    group by month.month_start
    order by month.month_start
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'month', to_char(month_start, 'YYYY-MM'),
    'inflowVnd', inflow::text,
    'outflowVnd', outflow::text,
    'netVnd', (inflow - outflow)::text
  ) order by month_start), '[]'::jsonb)
  into cash_flow

  from (
    select m.month_start,m.inflow,m.outflow+coalesce(f.paid,0) as outflow
    from monthly m left join (
      select date_trunc('month',business_day::timestamp)::date as month_start,sum(paid) as paid
      from private.od_statement_flows where business_day between p_period_start and p_period_end
      group by 1
    ) f using (month_start)
  ) combined_months;


  dashboard := jsonb_build_object(
    'periodStartDate', p_period_start::text,
    'periodEndDate', p_period_end::text,
    'reminderStartDate', p_reminder_start::text,
    'reminderEndDate', p_reminder_end::text,
    'activeLendingOutstandingVnd', active_lending_outstanding::text,
    'badDebtLendingOutstandingVnd', bad_debt_lending_outstanding::text,
    'totalLendingExposureVnd', total_lending_exposure::text,
    'activeBorrowingOutstandingVnd', active_borrowing_outstanding::text,
    'badDebtBorrowingOutstandingVnd', bad_debt_borrowing_outstanding::text,
    'totalBorrowingExposureVnd', total_borrowing_exposure::text,
    'interestCollectedVnd', interest_collected::text,
    'interestPaidVnd', interest_paid::text,
    'expensesPaidVnd', expenses_paid::text,
    'cashProfitVnd', (interest_collected - interest_paid - expenses_paid)::text,
    'accrualProfitVnd', (lending_accrued - borrowing_accrued - expenses_paid)::text,
    'lendingAccruedVnd', lending_accrued::text,
    'borrowingAccruedVnd', borrowing_accrued::text,
    'counterpartyExposure', counterparty_exposure,
    'projectedLendingInterestVnd', projected_lending_interest::text,
    'projectedBorrowingInterestVnd', projected_borrowing_interest::text,
    'upcoming', upcoming,
    'overdue', overdue,
    'cashFlow', cash_flow
  );

  previous_dashboard := jsonb_build_object(
    'periodStartDate', p_previous_start::text,
    'periodEndDate', p_previous_end::text,
    'interestCollectedVnd', previous_interest_collected::text,
    'interestPaidVnd', previous_interest_paid::text,
    'expensesPaidVnd', previous_expenses_paid::text,
    'cashProfitVnd', (previous_interest_collected - previous_interest_paid - previous_expenses_paid)::text,
    'lendingAccruedVnd', previous_lending_accrued::text,
    'borrowingAccruedVnd', previous_borrowing_accrued::text,
    'accrualProfitVnd', (
      previous_lending_accrued - previous_borrowing_accrued - previous_expenses_paid
    )::text
  );

  previous_balance_dashboard := private.get_management_balance_comparison(p_balance_end);

  return jsonb_build_object(
    'dashboard', dashboard,
    'analytics', jsonb_build_object(
      'lendingAccruedVnd', dashboard ->> 'lendingAccruedVnd',
      'borrowingAccruedVnd', dashboard ->> 'borrowingAccruedVnd',
      'counterpartyExposure', dashboard -> 'counterpartyExposure'
    ),
    'previousDashboard', previous_dashboard,
    'previousBalanceDashboard', previous_balance_dashboard
  );
end;
$function$;

create function private.dashboard_v6(p_period_start date, p_period_end date, p_previous_start date, p_previous_end date, p_balance_start date, p_balance_end date, p_reminder_start date, p_reminder_end date, p_reminder_as_of date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  cutoff date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
  bundle jsonb;
  dashboard jsonb;
begin
  perform private.require_active_user();
  if auth.uid() is null then raise insufficient_privilege; end if;
  bundle := private.bundle_c141(p_period_start,p_period_end,p_previous_start,
    p_previous_end,p_balance_start,p_balance_end,p_reminder_start,p_reminder_end,p_reminder_as_of);
  dashboard := private.od_profit_period(bundle->'dashboard',cutoff,true);
  return bundle || jsonb_build_object('dashboard',dashboard,
    'previousDashboard',private.od_profit_period(bundle->'previousDashboard',cutoff,false),
    'analytics',(bundle->'analytics') || jsonb_build_object('borrowingAccruedVnd',dashboard->>'borrowingAccruedVnd'));
end;
$function$;
create function public.get_management_dashboard_bundle_v6(p_period_start date,p_period_end date,
  p_previous_start date,p_previous_end date,p_balance_start date,p_balance_end date,p_reminder_start date,
  p_reminder_end date,p_reminder_as_of date)
returns jsonb language sql stable security invoker set search_path=''
return private.dashboard_v6(p_period_start,p_period_end,p_previous_start,p_previous_end,
  p_balance_start,p_balance_end,p_reminder_start,p_reminder_end,p_reminder_as_of);


create function private.list_page_c141(p_as_of_date date, p_query text DEFAULT NULL::text, p_direction public.loan_direction DEFAULT NULL::loan_direction, p_status public.loan_status DEFAULT NULL::loan_status, p_disbursed_from date DEFAULT NULL::date, p_disbursed_to date DEFAULT NULL::date, p_sort text DEFAULT 'newest'::text, p_page integer DEFAULT 1, p_size integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  loan_record record;
  calculation jsonb;
  reminder_date date;
  period_end date;
  interest_recorded bigint;
  rows jsonb := '[]'::jsonb;
  counts jsonb;
  total_count integer;
  selected_page jsonb[];
begin
  perform private.require_active_user();

  if p_page is null or p_size is null or p_page < 1 or p_page > 1000000 or p_size < 1 or p_size > 100 then raise exception 'Invalid page' using errcode='22023'; end if;
  if p_as_of_date is null then raise exception 'as-of date is required' using errcode='22023'; end if;
  if p_sort not in ('newest', 'oldest', 'outstanding_desc', 'name') then raise exception 'unsupported loan sort' using errcode='22023'; end if;

  with facts as materialized (
    select l.id,l.name,l.direction,l.disbursement_date,l.created_at,f.calculated_status, f.principal_outstanding_vnd,
      (p_direction is null or l.direction=p_direction) and
      (p_status is null or f.calculated_status=p_status) matches
    from private.loan_listing_facts(p_as_of_date,p_query,p_disbursed_from,p_disbursed_to) f
    join private.portfolio_loans l on l.id=f.loan_id
  )
  select count(*) filter (where matches), jsonb_build_object(
    'all',count(*),'lending',count(*) filter (where direction='LENDING'),
    'borrowing',count(*) filter (where direction='BORROWING'),
    'active',count(*) filter (where calculated_status='ACTIVE'),
    'badDebt',count(*) filter (where calculated_status='BAD_DEBT'),
    'settled',count(*) filter (where calculated_status='SETTLED')),
    array(select jsonb_build_array(loan.id,loan.calculated_status) from facts loan where matches
    order by
      case when p_sort = 'oldest' then loan.disbursement_date end asc,
      case when p_sort = 'oldest' then loan.created_at end asc,
      case when p_sort = 'outstanding_desc' then loan.principal_outstanding_vnd end desc,
      case when p_sort = 'name' then loan.name end asc,
      case when p_sort = 'newest' then loan.disbursement_date end desc,
      case when p_sort = 'newest' then loan.created_at end desc,
      loan.id
    limit p_size offset (p_page - 1) * p_size
    )
    into total_count,counts,selected_page from facts;

  for loan_record in
    select loan.*, counterparty.name as counterparty_name, selected.item->>1 as listed_status
    from unnest(selected_page) with ordinality selected(item,pos)
    join private.portfolio_loans loan on loan.id=(selected.item->>0)::uuid
    join public.counterparties counterparty on counterparty.id=loan.counterparty_id
    order by selected.pos
  loop
    calculation := private.calculate_c141(loan_record.id, p_as_of_date) - 'periods';
    reminder_date := null;
    period_end := null;
    if loan_record.listed_status <> 'SETTLED' and not coalesce((calculation #>> '{principalWait,waiting}')::boolean,false) then
      reminder_date := private.next_interest_reminder_date(private.interest_schedule_anchor_date(loan_record.id, loan_record.disbursement_date, p_as_of_date), loan_record.maturity_date,
        loan_record.interest_cycle_days, loan_record.interest_reminder_offset_days, p_as_of_date
      );
      if reminder_date is not null then
        period_end := private.next_interest_due_date(private.interest_schedule_anchor_date(loan_record.id, loan_record.disbursement_date, p_as_of_date), loan_record.maturity_date,
          loan_record.interest_cycle_days, reminder_date
        );
      end if;
    end if;

    select
      (select coalesce(sum(transaction.amount_vnd), 0)
       from private.portfolio_transactions as transaction
       where transaction.loan_id = loan_record.id
         and transaction.type = 'INTEREST_PAYMENT'
         and transaction.transaction_date <= p_as_of_date
         and not exists (select 1 from private.portfolio_transactions as reversal
           where reversal.type = 'REVERSAL' and reversal.reversal_of_id = transaction.id
             and reversal.transaction_date <= p_as_of_date)
         and not exists (select 1 from private.legacy_onboarding_transactions as opening
           where opening.transaction_id = transaction.id))
      +
      (select coalesce(sum(onboarding.interest_collected_vnd), 0)
       from public.legacy_loan_onboardings as onboarding
       where onboarding.loan_id = loan_record.id and onboarding.as_of_date <= p_as_of_date)
    into interest_recorded;

    rows := rows || jsonb_build_array(jsonb_build_object(
      'id', loan_record.id::text,
      'counterparty_id', loan_record.counterparty_id::text,
      'name', loan_record.name,
      'direction', loan_record.direction::text,
      'status', loan_record.status::text,
      'original_principal_vnd', loan_record.original_principal_vnd::text,
      'disbursement_date', loan_record.disbursement_date::text,
      'term_days', loan_record.term_days,
      'maturity_date', loan_record.maturity_date::text,
      'interest_cycle_days', loan_record.interest_cycle_days,
      'interest_reminder_offset_days', loan_record.interest_reminder_offset_days,
      'initial_daily_rate_percent', loan_record.initial_daily_rate_percent::text,
      'settled_on', loan_record.settled_on::text,
      'notes', loan_record.notes,
      'created_at', loan_record.created_at,
      'counterparties', jsonb_build_object('name', loan_record.counterparty_name),
      'calculation', calculation,
      'interestRecordedVnd', interest_recorded::text,
      'schedule', jsonb_build_object(
        'hasMaturity', loan_record.maturity_date is not null,
        'maturityDate', loan_record.maturity_date::text,
        'nextInterestDueDate', reminder_date::text,
        'nextInterestPeriodEndDate', period_end::text,
        'interestReminderOffsetDays', loan_record.interest_reminder_offset_days
      )
    ));
  end loop;

  return jsonb_build_object('totalCount', coalesce(total_count, 0), 'items', rows,
    'counts', coalesce(counts, jsonb_build_object('all',0,'lending',0,'borrowing',0,'active',0,'badDebt',0,'settled',0)));
end;
$function$;

create function public.list_loan_summaries_page_v2(p_as_of_date date, p_query text DEFAULT NULL::text, p_direction public.loan_direction DEFAULT NULL::loan_direction, p_status public.loan_status DEFAULT NULL::loan_status, p_disbursed_from date DEFAULT NULL::date, p_disbursed_to date DEFAULT NULL::date, p_sort text DEFAULT 'newest'::text, p_page integer DEFAULT 1, p_size integer DEFAULT 25)
returns jsonb language sql stable security invoker set search_path=''
return private.list_page_c141(p_as_of_date,p_query,p_direction,p_status,p_disbursed_from,p_disbursed_to,p_sort,p_page,p_size);

create function private.reminder_summary_c141(p_loan public.loans, p_date date, p_calculation jsonb)
 RETURNS TABLE(due_vnd bigint, first_due date, last_end date, periods text[])
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  items jsonb := p_calculation -> 'periods';
  item jsonb := items -> -1;
  last_index integer := jsonb_array_length(items) - 1;
  start_day date;
  end_day date;
  accrued bigint;
  remaining bigint;
begin
  if last_index < 0 or p_calculation ->> 'status' not in ('ACTIVE','OVERDUE') then return; end if;
  due_vnd := (p_calculation ->> 'interestBalanceVnd')::bigint;
  start_day := (item ->> 'startDate')::date;
  end_day := least(start_day + p_loan.interest_cycle_days - 1, p_loan.maturity_date);
  if item ->> 'kind' = 'OVERDUE' or p_date < greatest(start_day, end_day - p_loan.interest_reminder_offset_days) then
    due_vnd := due_vnd - (item ->> 'accruedInterestVnd')::bigint;
    last_index := last_index - 1;
  elsif p_date < end_day then
    -- Early reminders project accrual only. A later payment must not be counted today.
    item := private.calculate_c141(p_loan.id, end_day) -> 'periods' -> last_index;
    due_vnd := due_vnd - (items -> last_index ->> 'accruedInterestVnd')::bigint
                       + (item ->> 'accruedInterestVnd')::bigint;
    items := jsonb_set(items, array[last_index::text], item);
  end if;

  if due_vnd <= 0 or last_index < 0 then return; end if;
  remaining := due_vnd;
  for i in reverse last_index..0 loop
    item := items -> i;
    accrued := (item ->> 'accruedInterestVnd')::bigint;
    continue when accrued <= 0;
    start_day := (item ->> 'startDate')::date;
    end_day := (item ->> 'endDate')::date;
    last_end := coalesce(last_end, end_day);
    first_due := greatest(start_day, end_day - p_loan.interest_reminder_offset_days);
    periods := array_prepend(to_char(start_day,'DD/MM/YYYY') || '–' || to_char(end_day,'DD/MM/YYYY'), periods);
    remaining := remaining - accrued;
    exit when remaining <= 0;
  end loop;
  if first_due is not null then return next; end if;
end;
$function$;

create function private.sync_cards_c141(p_date date, affected uuid[])
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  loan public.loans%rowtype;
  calculation jsonb;
  summary record;
  heading text;
  details text;
  prefix text;
  changed integer;
  total integer := 0;
begin
  if p_date is null then raise exception 'notification_date is required' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('notifications.generate', 145));
  for loan in
    select l.* from private.portfolio_loans l
    where l.disbursement_date <= p_date
      and (affected is null or l.id=any(affected))
      -- Include old arrears, shortened cycles and existing threads even
      -- outside the current reminder window. Never skip overdue principal.
      and ((l.status <> 'SETTLED' and (
        p_date >= least(l.maturity_date,l.disbursement_date+l.interest_cycle_days-1)-l.interest_reminder_offset_days
        or exists(select from private.effective_cycle_resets r where r.loan_id=l.id and r.effective_date<=p_date)
        or exists(select from public.loan_principal_restructures r where r.loan_id=l.id and r.effective_date<=p_date)
      )) or exists (
        select 1 from public.notifications n where n.loan_id = l.id
          and n.type = 'INTEREST_DUE' and n.superseded_at is null
      ))
    order by l.id for share
  loop
    calculation := private.calculate_c141(loan.id, p_date);
    select * into summary from private.reminder_summary_c141(loan, p_date, calculation);
    if summary.due_vnd is null then
      update public.notifications n set superseded_at = now(), updated_at = now()
      where n.loan_id = loan.id and n.type = 'INTEREST_DUE' and n.superseded_at is null
        and n.notification_date <= p_date;

    end if;
    continue when summary.due_vnd is null and calculation->>'status'<>'OVERDUE';
    select c.name || ' • ' || replace(to_char(loan.original_principal_vnd, 'FM9,999,999,999,999,999,990'), ',', '.')
      || E'\nGiải ngân : ' || to_char(loan.disbursement_date, 'DD/MM/YYYY')
    into prefix from public.counterparties c where c.id = loan.counterparty_id;

    if calculation ->> 'status' = 'OVERDUE' then
      details := prefix || E'\nDư gốc quá hạn : '
        || replace(to_char((calculation ->> 'principalOutstandingVnd')::bigint, 'FM9,999,999,999,999,999,990'), ',', '.')
        || E'\nQuá hạn : ' || (p_date - loan.maturity_date) || ' ngày';
      insert into public.notifications as n
        (user_id, loan_id, type, notification_date, title, body, idempotency_key, thread_key, obligation_date)
      select p.user_id, loan.id, 'LOAN_OVERDUE', p_date, 'Khoản vay đã quá hạn', details,
        k.key || ':created:' || p_date, k.key, loan.maturity_date
      from public.profiles p
      cross join lateral (select 'LOAN_OVERDUE:' || loan.id || ':' || loan.maturity_date || ':' || p.user_id as key) k
      where p.is_active
      on conflict (thread_key) where superseded_at is null and thread_key is not null
      do update set notification_date = excluded.notification_date, title = excluded.title, body = excluded.body,
        read_at = null, revision = n.revision + 1, updated_at = now()
      where n.notification_date < p_date or (n.notification_date = p_date and (n.title,n.body) <> (excluded.title,excluded.body));
      get diagnostics changed = row_count;
      total := total + changed;
    end if;

    continue when summary.due_vnd is null;
    heading := case loan.direction when 'LENDING' then 'Đến ngày thu lãi' else 'Đến ngày đóng lãi' end;
    details := prefix || E'\n'
      || case loan.direction when 'LENDING' then 'Số lãi phải thu : ' else 'Số lãi phải trả : ' end
      || replace(to_char(summary.due_vnd, 'FM9,999,999,999,999,999,990'), ',', '.')
      || E'\nKỳ còn thiếu (' || cardinality(summary.periods) || ') · ' || array_to_string(summary.periods, ', ')
      || E'\nHạn đầu tiên · ' || to_char(summary.first_due, 'DD/MM/YYYY')
      || case when p_date > summary.first_due then
           E'\nQuá hạn từ ' || to_char(summary.first_due + 1, 'DD/MM/YYYY')
           || E'\nQuá hạn : ' || (p_date - summary.first_due) || ' ngày'
         else '' end;

    -- Archive the preceding period, including its read state. Reopening on the
    -- same day after a reversal must never reuse a historical delivery key.
    update public.notifications n set superseded_at = now(), updated_at = now()
    where n.loan_id = loan.id and n.type = 'INTEREST_DUE' and n.superseded_at is null
      and n.notification_date <= p_date and n.obligation_date is distinct from summary.last_end;
    insert into public.notifications as n
      (user_id, loan_id, type, notification_date, title, body, idempotency_key, thread_key, obligation_date, revision)
    select p.user_id, loan.id, 'INTEREST_DUE', p_date, heading, details,
      k.key || ':created:' || k.revision, k.key, summary.last_end, k.revision
    from public.profiles p
    cross join lateral (
      select 'INTEREST_DUE:' || loan.id || ':' || p.user_id as key, coalesce(max(h.revision),0) + 1 as revision
      from public.notifications h
      where h.loan_id = loan.id and h.user_id = p.user_id and h.type = 'INTEREST_DUE'
    ) k
    where p.is_active
      -- C43 starts only principal reminders after maturity. Keep existing interest threads separate.
      and (calculation ->> 'status' = 'ACTIVE' or k.revision > 1)
    on conflict (loan_id,user_id) where type = 'INTEREST_DUE' and superseded_at is null
    do update set notification_date = excluded.notification_date, title = excluded.title,
      body = excluded.body, thread_key = excluded.thread_key, read_at = null,
      revision = excluded.revision, updated_at = now()
    where n.notification_date < p_date or (n.notification_date = p_date and (n.title,n.body) <> (excluded.title,excluded.body));
    get diagnostics changed = row_count;
    total := total + changed;
  end loop;
  return total;
end;
$function$;

create function private.sync_wait_c141(p_date date, affected uuid[])
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  candidate record;
  balance bigint;
  scheduled date;
  total integer := 0;
  changed integer;
  due_key text;
begin
  for candidate in
    select l.id,l.direction,l.disbursement_date,c.name,w.reminder_mode,w.month_day,w.once_on,w.configured_on,w.paused_days,w.id event_id
    from (select distinct loan_id from public.principal_wait_events) seen
    join private.portfolio_loans l on l.id=seen.loan_id
    join public.counterparties c on c.id=l.counterparty_id
    left join lateral private.wait_state(l.id) w on true
    where l.disbursement_date <= p_date and (affected is null or l.id=any(affected))
    order by l.id for share of l
  loop
    balance := (private.dashboard_loan_state_at(candidate.id,p_date)).principal_outstanding_vnd;
    scheduled := null;
    if balance > 0 and candidate.paused_days @> p_date and p_date >= candidate.configured_on then
      scheduled := private.wait_reminder_on(candidate.reminder_mode,candidate.month_day,candidate.once_on,p_date);
    end if;
    due_key := 'PRINCIPAL_REMINDER:' || candidate.event_id || ':' || p_date || ':';
    update public.notifications n set superseded_at=now(),updated_at=now()
    where n.loan_id=candidate.id and n.type='PRINCIPAL_REMINDER' and n.superseded_at is null
      and n.notification_date <= p_date
      and (balance <= 0 or candidate.reminder_mode is null or candidate.reminder_mode='OFF'
        or (scheduled = p_date and n.notification_date < p_date));
    continue when scheduled is distinct from p_date;
    insert into public.notifications (user_id,loan_id,type,notification_date,title,body,idempotency_key,thread_key,obligation_date)
    select p.user_id,candidate.id,'PRINCIPAL_REMINDER',p_date,
      case candidate.direction when 'LENDING' then 'Nhắc thu gốc' else 'Nhắc trả gốc' end,
      candidate.name || E'\nDư gốc · ' || replace(to_char(balance,'FM9,999,999,999,999,999,990'),',','.') || ' đ'
        || E'\nNhắc theo lịch riêng · Không đổi ngày đáo hạn',
      due_key || p.user_id,due_key || p.user_id,p_date
    from public.profiles p where p.is_active
    on conflict (idempotency_key) do nothing;
    get diagnostics changed = row_count;
    total := total + changed;
  end loop;
  return total;
end;
$function$;

-- Append-only invalidations. A concurrently committed payment must not be
-- lost while a worker reconciles an older snapshot. No monetary data here.
create table private.reminder_changes (
  id uuid primary key default gen_random_uuid(),
  loan_id uuid,
  facility uuid
);
create table private.reminder_days (
  business_day date primary key
);
alter table private.reminder_days enable row level security;
alter table private.reminder_changes enable row level security;
revoke all on private.reminder_days,private.reminder_changes from public,anon,authenticated,service_role;

create function private.queue_reminder_change()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if tg_table_name='loans' then
    insert into private.reminder_changes(loan_id) values(new.id);
  elsif tg_table_name='profiles' then
    insert into private.reminder_changes default values;
  elsif tg_table_name='counterparties' then
    insert into private.reminder_changes(loan_id) select id from public.loans where counterparty_id=new.id;
  elsif tg_table_name='overdraft_statement_entries' then
    insert into private.reminder_changes(facility) values(new.facility);
  elsif new.loan_id is not null then
    insert into private.reminder_changes(loan_id) values(new.loan_id);
  end if;
  return null;
end;
$$;

create trigger reminder_change after insert or update on public.loans
  for each row execute function private.queue_reminder_change();
create trigger reminder_change after insert or update of is_active on public.profiles
  for each row execute function private.queue_reminder_change();
create trigger reminder_change after update of name on public.counterparties
  for each row execute function private.queue_reminder_change();
create trigger reminder_change after insert on private.overdraft_statement_entries
  for each row execute function private.queue_reminder_change();
do $triggers$
declare source regclass;
begin
  foreach source in array array[
    'public.transactions'::regclass, 'public.loan_lifecycle_events'::regclass,
    'public.loan_lifecycle_event_reversals'::regclass,'public.loan_interest_cycle_resets'::regclass,
    'public.loan_settlement_reversals'::regclass,'public.loan_principal_restructures'::regclass,
    'public.loan_principal_restructure_reversals'::regclass,'public.principal_wait_events'::regclass
  ] loop
    execute format('create trigger reminder_change after insert on %s
      for each row execute function private.queue_reminder_change()',source);
  end loop;
end;
$triggers$;

create function private.run_reminders_c141(p_notification_date date)
returns integer language plpgsql security definer set search_path='' as $$
declare
  total integer := 0;
  fid uuid;
  entire_day boolean;
  affected uuid[];
  facilities uuid[];
  all_users boolean;
  delayed boolean;
begin
  if p_notification_date is null then raise exception 'notification_date is required' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('notifications.generate',145));
  -- Never consume today's invalidations for a delayed invocation.
  delayed := exists(select from private.reminder_days where business_day>p_notification_date);
  insert into private.reminder_days values(p_notification_date) on conflict do nothing;
  entire_day := found;
  with consumed as (
    delete from private.reminder_changes where not delayed returning loan_id,facility
  ), pending as (
    select * from consumed union all
    select loan_id,facility from private.reminder_changes where delayed
  )
    select array_agg(distinct loan_id) filter (where loan_id is not null),
      array_agg(distinct facility) filter (where facility is not null),
      bool_or(loan_id is null and facility is null)
    into affected,facilities,all_users from pending;
  if entire_day or coalesce(all_users,false) then
    affected := null;
    facilities := null;
  else
    if affected is null and facilities is null then return 0; end if;
    affected := coalesce(affected,'{}');
    facilities := coalesce(facilities,'{}');
  end if;
  if affected is null or cardinality(affected)>0 then
    total := private.sync_cards_c141(p_notification_date,affected);
    total := total + private.sync_wait_c141(p_notification_date,affected);
  end if;
  for fid in select o.id from private.overdraft_entries o
    where o.kind='OPEN' and (facilities is null or o.id=any(facilities))
      and exists(select from private.overdraft_statement_entries e
        where e.facility=o.id and e.kind='STATEMENT' and e.business_day<=p_notification_date)
    order by o.id for share of o
  loop
    total := total + private.sync_od_statement(fid,p_notification_date,true);
  end loop;
  return total;
end;
$$;

create function public.generate_due_notifications_v2(p_notification_date date)
returns integer language sql security invoker set search_path=''
return private.run_reminders_c141(p_notification_date);

create function public.calculate_loan_v2(p_loan_id uuid,p_as_of_date date)
returns jsonb language sql stable security invoker set search_path=''
return private.calculate_c141(p_loan_id,p_as_of_date);

revoke all on function private.segment_c141(date,date,bigint,numeric),
  private.periods_c141(public.loans,date,boolean,datemultirange,date),
  private.calculate_c141(uuid,date),private.accrual_rows_c141(public.loans,date),
  private.cutoffs_c141(uuid,date,date[]),private.bundle_c141(date,date,date,date,date,date,date,date,date),
  private.dashboard_v6(date,date,date,date,date,date,date,date,date),
  private.list_page_c141(date,text,public.loan_direction,public.loan_status,date,date,text,integer,integer),
  private.reminder_summary_c141(public.loans,date,jsonb), private.sync_cards_c141(date,uuid[]),
  private.sync_wait_c141(date,uuid[]),private.queue_reminder_change(), private.run_reminders_c141(date),
  public.get_management_dashboard_bundle_v6(date,date,date,date,date,date,date,date,date),
  public.list_loan_summaries_page_v2(date,text,public.loan_direction,public.loan_status,date,date,text,integer,integer),
  public.generate_due_notifications_v2(date),public.calculate_loan_v2(uuid,date)
  from public,anon,authenticated,service_role;
grant execute on function private.run_reminders_c141(date),public.generate_due_notifications_v2(date) to service_role;
grant execute on function private.dashboard_v6(date,date,date,date,date,date,date,date,date),
  private.list_page_c141(date,text,public.loan_direction,public.loan_status,date,date,text,integer,integer),
  private.calculate_c141(uuid,date),public.calculate_loan_v2(uuid,date),
  public.get_management_dashboard_bundle_v6(date,date,date,date,date,date,date,date,date),
  public.list_loan_summaries_page_v2(date,text,public.loan_direction,public.loan_status,date,date,text,integer,integer)
  to authenticated;
commit;
