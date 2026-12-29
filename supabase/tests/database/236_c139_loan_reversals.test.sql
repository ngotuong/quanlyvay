begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users(id,email) values
 ('10000000-0000-4000-8000-000000000139','writer139@example.invalid'),
 ('20000000-0000-4000-8000-000000000139','viewer139@example.invalid');
insert into public.profiles(user_id,username,display_name,role,is_active,must_change_password) values
 ('10000000-0000-4000-8000-000000000139','editor139','Editor','EDITOR',true,false),
 ('20000000-0000-4000-8000-000000000139','viewer139','Viewer','VIEWER',true,false);
select ok(not has_function_privilege(r,fn::regproc,'execute'),r||' cannot call '||fn)
from unnest(array['anon','service_role']) r cross join unnest(array[
 'public.undo_loan_history','private.undo_loan_history','private.reverse_lifecycle_event','public.reverse_lifecycle_event']) fn;
select ok(relrowsecurity,'RLS on '||relname) from pg_class where oid in
 ('public.loan_lifecycle_event_reversals'::regclass,'private.loan_history_slots'::regclass);
set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000139',true);
create temp table sample as
with party as (select public.create_counterparty('C139 synthetic',null) as id)
select tag,public.create_loan_v2(id,'C139 '||tag,'LENDING',1000000,
  (now() at time zone 'Asia/Ho_Chi_Minh')::date-40,null,30::smallint,3,'139-'||tag,null) as id
from party cross join unnest(array['rate','state','principal','closed','stale']) tag;
create function pg_temp.loan(text) returns uuid language sql stable as 'select id from sample where tag=$1';
create function pg_temp.day(integer) returns date language sql stable as $$
 select (now() at time zone 'Asia/Ho_Chi_Minh')::date-40+$1
$$;
create function pg_temp.calc(text) returns jsonb language sql stable as $$
 select public.calculate_loan(pg_temp.loan($1),pg_temp.day(40))
$$;
create function pg_temp.ev(text) returns uuid language sql stable as $$
 select id from public.loan_lifecycle_events where idempotency_key=$1
$$;
create function pg_temp.undo(text,text,text,text default null) returns jsonb language sql as $$
 select public.undo_loan_history(pg_temp.loan($1),case when $2='reduce' then 'restructure' else 'event' end,
  case when $2='reduce' then (select id from public.loan_principal_restructures where idempotency_key='reduce')
  else pg_temp.ev($2) end,'Correction',md5($3)::uuid,$4)
$$;
create temp table baseline as select tag, pg_temp.calc(tag) as calc,
  public.get_loan_schedule_summary(id,pg_temp.day(40)) as schedule from sample;
create temp table quotes(tag text primary key, value jsonb);

select public.record_lifecycle_event_v4(pg_temp.loan('rate'),'RATE_CHANGE',pg_temp.day(12),'rate',6,null,true);
select throws_ok($$select public.record_lifecycle_event_v4(pg_temp.loan('rate'),'RATE_CHANGE',pg_temp.day(12),'conflict',6)$$,
  '23505','HISTORY_DATE_CONFLICT','clean business conflict');
insert into quotes values ('rate',pg_temp.undo('rate','rate','k1'));
select is((select value->>'interestBefore' from quotes where tag='rate'),'70000','rate before reversal');
select is((select value->>'interestAfter' from quotes where tag='rate'),'41000','quote restores initial rate');
select is((select value->>'reset' from quotes where tag='rate'),'true','quote includes reset');
select is((select count(*) from public.loan_lifecycle_event_reversals),0::bigint,'quote leaves no reversal');
select is(pg_temp.calc('rate')->>'interestBalanceVnd','70000','quote does not change balance');
select throws_ok($$select pg_temp.undo('state','rate','other')$$,'P0002',null,'target must belong to loan');
select throws_ok($$select public.reverse_lifecycle_event(pg_temp.ev('rate'),E' \n ','bad')$$,'22023',null,'reason required');
select throws_ok($$select pg_temp.undo('rate','rate','k1',repeat('0',64))$$,'40001',null,'reject wrong token');
select is(pg_temp.undo('rate','rate','k1',value->>'token')->>'confirmed','true','confirm reset') from quotes where tag='rate';
select is(pg_temp.undo('rate','rate','k1',value->>'token')->>'confirmed','true','retry same confirmation') from quotes where tag='rate';
select throws_ok($$select public.reverse_lifecycle_event(pg_temp.ev('rate'),'other',md5('k1')::uuid::text)$$,'23505',null,'different reason not replayed');
select throws_ok($$select public.reverse_lifecycle_event(pg_temp.ev('rate'),'x','other')$$,'23514','EVENT_NOT_ACTIVE','cannot undo twice');
select is(pg_temp.calc(tag),calc,'periods and balances equal original') from baseline where tag='rate';
select is(public.get_loan_schedule_summary(pg_temp.loan(tag),pg_temp.day(40)),schedule,'cycle anchor restored') from baseline where tag='rate';
select is((select count(*) from public.loan_interest_cycle_resets where loan_id=pg_temp.loan('rate')),1::bigint,'original reset retained');
select is(public.record_lifecycle_event_v4(pg_temp.loan('rate'),'RATE_CHANGE',pg_temp.day(12),'rate',6,null,true),
 pg_temp.ev('rate'),'retry original key cannot bring back an event');
select lives_ok($$select public.record_lifecycle_event_v4(pg_temp.loan('rate'),'RATE_CHANGE',pg_temp.day(12),'new',9,null,true)$$,'same day rate and reset can be reentered');
select is(pg_temp.calc('rate')->>'interestBalanceVnd','99000','only replacement affects accrual');

select public.record_lifecycle_event_v4(pg_temp.loan('state'),'BAD_DEBT_START',pg_temp.day(10),'pause');
select public.record_lifecycle_event_v4(pg_temp.loan('state'),'INTEREST_RESUME',pg_temp.day(20),'resume');
select throws_ok($$select public.reverse_lifecycle_event(pg_temp.ev('pause'),'x','p')$$,'23514','UNDO_LATER_STATE_FIRST','no orphan resume');
select public.reverse_lifecycle_event(pg_temp.ev('resume'),'x','r');
select is((select status::text from public.loans where id=pg_temp.loan('state')),'BAD_DEBT','rebuild restores pause');
select public.reverse_lifecycle_event(pg_temp.ev('pause'),'x','p');
select is(pg_temp.calc(tag),calc,'undoing pair restores full JSON') from baseline where tag='state';
select is((select status::text from public.loans where id=pg_temp.loan('state')),'ACTIVE','loan status rebuilt');
select lives_ok($$select public.record_lifecycle_event_v4(pg_temp.loan('state'),'BAD_DEBT_START',pg_temp.day(10),'pause2')$$,'state date released');

select public.record_lifecycle_event_v4(pg_temp.loan('closed'),'RATE_CHANGE',pg_temp.day(5),'closed',3);
select public.settle_loan(pg_temp.loan('closed'),pg_temp.day(30),'close');
select throws_ok($$select public.reverse_lifecycle_event(pg_temp.ev('closed'),'x','blocked')$$,'23514','UNDO_SETTLEMENT_FIRST','settled loan blocked');

select public.record_lifecycle_event_v4(pg_temp.loan('stale'),'RATE_CHANGE',pg_temp.day(3),'stale',3);
insert into quotes values('stale',pg_temp.undo('stale','stale','k2'));
select public.record_lifecycle_event_v4(pg_temp.loan('stale'),'RATE_CHANGE',pg_temp.day(20),'later',4);
select throws_ok($$select pg_temp.undo('stale','stale','k2',value->>'token') from quotes where tag='stale'$$,
  '40001','STALE_PREVIEW','stale preview cannot commit');
select is((select count(*) from public.loan_lifecycle_event_reversals where loan_id=pg_temp.loan('stale')),0::bigint,'stale confirm rolled back');

select public.record_lifecycle_event_v4(pg_temp.loan('principal'),'RATE_CHANGE',pg_temp.day(1),'prior',3);
select public.restructure_loan_principal(pg_temp.loan('principal'),pg_temp.day(10),250000,1000000,10000,'reduce');
select throws_ok($$select public.reverse_lifecycle_event(pg_temp.ev('prior'),'x','before')$$,'23514','UNDO_RESTRUCTURE_FIRST','protect later closed period');
select public.record_lifecycle_event_v4(pg_temp.loan('principal'),'RATE_CHANGE',pg_temp.day(12),'after',3);
select throws_ok($$select pg_temp.undo('principal','reduce','k3')$$,'23514',null,'later change blocks principal reversal');
select public.reverse_lifecycle_event(pg_temp.ev('after'),'x','after-undo');
insert into quotes values ('principal',pg_temp.undo('principal','reduce','k3'));
select is(value->>'principalAfter','1000000','principal quote restores balance') from quotes where tag='principal';
select is(value->>'interestAfter','41000','principal quote restores interest') from quotes where tag='principal';
select is(pg_temp.calc('principal')->>'principalOutstandingVnd','750000','principal preview rolls back');
select is(pg_temp.undo('principal','reduce','k3',value->>'token')->>'confirmed','true','confirm principal') from quotes where tag='principal';
select is(pg_temp.undo('principal','reduce','k3',value->>'token')->>'confirmed','true','retry principal') from quotes where tag='principal';
select is((select count(*) from public.transactions where loan_id=pg_temp.loan('principal') and type='REVERSAL'),2::bigint,'one reversal for each component');
select public.reverse_lifecycle_event(pg_temp.ev('prior'),'x','before');
select is(pg_temp.calc(tag),calc,'undo reduction restores complete calculation') from baseline where tag='principal';
select lives_ok($$select public.restructure_loan_principal(pg_temp.loan('principal'),pg_temp.day(10),100000,1000000,10000,'redo')$$,'can correct principal same day');

reset role;
select is((select calculated_status::text from private.dashboard_loan_state_at(pg_temp.loan('state'),pg_temp.day(40))),
  'BAD_DEBT','dashboard reflects replacement pause');
select is((select calculated_status::text from private.loan_listing_facts(pg_temp.day(40)) where loan_id=pg_temp.loan('state')),
  'BAD_DEBT','listing reflects replacement pause');
select is((select count(*) from private.effective_cycle_resets where loan_id=pg_temp.loan('rate')),1::bigint,
  'only replacement cycle is effective');
select is((select count(*) from private.effective_lifecycle_events where loan_id=pg_temp.loan('rate')),1::bigint,
  'effective history has no duplicate date');
select ok(not exists(select from public.interest_periods where loan_id=pg_temp.loan('state') and closing_interest_balance_vnd>11000),
  'rebuilt periods respect replacement pause');
select is((select count(*) from private.loan_history_slots where released_by is not null),7::bigint,
  'five events plus linked reset and one reduction released');
select set_config('request.jwt.claim.sub','',true);
grant select on sample to service_role;
set local role service_role;
select is((select count(*) from jsonb_array_elements(public.get_google_sync_snapshot()#>'{tables,lifecycleEvents}') row
  where row->>'loan_id'=pg_temp.loan('rate')::text),1::bigint,'sync exports only replacement rate');
select is((select count(*) from jsonb_array_elements(public.get_google_sync_snapshot()#>'{tables,interestCycleResets}') row
  where row->>'loan_id'=pg_temp.loan('rate')::text),1::bigint,'sync exports only replacement cycle');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','20000000-0000-4000-8000-000000000139',true);
select throws_ok($$select pg_temp.undo('rate','new','viewer')$$,'42501',null,'viewer cannot preview');
select throws_ok($$select pg_temp.undo('rate','new','viewer',repeat('0',64))$$,'42501',null,'viewer cannot confirm');
select throws_ok($$select public.reverse_lifecycle_event(pg_temp.ev('new'),'x','viewer')$$,'42501',null,'viewer cannot reverse');
select throws_ok($$select public.reverse_principal_restructure(null,pg_temp.day(40),'x','viewer')$$,'42501',null,'viewer cannot reverse principal');
select throws_ok($$insert into public.loan_lifecycle_event_reversals default values$$,'42501',null,'no direct writes');
select throws_ok($$select * from private.loan_history_slots$$,'42501',null,'cannot see internal uniqueness keys');
reset role;
select is((select count(*) from public.audit_logs where table_name='loan_lifecycle_event_reversals'),5::bigint,'one audit per confirmed event reversal');
select throws_ok($$delete from public.loan_lifecycle_event_reversals$$,'55000',null,'immutable even for owner');
select throws_ok($$update public.loan_lifecycle_event_reversals set reason='x'$$,'55000',null,'cannot update reason');
select * from finish();
rollback;
