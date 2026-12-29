begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users(id,email) values
 ('10000000-0000-4000-8000-000000000138','owner138@example.invalid'),
 ('10000000-0000-4000-8000-000000000139','viewer138@example.invalid');
insert into public.profiles(user_id,username,display_name,role,is_active,must_change_password) values
 ('10000000-0000-4000-8000-000000000138','owner138','Owner','OWNER',true,false),
 ('10000000-0000-4000-8000-000000000139','viewer138','Viewer','VIEWER',true,false);
select ok(not has_function_privilege('anon','public.record_lifecycle_event_v4'::regproc,'execute')
          and not has_function_privilege('service_role','public.record_lifecycle_event_v4'::regproc,'execute'),
          'v4 is not executable by anon or service_role');
set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000138',true);
create temp table samples as
with party as (select public.create_counterparty('C138 synthetic',null) as id)
select tag,public.create_loan_v2(id,'C138 '||tag,'LENDING',100000000,'2024-01-01',
       case when tag='late' then 90 else null end,30::smallint,3,'138-'||tag,null) as id
from party cross join unnest(array['a','b','late','zero','old']) tag;
create function pg_temp.loan(text) returns uuid language sql stable as
  'select id from samples where tag=$1';
create function pg_temp.post(text,text,date,numeric default null) returns uuid language sql as $$
  select public.record_lifecycle_event_v4(pg_temp.loan($1),$2::public.lifecycle_event_type,$3,
    '138-'||$1||'-'||$2||'-'||$3::text,$4)
$$;
create function pg_temp.balance(text) returns text language sql stable as $$
  select public.calculate_loan(pg_temp.loan($1),'2024-04-30')->>'interestBalanceVnd'
$$;

-- FIN-01: same four events entered in chronological order and in reversed pairs.
select throws_ok($$select pg_temp.post('a','INTEREST_RESUME','2024-02-20')$$,
  '23514',null,'resume requires a pause');
select pg_temp.post('a','BAD_DEBT_START','2024-02-10');
select pg_temp.post('a','INTEREST_RESUME','2024-02-20',6);
select pg_temp.post('a','BAD_DEBT_START','2024-03-10');
select pg_temp.post('a','INTEREST_RESUME','2024-03-15');
select pg_temp.post(tag,'BAD_DEBT_START','2024-03-10') from samples where tag in ('b','late');
select pg_temp.post(tag,'INTEREST_RESUME','2024-03-15') from samples where tag in ('b','late');
select is(pg_temp.balance('b'),'11700000','initial rate applies in the absence of an explicit change');
select pg_temp.post(tag,'BAD_DEBT_START','2024-02-10') from samples where tag in ('b','late');
select pg_temp.post(tag,'INTEREST_RESUME','2024-02-20',6) from samples where tag in ('b','late');
select is(pg_temp.balance('a'),'17500000','chronological balance from the independent example');
select is(pg_temp.balance('b'),pg_temp.balance('a'),'backdated rate also applies after the later implicit resume');
select is(pg_temp.balance('late'),pg_temp.balance('a'),'overdue accrual inherits the same rate');
select is(public.calculate_loan(pg_temp.loan('b'),'2024-04-30')->'periods',
          public.calculate_loan(pg_temp.loan('a'),'2024-04-30')->'periods','all periods and segments match');
select is(public.preview_principal_restructure(pg_temp.loan('b'),'2024-04-01',10000000)->>'newPeriodInterestVnd',
          '5400000','restructure inherits the exact 6 percent per period rate');
select is(pg_temp.post('b','INTEREST_RESUME','2024-03-15'),
 (select id from public.loan_lifecycle_events where loan_id=pg_temp.loan('b') and effective_date='2024-03-15'
   and daily_rate_percent is null),'retry after backdating finds the original implicit event');
select throws_ok($$select pg_temp.post('b','INTEREST_RESUME','2024-03-15',6)$$,'23505',null,'explicit retry is different');
select throws_ok($$select public.record_lifecycle_event_v4(pg_temp.loan('b'),'INTEREST_RESUME','2024-03-15',
 '138-reset',6,null,true)$$,'23514',null,'cannot attach an explicit reset to an implicit rate');
select throws_ok($$select public.record_lifecycle_event_v4(pg_temp.loan('b'),'INTEREST_RESUME','2024-03-15',
 '138-reset',null,null,true)$$,'22023',null,'reset still requires an explicit rate');
select throws_ok($$select pg_temp.post('b','RATE_CHANGE','2024-03-22')$$,'22023',null,'rate change still requires a rate');

select pg_temp.post('zero','BAD_DEBT_START','2024-01-10');
select pg_temp.post('zero','INTEREST_RESUME','2024-01-15',0);
select pg_temp.post('zero','BAD_DEBT_START','2024-01-20');
select pg_temp.post('zero','INTEREST_RESUME','2024-01-21');
select is(pg_temp.balance('zero'),'1000000','explicit zero is inherited and never treated as missing');

select pg_temp.post('old','RATE_CHANGE','2024-01-08',6);
select pg_temp.post('old','BAD_DEBT_START','2024-01-10');
select pg_temp.post('old','INTEREST_RESUME','2024-01-16');
select pg_temp.post('old','BAD_DEBT_START','2024-01-20');
select public.record_lifecycle_event_v3(pg_temp.loan('old'),'INTEREST_RESUME','2024-01-26','138-legacy');
select is((select daily_rate_percent from public.loan_lifecycle_events where idempotency_key='138-legacy'),
          0.2::numeric,'old clients still write a snapshot even after an implicit event');
select is((select count(*) from public.transactions where loan_id in (select id from samples) and type <> 'DISBURSEMENT'),0::bigint,'no additional financial transactions');
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000139',true);
select throws_ok($$select pg_temp.post('old','INTEREST_RESUME','2024-03-12')$$,'42501',null,'viewer cannot resume');
reset role;
select ok(exists(select from public.audit_logs a join public.loan_lifecycle_events e on e.id=a.record_id
 where e.loan_id=pg_temp.loan('b') and e.event_type='INTEREST_RESUME' and e.daily_rate_percent is null
 and a.table_name='loan_lifecycle_events' and a.action='INSERT'),'implicit event is audited');
select * from finish();
rollback;
