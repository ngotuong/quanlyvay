begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
insert into auth.users(id,email) values
 ('00000000-0000-4000-8000-000000000147','owner151@example.test'),
 ('00000000-0000-4000-8000-000000000148','editor151@example.test'),
 ('00000000-0000-4000-8000-000000000149','viewer151@example.test');
insert into public.profiles(user_id,username,display_name,role,is_active,must_change_password) values
 ('00000000-0000-4000-8000-000000000147','owner148','Owner','OWNER',true,false),
 ('00000000-0000-4000-8000-000000000148','editor148','Editor','EDITOR',true,false),
 ('00000000-0000-4000-8000-000000000149','viewer148','Viewer','VIEWER',true,false);
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000147',true);
select public.create_counterparty('Ngân hàng mẫu C151A',null);
create function pg_temp.key(n int) returns uuid language sql immutable as $$
  select ('10000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
$$;
create temp table source as select public.create_loan_v3(
  (select id from public.counterparties where name='Ngân hàng mẫu C151A'),
  'C151A','BORROWING',3650000,'2025-02-08',null,30::smallint,1.5,0::smallint,'c151a-regular',null) as id;
create function pg_temp.move(n int,v text default null,undo int default null,d date default '2025-02-01')
returns jsonb language sql as $$
 select public.transfer_overdraft(pg_temp.key(n),(select id from source),pg_temp.key(1),d,
   case when undo is not null then pg_temp.key(undo) end,v)
$$;
select public.record_overdraft(pg_temp.key(1),'OPEN','2025-01-01',null,5000000,10,
 (select id from public.counterparties where name='Ngân hàng mẫu C151A'),'SHOPCASH',365,7);
select throws_ok($$select pg_temp.move(2)$$,'23514','Check destination journal','notice calendar required');
select public.post_overdraft_ui(pg_temp.key(3),pg_temp.key(1),'1:0','{"kind":"CONFIG","day":"2025-01-01","noticeDay":"18"}');
select throws_ok($$select public.record_overdraft(pg_temp.key(4),'DRAW','2025-02-01',pg_temp.key(1),3650000)$$,
  '23514','Possible duplicate loan','direct draw blocked across grace window');
select throws_ok($$select public.post_overdraft_ui(pg_temp.key(4),pg_temp.key(1),'1:1',
  '{"kind":"DRAW","day":"2025-02-01","amount":"3650000"}')$$,'23514','Possible duplicate loan','UI draw blocked');
select ok(not has_function_privilege('anon','public.transfer_overdraft(uuid,uuid,uuid,date,uuid,text)','execute'),'no anon');
reset role;
select ok(not has_table_privilege('authenticated','private.od_transfers','INSERT'),'no raw insert');
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000148',true);
select throws_ok($$select pg_temp.move(2)$$,'42501',null,'editor cannot transfer');
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000149',true);
select throws_ok($$select pg_temp.move(2)$$,'42501',null,'viewer cannot transfer');
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000147',true);
select throws_ok($$select pg_temp.move(2,null,null,'2025-02-02')$$,'23514','Invalid transfer terms','off by one rejected');
create temp table stale as select pg_temp.move(2)->>'version' as v;
create temp table payment as select public.record_financial_transaction(
  (select id from source),'INTEREST_PAYMENT','2025-03-12',1500,'c151a-old-interest','unverified') as id;
select throws_ok($$select pg_temp.move(2)$$,'23514','Unresolved loan history','never infer payment treatment');
select public.reverse_transaction((select id from payment),'2025-03-12','synthetic correction','c151a-reversal');
select throws_ok($$select pg_temp.move(2,(select v from stale))$$,'PT409',null,'same balance with revised history');
reset role;
select public.generate_due_notifications('2025-04-30');
select ok(exists(select from public.notifications where type='INTEREST_DUE' and superseded_at is null),'old reminders exist');
set local role authenticated;
create temp table review as select pg_temp.move(2) as j;
select is((select j->>'firstCharged' from review),'2025-02-08','single grace period starts on draw day');
select is(public.overdraft_workspace()->>'outstandingVnd','0','preview cannot post');
select is(pg_temp.move(2,(select j->>'version' from review))->>'saved','true','commit');
set constraints all immediate;
set constraints all deferred;
select is(pg_temp.move(2,(select j->>'version' from review))->>'saved','true','exact retry');
select throws_ok($$select pg_temp.move(2,'other')$$,'23505',null,'changed retry');
select throws_ok($$select pg_temp.move(5)$$,'PT409',null,'second transfer blocked');
select is(public.overdraft_workspace()#>>'{transfer,source,originalDay}','2025-02-08','retained original date');
select is(public.overdraft_workspace()->'loans','[]'::jsonb,'not offered again');
select throws_ok($$select public.create_loan_v3(
  (select id from public.counterparties where name='Ngân hàng mẫu C151A'),
  'second','BORROWING',3650000,'2025-02-08',null,30::smallint,1.5,0::smallint,'c151a-second',null)$$,
  '23514','Possible duplicate draw','cannot recreate the archived borrowing');
select throws_ok($$select public.record_financial_transaction((select id from source),
  'PRINCIPAL_PAYMENT','2025-03-14',1000,'c151a-late','late')$$,'23514',null,'stale payment rejected');
select is((select count(*) from public.interest_periods),0::bigint,'old interest periods excluded');
select is((select count(*) from public.loans),0::bigint,'old record not in portfolio');
select is((select count(*) from public.transactions),0::bigint,'no duplicate cash flow');
select is(public.read_overdrafts('2025-02-01','2025-02-07')#>>'{facilities,0,estimatedInterestVnd}','0','seven days exempt');
select is(public.read_overdrafts('2025-02-01','2025-02-08')#>>'{facilities,0,estimatedInterestVnd}','1000','first charged day');
select is(public.get_management_dashboard('2025-02-01','2025-02-04')->>'activeBorrowingOutstandingVnd','3650000','before nominal date');
select is(public.get_management_dashboard('2025-02-01','2025-02-28')->>'activeBorrowingOutstandingVnd','3650000','one principal');
create temp table summary as select public.get_management_dashboard_bundle_v5(
  '2025-03-01','2025-03-31','2025-02-01','2025-02-28','2025-02-01','2025-02-28',
  '2025-03-01','2025-03-31','2025-03-31') as d;
select is((select d#>>'{dashboard,totalBorrowingExposureVnd}' from summary),'3650000','dashboard exposure');
select is((select d#>>'{previousBalanceDashboard,activeBorrowingOutstandingVnd}' from summary),'3650000','previous date exposure');
select is((select d#>>'{analytics,counterpartyExposure,0,borrowingVnd}' from summary),'3650000','ranking');
select is((select d#>>'{dashboard,interestPaidVnd}' from summary),'0','no fake payment');
select throws_ok($$select public.record_overdraft(pg_temp.key(7),'REVERSE','2025-02-01',pg_temp.key(1),
  p_reversal_of=>pg_temp.key(2),p_note=>'wrong reversal')$$,'23514','Undo transfer first','no direct reversal');
select throws_ok($$select public.record_overdraft(pg_temp.key(7),'DRAW','2025-01-28',pg_temp.key(1),100)$$,
  '23514','Earlier draw changes transfer','cannot shift grace start');
reset role;
select is(public.get_google_sync_snapshot()#>'{tables,loans}','[]'::jsonb,'no active loan duplicate in sync');
select is(public.get_google_sync_snapshot()#>'{tables,transactions}','[]'::jsonb,'no orphan transactions');
select public.generate_due_notifications('2025-05-01');
select is((select count(*) from public.notifications where superseded_at is null and loan_id is not null),0::bigint,'scheduler excludes archived loan');
select is((select count(*) from public.transactions),3::bigint,'original history intact');
select throws_ok($$update public.loans set name='edit' where name='C151A'$$,'23514',null,'archived source locked');
select throws_ok($$delete from private.od_transfers$$,'55000',null,'immutable journal');
set local role authenticated;
create temp table back as select pg_temp.move(6,null,2)->>'version' as v;
select public.record_overdraft(pg_temp.key(8),'REPAY','2025-02-12',pg_temp.key(1),1000);
select throws_ok($$select pg_temp.move(6,(select v from back),2)$$,'23514','Check destination journal','dependent payment');
select public.record_overdraft(pg_temp.key(9),'REVERSE','2025-02-12',pg_temp.key(1),p_reversal_of=>pg_temp.key(8),p_note=>'undo repayment');
select throws_ok($$select pg_temp.move(6,(select v from back),2)$$,'PT409',null,'changed target journal');
select is(pg_temp.move(6,pg_temp.move(6,null,2)->>'version',2)->>'saved','true','atomic undo');
select is(public.overdraft_workspace()->>'outstandingVnd','0','draw reversed');
select is(public.get_management_dashboard('2025-02-01','2025-02-28')->>'activeBorrowingOutstandingVnd','3650000','loan restored once');
select is((select count(*) from public.transactions),3::bigint,'all raw entries visible again');
reset role;
select public.generate_due_notifications('2025-05-02');
select ok(exists(select from public.notifications where type='INTEREST_DUE' and superseded_at is null),'scheduler resumes');
select is((select count(*) from public.audit_logs where table_name='od_transfers'),2::bigint,'transfer and undo audited once');
select * from finish();
rollback;
