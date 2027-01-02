-- Offline restored database only. Keep IDs, RPC payloads and reset simulation inside PostgreSQL.
begin;
do $check$
declare
  migration text := (select max(version) from supabase_migrations.schema_migrations);
  today date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
  month_start date := date_trunc('month', today::timestamp)::date;
  month_end date := (month_start + interval '1 month - 1 day')::date;
  previous_start date := (month_start - interval '1 month')::date;
  actor uuid;
  transferred uuid[] := '{}';
  expected uuid[];
  loan uuid;
  as_of date;
  rpc text;
  result jsonb;
  original jsonb;
  calculators text[] := array['calculate_loan'];
  dashboards text[] := array['get_management_dashboard_bundle_v5'];
begin
  select user_id into actor from public.profiles
    where is_active and not must_change_password order by (role='OWNER') desc,user_id limit 1;
  if actor is null then raise insufficient_privilege using message='No ready profile for RLS smoke'; end if;
  perform set_config('request.jwt.claim.sub', actor::text, true);

  -- Derive the expected set from the journal, independently of the RLS policy and RPC views.
  -- Backups before C151A have no transfer journal. A missing post-migration table must fail.
  if migration >= '20261224131500' then
    transferred := array(select t.loan_id from private.od_transfers t
      where t.reversal_of is null and not exists (
        select from private.od_transfers r where r.reversal_of=t.id
      ) order by t.loan_id);
  end if;
  expected := array(select id from public.loans where id <> all(transferred) order by id);
  if cardinality(expected) + cardinality(transferred) <> (select count(*) from public.loans) then
    raise exception 'Invalid transfer partition';
  end if;
  if migration >= '20261231135746' then
    calculators := array_append(calculators, 'calculate_loan_v2');
    dashboards := array_append(dashboards, 'get_management_dashboard_bundle_v6');
  end if;

  set local role authenticated;
  if not row_security_active('public.loans') or
     array(select id from public.loans order by id) is distinct from expected then
    raise exception 'Restored authenticated RLS mismatch';
  end if;
  foreach rpc in array calculators loop
    if has_function_privilege('anon', 'public.' || rpc || '(uuid,date)', 'EXECUTE')
       or not has_function_privilege('authenticated', 'public.' || rpc || '(uuid,date)', 'EXECUTE') then
      raise exception 'Restored calculation ACL mismatch';
    end if;
    foreach loan in array transferred loop
      begin
        execute format('select public.%I($1,$2)',rpc) using loan,today;
        raise exception 'Transferred source unexpectedly calculable';
      exception when no_data_found then null;
      end;
    end loop;
  end loop;

  -- No exception handler on an eligible loan. Missing fields and null RPCs must fail too.
  -- As in create_loan, never request an as-of date before a scheduled disbursement.
  for loan,as_of in select id,greatest(today,disbursement_date) from public.loans loop
    foreach rpc in array calculators loop
      execute format('select public.%I($1,$2)',rpc) into strict result using loan,as_of;
      if (result->>'loanId') is distinct from loan::text or
         (result->>'asOfDate') is distinct from as_of::text or
         (result->>'principalOutstandingVnd' ~ '^[0-9]+$') is not true or
         (result->>'interestBalanceVnd' ~ '^-?[0-9]+$') is not true then
        raise exception 'Financial calculation invariant';
      end if;
      if rpc = 'calculate_loan' then
        original := result;
      elsif result->>'principalOutstandingVnd' is distinct from original->>'principalOutstandingVnd'
         or result->>'interestBalanceVnd' is distinct from original->>'interestBalanceVnd' then
        raise exception 'Restored loan balance mismatch';
      end if;
    end loop;
  end loop;

  -- The reporting period can be partial. Reminders require the entire calendar month.
  foreach rpc in array dashboards loop
    execute format('select public.%I($1,$2,$3,$4,$3,$4,$1,$5,$2)',rpc)
      into strict result using month_start,today,previous_start,month_start-1,month_end;
    if result#>>'{dashboard,reminderStartDate}' is distinct from month_start::text
       or result#>>'{dashboard,reminderEndDate}' is distinct from month_end::text then
      raise exception 'Restored reminder window mismatch';
    end if;
  end loop;

  reset role;
  update public.profiles set must_change_password=true where user_id=actor;
  set local role authenticated;
  if exists(select from public.loans) then raise exception 'Reset gate RLS invariant'; end if;
  -- Even an empty portfolio must enforce the reset gate before looking up a loan.
  foreach rpc in array calculators loop
    begin
      execute format('select public.%I($1,$2)',rpc) using expected[1],today;
      raise exception 'Reset gate RPC invariant';
    exception when insufficient_privilege then null;
    end;
  end loop;
  reset role;
  perform set_config('qlv.restore_report', jsonb_build_object(
    'portfolioCalculation',case when cardinality(expected)=0 then 'NO_ELIGIBLE_LOANS' else 'PASS' end,
    'transferredSourceDenied',case when cardinality(transferred)=0 then 'NOT_APPLICABLE' else 'PASS' end,
    'dashboardReminderMonth','PASS'
  )::text,true);
end;
$check$;
select current_setting('qlv.restore_report');
rollback;
