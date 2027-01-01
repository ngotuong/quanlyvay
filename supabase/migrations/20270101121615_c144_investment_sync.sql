-- C144. Signed values describe a result, never a receipt or a movement of principal.
alter table private.investment_entries add constraint investment_signed_period_only
  check (case when kind='period' then amount is not null
              when kind in ('fund','return','receipt','borrow','repay','interest') then amount is not null and amount>0
              else amount is null end);

create or replace function public.record_investment(
  p_id uuid, p_kind text, p_day date, p_project uuid default null,
  p_amount bigint default null, p_rate numeric default null, p_until date default null,
  p_target uuid default null, p_note text default ''
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  uid uuid := auth.uid();
  pid uuid := coalesce(p_project,p_id);
  old_entry private.investment_entries;
  linked private.investment_entries;
  today date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
begin
  if private.current_app_role() is distinct from 'OWNER' then raise insufficient_privilege; end if;
  if p_id is null or p_kind is null or p_day is null or p_day not between date '1900-01-01' and today
    or (p_kind='project') <> (p_project is null)
    or (p_kind in ('fund','return','period','receipt','borrow','repay','interest')) <> (p_amount is not null)
    or (p_kind <> 'period' and p_amount <= 0) or (p_kind in ('deposit_rate','loan_rate')) <> (p_rate is not null)
    or p_rate not between 0 and 100 or scale(p_rate)>6
    or (p_kind='period') <> (p_until is not null) or p_until not between p_day and today
    or (p_kind in ('receipt','reverse')) <> (p_target is not null)
    or p_note is null or length(p_note)>500 or (p_kind in ('project','reverse') and btrim(p_note)='')
    or (p_kind='project' and length(p_note)>120)
  then raise exception 'invalid_entry'; end if;

  -- Serialize the owner's operations, including retried creates and backdated corrections.
  perform 1 from public.profiles where user_id=uid for update;
  select * into old_entry from private.investment_entries where id=p_id;
  if found then
    if (old_entry.actor,old_entry.project,old_entry.kind,old_entry.day,old_entry.amount,old_entry.rate,old_entry.until_day,old_entry.target,old_entry.note)
      is distinct from (uid,pid,p_kind,p_day,p_amount,p_rate,p_until,p_target,btrim(p_note))
    then raise exception 'request_conflict'; end if;
    return p_id;
  end if;
  if p_kind <> 'project' and not exists (
    select from private.investment_active where actor=uid and id=pid and kind='project'
  ) then raise exception 'invalid_project'; end if;
  if p_target is not null then
    select * into linked from private.investment_active where project=pid and id=p_target;
    if not found or linked.kind='project' or (p_kind='receipt' and
      (linked.kind <> 'period' or linked.amount<=0 or p_day<linked.until_day)) then raise exception 'invalid_target'; end if;
    if p_kind='reverse' and exists(select from private.investment_active where target=p_target)
      then raise exception 'linked_receipts'; end if;
  end if;
  if p_kind='period' and exists(select from private.investment_active where project=pid
    and kind='period' and day<=p_until and until_day>=p_day) then raise exception 'period_overlap'; end if;
  if p_rate is not null and exists(select from private.investment_active where project=pid
    and kind=p_kind and day=p_day) then raise exception 'duplicate_rate'; end if;

  insert into private.investment_entries(id,actor,project,kind,day,until_day,amount,rate,target,note)
  values(p_id,uid,pid,p_kind,p_day,p_until,p_amount,p_rate,p_target,btrim(p_note));
  if p_kind='receipt' and (select sum(amount) from private.investment_active where target=p_target)>linked.amount
    then raise exception 'excess_receipt'; end if;
  if exists (
    select from (
      select sum(case kind when 'fund' then amount when 'return' then -amount else 0 end) over w capital,
             sum(case kind when 'borrow' then amount when 'repay' then -amount else 0 end) over w debt
      from private.investment_active where project=pid
      window w as (order by day range unbounded preceding)
    ) balances where capital<0 or debt<0
  ) then raise exception 'negative_balance'; end if;
  return p_id;
end $$;

-- Cash flows are netted by date before solving. With one sign change
-- there is a unique root. Do not present an arbitrary IRR for ambiguous flows.
create function private.investment_xirr(days date[], flows numeric[])
returns numeric language plpgsql immutable strict set search_path='' as $$
declare
  n integer := cardinality(days);
  switches integer := 0;
  lo numeric := -30;
  hi numeric := 30;
  mid numeric;
  npv numeric;
  shift_days integer;
begin
  if n<2 or n<>cardinality(flows) or days[n]<=days[1] then return null; end if;
  for i in 2..n loop
    if sign(flows[i])<>sign(flows[i-1]) then switches:=switches+1; end if;
  end loop;
  if switches<>1 then return null; end if;
  -- Bisect log(1+r). Scale to the nearer endpoint so no exponent is positive.
  for step in 1..90 loop
    mid:=(lo+hi)/2;
    shift_days:=case when mid<0 then days[n]-days[1] else 0 end;
    npv:=0;
    for i in 1..n loop
      npv:=npv+flows[i]*exp(-mid*((days[i]-days[1])-shift_days)/365);
    end loop;
    if npv=0 then return round((exp(mid)-1)*100,2); end if;
    if sign(npv)=sign(flows[1]) then hi:=mid; else lo:=mid; end if;
    if round((exp(hi)-1)*100,2)=round((exp(lo)-1)*100,2) then
      if lo=-30 or hi=30 then return null; end if;
      return round((exp(mid)-1)*100,2);
    end if;
  end loop;
  return null;
end $$;
revoke all on function private.investment_xirr from public,anon,authenticated,service_role;

-- Same end-of-day balances and inclusive period dates as the deposit benchmark.
create function private.investment_capital_days(pid uuid, first_day date, last_day date)
returns numeric language sql stable strict set search_path='' as $$
  select coalesce(sum((case when kind='fund' then amount else -amount end)::numeric
                        * (last_day-greatest(day,first_day)+1)),0)
  from private.investment_active
  where project=pid and kind in ('fund','return') and day<=last_day
$$;
revoke all on function private.investment_capital_days from public,anon,authenticated,service_role;

-- Shared projection for authenticated OWNER and the isolated investment exporter.
create function private.investment_report(owner_id uuid)
returns jsonb language sql stable set search_path='' as $$
  with active as materialized (
    select * from private.investment_active where actor=owner_id
  ), daily as (
    select project, day, sum(case when kind in ('fund','interest') then -amount
                                  else amount end) flow
    from active where kind in ('fund','return','receipt','interest')
    group by grouping sets ((project,day),(day))
  ), yields as (
    select project, private.investment_xirr(array_agg(day order by day),array_agg(flow order by day)) xirr
    from daily where flow<>0 group by project
  ), amounts as (
    select *, (statement_timestamp() at time zone 'Asia/Ho_Chi_Minh')::date-day+1 as days
    from active
  ), balances as (
    select project,
      coalesce(sum(amount) filter(where kind='fund'),0) funded,
      coalesce(sum(amount) filter(where kind='return'),0) returned,
      coalesce(sum(amount) filter(where kind='period'),0) allocated,
      coalesce(sum(amount) filter(where kind='period' and amount>0),0) due,
      coalesce(sum(amount) filter(where kind='receipt'),0) received,
      coalesce(sum(amount) filter(where kind='borrow'),0) borrowed,
      coalesce(sum(amount) filter(where kind='repay'),0) repaid,
      coalesce(sum(amount) filter(where kind='interest'),0) paid,
      max(days) filter(where kind='fund') span,
      sum(case when kind='fund' then amount::numeric*days
               when kind='return' then -amount::numeric*days else 0 end) capital_days
    from amounts group by grouping sets ((project),())
  ), totals as (
    select b.project, jsonb_build_object(
      'funded',funded::text,'returned',returned::text,'capital',(funded-returned)::text,
      'allocated',allocated::text,'received',received::text,'pending',(due-received)::text,
      'debt',(borrowed-repaid)::text,'interest',paid::text,'net',(received-paid)::text
    ) summary, jsonb_build_object(
      'roi',round((received-paid)*100*span/nullif(capital_days,0),2)::text,
      'xirr',y.xirr::text
    ) performance
    from balances b left join yields y on y.project is not distinct from b.project
  ), history as materialized (
    select e.*,r.id is not null as reversed,
      case when e.kind='period' and r.id is null then
        private.investment_benchmark(e.project,e.day,e.until_day) end benchmark,
      case when e.kind='period' and r.id is null then
        round(e.amount::numeric*36500/nullif(private.investment_capital_days(e.project,e.day,e.until_day),0),2)
        end break_even,
      case when e.kind='period' and r.id is null then greatest(e.amount,0)-
        coalesce((select sum(amount) from active where target=e.id),0) end remaining
    from private.investment_entries e
    left join private.investment_entries r on r.target=e.id and r.kind='reverse'
    where e.actor=owner_id and e.kind<>'project'
  )
  select jsonb_build_object('summary',s.summary,'performance',s.performance,
    'projects',coalesce((select jsonb_agg(jsonb_build_object(
      'id',p.id,'name',p.note,'summary',t.summary,'performance',t.performance,
      'entries',coalesce((select jsonb_agg(jsonb_build_object(
        'id',h.id,'kind',h.kind,'day',h.day,'until',h.until_day,'note',h.note,
        'rate',h.rate::text,'amount',h.amount::text,'target',h.target,'reversed',h.reversed,
        'remaining',h.remaining::text,'benchmark',h.benchmark::text,'breakEven',h.break_even::text,
        'difference',(h.amount-h.benchmark)::text) order by h.day desc,h.created_at desc,h.id)
        from history h where h.project=p.id),'[]'::jsonb)) order by p.created_at desc,p.id)
      from active p join totals t on t.project=p.id where p.kind='project'),'[]'::jsonb))
  from totals s where s.project is null
$$;
revoke all on function private.investment_report from public,anon,authenticated,service_role;

create or replace function public.read_investments() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if private.current_app_role() is distinct from 'OWNER' then raise insufficient_privilege; end if;
  return private.investment_report(auth.uid());
end $$;

-- The server pins the owner's immutable UUID. Never merge different owners' ledgers.
create function private.investment_snapshot(p_owner uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare uid uuid; data jsonb; report jsonb;
begin
  select user_id into strict uid from public.profiles
    where user_id=p_owner and role='OWNER' and is_active and not must_change_password;
  report:=private.investment_report(uid);
  select jsonb_build_object(
    'projects', coalesce((select jsonb_agg((p-'entries'-'summary'-'performance')||(p->'summary')||(p->'performance')
      order by p->>'id') from jsonb_array_elements(report->'projects') p),'[]'::jsonb),
    'entries', coalesce((select jsonb_agg(to_jsonb(e)-'actor'||jsonb_build_object(
      'amount',e.amount::text,'rate',e.rate::text,'project_name',p.note,
      'reversed',exists(select from private.investment_entries r where r.kind='reverse' and r.target=e.id))
      order by e.day,e.created_at,e.id)
      from private.investment_entries e join private.investment_entries p on p.id=e.project
      where e.actor=uid),'[]'::jsonb)
  ) into data;
  return jsonb_build_object('schemaVersion',4,'scope','investments','sourceVersion','inv4:'||md5(data::text),
    'generatedAt',statement_timestamp(),'unchanged',false,'tables',data);
end $$;
revoke all on function private.investment_snapshot from public,anon,authenticated,service_role;
grant execute on function private.investment_snapshot to service_role;
create function public.get_investment_sync_snapshot(p_owner uuid) returns jsonb
language sql stable security invoker set search_path=''
return private.investment_snapshot(p_owner);
revoke all on function public.get_investment_sync_snapshot from public,anon,authenticated,service_role;
grant execute on function public.get_investment_sync_snapshot to service_role;

-- Calendar month in Vietnam plus eleven preceding months. Existing service-only grant retained.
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
    'auditLogs', (select coalesce(jsonb_agg(to_jsonb(row) order by row.id), '[]'::jsonb) from (select id, actor_user_id, table_name, record_id, action, changed_at, request_id from public.get_audit_logs_sanitized()
        where changed_at >= ((date_trunc('month',statement_timestamp() at time zone 'Asia/Ho_Chi_Minh')
          - interval '11 months') at time zone 'Asia/Ho_Chi_Minh')) row)
    ) as tables
  )
  select jsonb_build_object('schemaVersion', 4, 'sourceVersion', 'v4:'||md5(tables::text),
    'generatedAt', statement_timestamp(), 'unchanged', false, 'tables', tables)
  from snapshot;
$function$;
