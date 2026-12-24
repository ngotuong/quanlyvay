begin;
create extension if not exists pgtap with schema extensions;
select plan(64);
set local timezone='Asia/Ho_Chi_Minh';

select ok(not has_table_privilege('authenticated','public.principal_wait_events','insert'),'cannot bypass RPC');
select ok(not has_function_privilege('anon','public.change_principal_wait(uuid,uuid,text,date,text,integer,date,text)','execute'),'no anonymous RPC');
select ok(not has_function_privilege('authenticated','private.calculate_with_pauses(uuid,date,datemultirange)','execute'),'no direct recalculation');
select is(private.wait_reminder_on('MONTHLY',31,null,'2027-02-01'),'2027-02-28'::date,'clamp to short month');
select is(private.wait_reminder_on('MONTHLY',31,null,'2028-02-01'),'2028-02-29'::date,'leap year');
select is(private.wait_reminder_on('MONTHLY',21,null,'2026-12-22'),'2027-01-21'::date,'roll to next year');

insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values
('20000000-0000-0000-0000-000000000146','owner146@auth.local',now(),
 '{"provisioned_by_app":"true","username":"owner146","display_name":"Demo","app_role":"OWNER"}'),
('20000000-0000-0000-0000-000000000147','reader146@auth.local',now(),
 '{"provisioned_by_app":"true","username":"reader146","display_name":"Read","app_role":"VIEWER"}');
update public.profiles set must_change_password=false;
insert into public.push_subscriptions(user_id,endpoint,p256dh,auth_secret)
select user_id, 'https://push.example.test/' || username, 'fake-key', 'fake-secret' from public.profiles;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000146',true);
set local role authenticated;
select public.create_counterparty('Mẫu C146',null);
select public.create_loan_v3((select id from public.counterparties where name='Mẫu C146'),
 'Mẫu C146','LENDING',10000000,current_date-59,null,15::smallint,1.5,0::smallint,'c146-loan',null);
select public.record_financial_transaction((select id from public.loans),'INTEREST_PAYMENT',current_date-45,150000,'c146-pay',null);

create function pg_temp.apply_wait(op text, d date default null, m text default 'OFF', day_no integer default null, once_date date default null)
returns jsonb language plpgsql as $$
declare
  k uuid := gen_random_uuid();
  loan uuid := (select id from public.loans);
  preview jsonb;
begin
  preview := public.change_principal_wait(loan,k,op,d,m,day_no,once_date);
  return public.change_principal_wait(loan,k,op,d,m,day_no,once_date,preview->>'token');
end;
$$;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000147',true);
select throws_ok($$select pg_temp.apply_wait('PAUSE',current_date-45)$$,'42501',null,'viewer denied');
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000146',true);
select throws_ok($$select pg_temp.apply_wait('PAUSE',current_date-46)$$,'23514','Wait creates prepaid credit','reject new credit');
select throws_ok($$select pg_temp.apply_wait('PAUSE',current_date,'ONCE',null,current_date)$$,'22007',null,'no reminder before pause');
select throws_ok($$select pg_temp.apply_wait('PAUSE',current_date-45,'MONTHLY',32)$$,'22023',null,'invalid day');
select throws_ok($$select pg_temp.apply_wait('PAUSE',current_date+1)$$,'22007',null,'future cutoff');
reset role;
select is(public.generate_due_notifications(current_date),2,'overdue interest cards before wait');
set local role authenticated;
create temp table proposal as select public.change_principal_wait((select id from public.loans),
 '10000000-0000-0000-0000-000000000146','PAUSE',current_date-45,'MONTHLY',21,null) as p;
select is((select p->>'before' from proposal),'450000','old balance');
select is((select p->>'after' from proposal),'0','all 15 paid days kept');
select is((select p->>'delta' from proposal),'-450000','signed delta');
select is((select count(*) from public.principal_wait_events),0::bigint,'preview never writes');
select throws_ok($$select public.change_principal_wait((select id from public.loans),
 '10000000-0000-0000-0000-000000000146','PAUSE',current_date-45,'MONTHLY',22,null,
 (select p->>'token' from proposal))$$,'40001',null,'token bound to schedule');
select is(public.change_principal_wait((select id from public.loans),
 '10000000-0000-0000-0000-000000000146','PAUSE',current_date-45,'MONTHLY',21,null,p->>'token'),p,'confirm exact preview') from proposal;
select is(public.change_principal_wait((select id from public.loans),
 '10000000-0000-0000-0000-000000000146','PAUSE',current_date-45,'MONTHLY',21,null,p->>'token'),p,'retry returns same result') from proposal;
select throws_ok($$select public.change_principal_wait((select id from public.loans),
 '10000000-0000-0000-0000-000000000146','PAUSE',current_date-44,'OFF',null,null)$$,'23505',null,'changed retry rejected');
select is((select count(*) from public.transactions),2::bigint,'old cash ledger unchanged');
select is((select count(*) from public.principal_wait_events),1::bigint,'one event');
select is((select public.calculate_loan(id,current_date+90)->>'interestBalanceVnd' from public.loans),'0','no new interest');
select is((select public.calculate_loan(id,current_date+90)->>'status' from public.loans),'ACTIVE','no bad debt or overdue');
select is((select public.calculate_loan(id,current_date)#>>'{principalWait,waiting}' from public.loans),'true','visible wait state');
select ok((select maturity_date is null from public.loans),'reminder does not create maturity');
select ok((select public.get_loan_schedule_summary(id,current_date)->>'nextInterestDueDate' is null from public.loans),'no next interest due');
select is(public.list_counterparties_with_financials(current_date)#>>'{0,lendingOutstandingVnd}','10000000','principal stays in report');
create temp table report as select public.get_management_dashboard_bundle_v5(
  current_date-59,current_date,current_date-119,current_date-60,current_date-119,current_date-60,
  date_trunc('month',current_date)::date,(date_trunc('month',current_date)+interval '1 month - 1 day')::date,current_date
)->'dashboard' d;
select is((select d->>'activeLendingOutstandingVnd' from report),'10000000','dashboard active lending');
select is((select d->>'badDebtLendingOutstandingVnd' from report),'0','dashboard excludes from bad debt');
select is((select d->>'lendingAccruedVnd' from report),'150000','dashboard respects inclusive end');
select is((select d->'upcoming' from report),'[]'::jsonb,'no paid interest in upcoming');
select throws_ok($$select pg_temp.apply_wait('PAUSE',current_date)$$,'23514',null,'duplicate pause rejected');
select throws_ok($$select public.record_lifecycle_event_v3((select id from public.loans),'BAD_DEBT_START',current_date,'c146-conflict')$$,'23514',null,'legacy status RPC cannot overlap');
reset role;
select is((select count(*) from public.audit_logs where table_name='principal_wait_events'),1::bigint,'audit row');
select throws_ok($$update public.principal_wait_events set month_day=22$$,'55000',null,'append only');
select is((select count(*) from public.notifications where superseded_at is null),0::bigint,'interest closed immediately');
select is(public.generate_due_notifications((select (p->>'next')::date from proposal)),2,'monthly principal reminder');
select is(public.generate_due_notifications((select (p->>'next')::date from proposal)),0,'same date retry');
select is((select count(*) from public.notifications where type='PRINCIPAL_REMINDER' and superseded_at is null),2::bigint,'one principal card per user');

set local role service_role;
create temp table principal_push as select * from public.claim_push_deliveries(10);
select is((select count(*) from principal_push where notification_type='PRINCIPAL_REMINDER' and unread_count=1),2::bigint,'one principal badge per recipient');
select is((select count(*) from public.claim_push_deliveries(10)),0::bigint,'no repeated claim');
reset role;
set local role authenticated;
select pg_temp.apply_wait('REMINDER',null,'OFF');
reset role;
select is((select count(*) from principal_push where public.current_push_unread_count(delivery_id) is not null),0::bigint,'turning off cancels claimed deliveries');
select is(public.generate_due_notifications(current_date+31),0,'disabled reminders');
select is((select count(*) from public.notifications where superseded_at is null),0::bigint,'off archives existing cards');
set local role authenticated;
select pg_temp.apply_wait('REMINDER',null,'ONCE',null,current_date);
reset role;
select is(public.generate_due_notifications(current_date),2,'one-time reminders');
select is(public.generate_due_notifications(current_date+1),0,'no daily repeat');
set local role authenticated;
create temp table stale as select public.change_principal_wait((select id from public.loans),
 '10000000-0000-0000-0000-000000000148','RESUME',current_date,'OFF',null,null) as p;
select public.record_financial_transaction((select id from public.loans),'PRINCIPAL_PAYMENT',current_date-3,2000000,'c146-partial',null);
select is(public.list_counterparties_with_financials(current_date)#>>'{0,lendingOutstandingVnd}','8000000','partial payment in report');
select is((select public.calculate_loan(id,current_date)->>'interestBalanceVnd' from public.loans),'0','partial payment does not reactivate');
select ok((select bool_and(body like '%8.000.000%') from public.notifications where superseded_at is null),'current amount on card');
select throws_ok($$select public.change_principal_wait((select id from public.loans),
 '10000000-0000-0000-0000-000000000148','RESUME',current_date,'OFF',null,null,
 (select p->>'token' from stale))$$,'40001',null,'reject stale confirmation after payment');
select is(pg_temp.apply_wait('RESUME',current_date-1)->>'after','16000','resume at start of selected day on remaining balance');
select is(pg_temp.apply_wait('UNDO')->>'after','0','undo resume');
select is(pg_temp.apply_wait('UNDO')->>'mode','OFF','undo schedule change');
select is(pg_temp.apply_wait('UNDO')->>'mode','MONTHLY','restore monthly reminder');
select is(pg_temp.apply_wait('UNDO')->>'after','444000','restore original accrual including new payment');
select is(pg_temp.apply_wait('PAUSE',current_date-40,'ONCE',null,current_date)->>'after','50000','unpaid interest remains collectible');
reset role;
select is(public.generate_due_notifications(current_date),4,'existing unpaid interest and independent principal reminder');
set local role authenticated;
select public.record_financial_transaction((select id from public.loans),'INTEREST_PAYMENT',current_date,50000,'c146-last-interest',null);
select is((select count(*) from public.notifications where type='INTEREST_DUE' and superseded_at is null),0::bigint,'last interest payment closes reminder');
select public.settle_loan_confirmed((select id from public.loans),current_date,'c146-settle','8000000','0');
select is((select public.calculate_loan(id,current_date)->>'status' from public.loans),'SETTLED','settlement during wait');
select is(public.list_counterparties_with_financials(current_date)#>>'{0,lendingOutstandingVnd}','0','no outstanding after settlement');
select throws_ok($$select pg_temp.apply_wait('UNDO')$$,'23514',null,'cannot rewrite settled loan');
reset role;
select is((select count(*) from public.notifications where superseded_at is null),0::bigint,'settlement closes all wait cards');
select is(public.generate_due_notifications(current_date+31),0,'no reminders after settlement');
select * from finish();
rollback;
