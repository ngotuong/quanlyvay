begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select is(private.investment_xirr(array[date '2024-01-01', date '2024-12-31'],array[-100,110]),10.00,'365 days, ten percent');
select is(private.investment_xirr(array[date '2025-01-01', date '2026-01-01'],array[-100,80]),-20.00,'negative yield');
select is(private.investment_xirr(array[date '2025-01-01', date '2026-01-01'],array[-100,-10]),null,'one direction');
select is(private.investment_xirr(array[date '2025-01-01',date '2026-01-01',date '2027-01-01'],array[-100,230,-132]),null,'multiple possible roots');
select ok(not has_function_privilege('authenticated','private.investment_report(uuid)','execute'),'actor cannot be substituted');
select ok(not has_function_privilege('anon','public.get_investment_sync_snapshot(uuid)','execute'),'no anonymous export');
insert into auth.users(id,email) values
 ('10000000-0000-4000-8000-000000000144','owner144@example.test'),
 ('20000000-0000-4000-8000-000000000144','editor144@example.test');
insert into public.profiles(user_id,username,display_name,role,is_active,must_change_password) values
 ('10000000-0000-4000-8000-000000000144','owner144','Owner','OWNER',true,false),
 ('20000000-0000-4000-8000-000000000144','editor144','Editor','EDITOR',true,false);
create function pg_temp.id(n int) returns uuid language sql immutable as $$
 select ('14400000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.d(n int) returns date language sql stable as $$
 select (statement_timestamp() at time zone 'Asia/Ho_Chi_Minh')::date-365+n
$$;
create function pg_temp.period(n int) returns jsonb language sql stable as $$
 select e from jsonb_array_elements(public.read_investments()#>'{projects,0,entries}') e where e->>'id'=pg_temp.id(n)::text
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000144',true);
select throws_ok($$select public.get_investment_sync_snapshot(auth.uid())$$,'42501',null,'owner cannot call exporter');
select public.record_investment(pg_temp.id(1),'project',pg_temp.d(0),p_note=>'private-c144');
select public.record_investment(pg_temp.id(2),'fund',pg_temp.d(0),pg_temp.id(1),100000);
select public.record_investment(pg_temp.id(3),'deposit_rate',pg_temp.d(0),pg_temp.id(1),p_rate=>3.65);
select public.record_investment(pg_temp.id(4),'period',pg_temp.d(0),pg_temp.id(1),-1000,p_until=>pg_temp.d(99));
select is(public.record_investment(pg_temp.id(4),'period',pg_temp.d(0),pg_temp.id(1),-1000,p_until=>pg_temp.d(99)),pg_temp.id(4),'loss retry');
select throws_ok($$select public.record_investment(pg_temp.id(4),'period',pg_temp.d(0),pg_temp.id(1),1000,p_until=>pg_temp.d(99))$$,'P0001','request_conflict','sign matters');
select is(pg_temp.period(4)->>'benchmark','1000','daily saving uses inclusive capital days');
select is(pg_temp.period(4)->>'difference','-2000','signed comparison');
select is(pg_temp.period(4)->>'breakEven','-3.65','signed break even');
select is(pg_temp.period(4)->>'remaining','0','loss never payable');
select public.record_investment(pg_temp.id(5),'period',pg_temp.d(100),pg_temp.id(1),0,p_until=>pg_temp.d(199));
select is(pg_temp.period(5)->>'breakEven','0.00','zero period');
select throws_ok($$select public.record_investment(pg_temp.id(6),'receipt',pg_temp.d(365),pg_temp.id(1),1,p_target=>pg_temp.id(4))$$,'P0001','invalid_target','no receipt on loss');
select throws_ok($$select public.record_investment(pg_temp.id(6),'receipt',pg_temp.d(365),pg_temp.id(1),1,p_target=>pg_temp.id(5))$$,'P0001','invalid_target','no receipt on zero');
select throws_ok($$select public.record_investment(pg_temp.id(6),'fund',pg_temp.d(0),pg_temp.id(1),-1)$$,'P0001','invalid_entry','negative fund rejected');
select throws_ok($$select public.record_investment(pg_temp.id(6),'interest',pg_temp.d(0),pg_temp.id(1),0)$$,'P0001','invalid_entry','zero interest rejected');
select public.record_investment(pg_temp.id(7),'period',pg_temp.d(200),pg_temp.id(1),15000,p_until=>pg_temp.d(365));
select public.record_investment(pg_temp.id(8),'receipt',pg_temp.d(365),pg_temp.id(1),11000,p_target=>pg_temp.id(7));
select public.record_investment(pg_temp.id(9),'interest',pg_temp.d(365),pg_temp.id(1),1000);
select is(public.read_investments()#>>'{summary,pending}','4000','loss does not consume another period');
select is(public.read_investments()#>>'{summary,net}','10000','net receipts minus paid interest');
select is(public.read_investments()#>>'{performance,roi}','10.00','average capital ROI');
select public.record_investment(pg_temp.id(10),'return',pg_temp.d(365),pg_temp.id(1),100000);
select is(public.read_investments()#>>'{projects,0,performance,xirr}','10.00','net same day flows by project');
select is(public.read_investments()#>>'{performance,xirr}','10.00','portfolio XIRR');
select public.record_investment(pg_temp.id(11),'reverse',pg_temp.d(365),pg_temp.id(1),p_target=>pg_temp.id(4),p_note=>'correction');
select is(public.read_investments()#>>'{summary,allocated}','15000','reverse loss');
select is(pg_temp.period(4)->>'benchmark',null,'no live benchmark after reversal');
reset role;
insert into public.audit_logs(table_name,record_id,action,new_data,changed_at)
values ('counterparties',pg_temp.id(99),'INSERT','{}',now()-interval '13 months');
with cutoff as (select (date_trunc('month',statement_timestamp() at time zone 'Asia/Ho_Chi_Minh')
  -interval '11 months') at time zone 'Asia/Ho_Chi_Minh' as t)
insert into public.audit_logs(table_name,record_id,action,new_data,changed_at)
select 'counterparties',pg_temp.id(97),'INSERT','{}'::jsonb,t from cutoff
union all select 'counterparties',pg_temp.id(98),'INSERT','{}'::jsonb,t-interval '1 microsecond' from cutoff;
set local role service_role;
select set_config('request.jwt.claim.sub','',true);
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select throws_ok($$select public.get_investment_sync_snapshot('20000000-0000-4000-8000-000000000144')$$,'P0002',null,'editor never exportable');
create temp table inv144 as select public.get_investment_sync_snapshot('10000000-0000-4000-8000-000000000144') j;
select is((select j#>>'{tables,projects,0,xirr}' from inv144),'10.00','same projection on private sheet');
select is((select jsonb_array_length(j#>'{tables,entries}') from inv144),10,'all entries including reversal and project');
select is((select e->>'reversed' from inv144,jsonb_array_elements(j#>'{tables,entries}') e where e->>'id'=pg_temp.id(4)::text),'true','original flagged reversed');
select is(public.get_google_sync_snapshot()->>'schemaVersion','4','credit schema');
select is((select count(*) from jsonb_object_keys(public.get_google_sync_snapshot()->'tables')),14::bigint,'14 datasets');
select ok(public.get_google_sync_snapshot()::text not like '%private-c144%','no investment values in general sheet');
select ok(not exists(select from jsonb_array_elements(public.get_google_sync_snapshot()#>'{tables,auditLogs}') a where a->>'record_id'=pg_temp.id(99)::text),'old audit rows omitted');
select is((select count(*) from jsonb_array_elements(public.get_google_sync_snapshot()#>'{tables,auditLogs}') a
  where a->>'record_id'=pg_temp.id(97)::text),1::bigint,'includes midnight at the start of the VN month');
select ok(not exists(select from jsonb_array_elements(public.get_google_sync_snapshot()#>'{tables,auditLogs}') a
  where a->>'record_id'=pg_temp.id(98)::text),'excludes the instant before that month');
reset role;
select ok(exists(select from public.audit_logs where record_id=pg_temp.id(99)),'source audit retained');

set local role authenticated;
select set_config('request.jwt.claims','{"role":"authenticated"}',true);
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000144',true);
select public.record_investment(pg_temp.id(51),'project',pg_temp.d(362),p_note=>'second-project');
select public.record_investment(pg_temp.id(52),'fund',pg_temp.d(362),pg_temp.id(51),1000);
select public.record_investment(pg_temp.id(53),'fund',pg_temp.d(364),pg_temp.id(51),2000);
select public.record_investment(pg_temp.id(54),'interest',pg_temp.d(365),pg_temp.id(51),100);
select is(public.read_investments()#>>'{projects,0,performance,roi}','-5.00','negative cash return on 2000 average capital');
select is(public.read_investments()#>>'{projects,0,performance,xirr}',null,'do not treat open capital as a return');
select is(public.read_investments()#>>'{performance,roi}',round(9900::numeric*100*366/36508000,2)::text,'portfolio uses weighted capital across projects');
reset role;
set local role service_role;
select set_config('request.jwt.claim.sub','',true);
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select isnt(public.get_investment_sync_snapshot('10000000-0000-4000-8000-000000000144')->>'sourceVersion',
  (select j->>'sourceVersion' from inv144),'second project advances the investment cursor');
reset role;
update public.profiles set must_change_password=true where user_id='10000000-0000-4000-8000-000000000144';
set local role service_role;
select throws_ok($$select public.get_investment_sync_snapshot('10000000-0000-4000-8000-000000000144')$$,'P0002',null,'password change blocks export');
reset role;
select * from finish();
rollback;
