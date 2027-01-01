begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select ok(not has_function_privilege('anon','public.get_management_dashboard_bundle_v6'::regproc,'execute')
  and not has_function_privilege('anon','public.list_loan_summaries_page_v2'::regproc,'execute')
  and not has_function_privilege('anon','public.calculate_loan_v2'::regproc,'execute'),'anonymous reads denied');
select ok(not exists (
    select from unnest(array['public.generate_due_notifications_v2'::regproc,
      'private.run_reminders_c141'::regproc,'private.periods_c141'::regproc]) f
    where has_function_privilege('authenticated',f,'execute'))
  and not has_table_privilege('authenticated','private.reminder_changes','select, insert, update, delete'),
  'privileged helpers and change queue not exposed');

insert into auth.users(id,email) values ('10000000-0000-4000-8000-000000000141','owner141@example.invalid');
insert into public.profiles(user_id,username,display_name,role,is_active,must_change_password)
values ('10000000-0000-4000-8000-000000000141','owner141','Owner','OWNER',true,false);
set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000141',true);
create temp table sample as
with party as (select public.create_counterparty('Synthetic 141',null) as id)
select tag,public.create_loan_v3(id,'C141 '||tag,'LENDING',10000000,'2024-01-01',
  case when tag='late' then 60 else null end,15::smallint,1.5,1::smallint,'141-'||tag,null) as id
from party cross join unnest(array['a','late','events']) tag;
create function pg_temp.loan(text) returns uuid language sql stable as 'select id from sample where tag=$1';
select public.record_financial_transaction(pg_temp.loan('events'),'PRINCIPAL_PAYMENT','2024-01-15',1000000,'141-principal',null,'2024-01-18');
select public.record_lifecycle_event_v4(pg_temp.loan('events'),'BAD_DEBT_START','2024-01-18','141-bad');
select public.record_lifecycle_event_v4(pg_temp.loan('events'),'INTEREST_RESUME','2024-01-23','141-resume',null);
select public.record_lifecycle_event_v4(pg_temp.loan('events'),'RATE_CHANGE','2024-02-07','141-reset',2,null,true);
select public.recalculate_loan(pg_temp.loan('events'),'2024-02-12');
select ok(bool_and(public.calculate_loan_v2(id,d)=public.calculate_loan(id,d)),
  'identical JSON at disbursement, principal payment, reset, overdue and partial periods')
from sample cross join unnest(array['2024-01-01','2024-01-15','2024-01-16','2024-01-22',
  '2024-02-06','2024-02-07','2024-02-12','2024-03-19']::date[]) d;
select ok(bool_and(public.list_loan_summaries_page_v2('2024-03-19','C141',null,null,null,null,k,n,2)=
  public.list_loan_summaries_page('2024-03-19','C141',null,null,null,null,k,n,2)),
  'counts, stable order, partial page and empty page are identical')
from unnest(array['oldest','newest','name','outstanding_desc']) k cross join generate_series(1,3) n;
select throws_ok($$select public.list_loan_summaries_page_v2('2024-01-01',p_page=>0)$$,'22023',null,'page bounds enforced');
create temp table reports as select
 public.get_management_dashboard_bundle_c158('2024-03-01','2024-03-19','2024-02-01','2024-02-29',
   '2024-01-01','2024-02-29','2024-03-01','2024-03-31','2024-03-19') old,
 public.get_management_dashboard_bundle_v6('2024-03-01','2024-03-19','2024-02-01','2024-02-29',
   '2024-01-01','2024-02-29','2024-03-01','2024-03-31','2024-03-19') fresh;
select is(fresh#>>'{dashboard,overdue,0,counterpartyName}','Synthetic 141','embedded counterparty') from reports;
select is(fresh#>>'{dashboard,upcoming,0,disbursementDate}','2024-01-01','embedded disbursement') from reports;
select is(jsonb_set(jsonb_set(fresh,'{dashboard,overdue}',(select jsonb_agg(i-'counterpartyName'-'disbursementDate' order by ord)
    from jsonb_array_elements(fresh#>'{dashboard,overdue}') with ordinality e(i,ord))),'{dashboard,upcoming}',
    (select jsonb_agg(i-'counterpartyName'-'disbursementDate' order by ord)
    from jsonb_array_elements(fresh#>'{dashboard,upcoming}') with ordinality e(i,ord))),old,
    'all dashboard amounts and reminders match across a truncated prefix and projected tail') from reports;
reset role;
set local role service_role;
select is(public.generate_due_notifications_v2('2024-01-13'),0,'outside reminder window');
select is(public.generate_due_notifications_v2('2024-01-14'),3,'early reminder for each loan');
select is(public.generate_due_notifications_v2('2024-01-14'),0,'hourly retry silent');
select is(public.generate_due_notifications_v2('2024-01-15'),3,'next day refresh');
reset role;
set local role authenticated;
select public.record_financial_transaction(pg_temp.loan('a'),'INTEREST_PAYMENT','2024-01-15',150000,'141-paid',null,'2024-01-15');
reset role;
select is((select count(distinct loan_id) from private.reminder_changes),1::bigint,'only the modified loan is pending');
set local role service_role;
select is(public.generate_due_notifications_v2('2024-01-15'),0,'payment closes reminder');
reset role;
select is((select count(*) from public.notifications where superseded_at is null),2::bigint,'paid card superseded');
set local role authenticated;
select public.reverse_transaction((select id from public.transactions where idempotency_key='141-paid'),
  '2024-01-15','Synthetic reversal','141-undo','2024-01-15');
reset role;
set local role service_role;
select is(public.generate_due_notifications_v2('2024-01-15'),1,'same-day reversal reopens only one card');
select is(public.generate_due_notifications_v2('2024-01-15'),0,'replay does not redeliver');
reset role;
select is((select count(*) from private.reminder_days),3::bigint,'one daily scan per business date');
select is((select count(*) from private.reminder_changes),0::bigint,'consumed invalidations');
select * from finish();
rollback;
