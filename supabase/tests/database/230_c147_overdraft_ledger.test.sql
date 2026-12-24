begin;
create extension if not exists pgtap with schema extensions;
select plan(96);
insert into auth.users(id,email) values
 ('00000000-0000-4000-8000-000000000147','owner147@example.test'),
 ('00000000-0000-4000-8000-000000000148','editor147@example.test'),
 ('00000000-0000-4000-8000-000000000149','viewer147@example.test');
insert into public.profiles(user_id,username,display_name,role,is_active,must_change_password) values
 ('00000000-0000-4000-8000-000000000147','owner147','Owner','OWNER',true,false),
 ('00000000-0000-4000-8000-000000000148','editor147','Editor','EDITOR',true,false),
 ('00000000-0000-4000-8000-000000000149','viewer147','Viewer','VIEWER',true,false);
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000147',true);
select public.create_counterparty('Ngân hàng mẫu C147',null);
create function pg_temp.key(n int) returns uuid language sql immutable as $$
  select ('10000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.open_od(n int,product text,lim numeric,rate numeric,basis int,grace int)
returns uuid language sql as $$
  select public.record_overdraft(pg_temp.key(n),'OPEN','2024-02-01',null,lim,rate,
    (select id from public.counterparties where name='Ngân hàng mẫu C147'),product,basis,grace)
$$;
create function pg_temp.post(n int,fid int,kind text,d date,amt numeric default null,
  rate numeric default null,target int default null)
returns uuid language sql as $$
  select public.record_overdraft(pg_temp.key(n),kind,d,pg_temp.key(fid),amt,rate,
    p_reversal_of=>pg_temp.key(target),p_note=>'Test C147')
$$;
create function pg_temp.snap(fid int,d date,start_on date default '2024-02-01')
returns jsonb language sql as $$
  select item from jsonb_array_elements(public.read_overdrafts(start_on,d)->'facilities') item
  where item->>'id'=pg_temp.key(fid)::text
$$;

select is(public.read_overdrafts('2024-01-01','2024-01-31')->'facilities','[]'::jsonb,'empty ledger');
select throws_ok($$select public.read_overdrafts('2024-02-02','2024-02-01')$$,'22007',null,'invalid read window');
select throws_ok($$select pg_temp.open_od(1,'SHOPCASH',1000,15,null,0)$$,'22023',null,'basis must be explicit');
select throws_ok($$select pg_temp.open_od(1,'SHOPCASH',1000,15,365,null)$$,'22023',null,'grace must be explicit');
select throws_ok($$select pg_temp.open_od(1,'SHOPCASH',1000,15,365,-1)$$,'22023',null,'negative grace invalid');
select throws_ok($$select pg_temp.open_od(1,'SHOPCASH',0,15,365,0)$$,'22023',null,'positive limit required');
select throws_ok($$select pg_temp.open_od(1,'SHOPCASH',1000,'NaN',365,0)$$,'22023',null,'numeric NaN invalid');
select throws_ok($$select pg_temp.open_od(1,'UNKNOWN',1000,15,365,0)$$,'22023',null,'unsupported product');
select is(pg_temp.open_od(1,'SHOPCASH',10000000,18.25,365,7),pg_temp.key(1),'open with no initial draw');
select is(pg_temp.open_od(1,'SHOPCASH',10000000,18.25,365,7),pg_temp.key(1),'opening retry');
select throws_ok($$select pg_temp.open_od(1,'SHOPCASH',20000000,18.25,365,7)$$,'23505',null,'changed retry must fail');
select pg_temp.open_od(2,'MYCASH',5000000,27,360,0);
select is(public.read_overdrafts('2024-02-01','2024-02-29')->>'outstandingVnd','0','limits do not count as debt');
select is(jsonb_array_length(public.read_overdrafts('2024-02-01','2024-02-29')->'facilities'),2,'separate facilities');
select is(pg_temp.snap(2,'2024-02-29')->>'firstDrawOn',null::text,'unused facility');
select is(pg_temp.snap(2,'2024-02-29')->>'estimatedInterestVnd','0','no interest on unused limit');
select is(pg_temp.snap(2,'2024-02-29')->>'availableVnd','5000000','unused limit available');
select is(public.get_management_dashboard('2024-02-01','2024-02-29')->>'totalBorrowingExposureVnd','0','unused facilities excluded');
reset role;
select is(public.generate_due_notifications('2024-02-29'),0,'no loan reminder for unused facilities');
select is((select count(*) from public.notifications),0::bigint,'no push cards');
select ok((select relrowsecurity from pg_class where oid='private.overdraft_entries'::regclass),'RLS enabled');
select ok(not has_table_privilege('authenticated','private.overdraft_entries','SELECT,INSERT,UPDATE,DELETE'),'private ledger inaccessible');
select ok(not has_table_privilege('service_role','private.overdraft_entries','INSERT'),'service role cannot post');
select ok(not has_function_privilege('anon','public.read_overdrafts(date,date)','EXECUTE'),'anonymous cannot read');
select ok(not has_function_privilege('anon','public.record_overdraft(uuid,text,date,uuid,numeric,numeric,uuid,text,integer,integer,uuid,text)','EXECUTE'),'anonymous cannot post');
select ok(not has_function_privilege('authenticated','private.overdraft_spans(date,date)','EXECUTE'),'no direct pricing access');
select throws_ok($$update private.overdraft_entries set grace_days=1 where id=pg_temp.key(1)$$,'55000',null,'immutable even to privileged updates');
select throws_ok($$delete from private.overdraft_entries where id=pg_temp.key(1)$$,'55000',null,'immutable even to privileged deletes');
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000149',true);
select is(pg_temp.snap(1,'2024-02-02')->>'product','SHOPCASH','active viewer can read');
select throws_ok($$select pg_temp.post(3,1,'DRAW','2024-02-22',6000000)$$,'42501',null,'viewer cannot draw');
reset role;
update public.profiles set is_active=false where username='viewer147';
set local role authenticated;
select throws_ok($$select public.read_overdrafts('2024-02-01','2024-02-29')$$,'42501',null,'inactive user denied');
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000148',true);
select throws_ok($$select pg_temp.post(3,1,'DRAW','2024-02-22',1.2)$$,'22023',null,'fractional VND rejected');
select throws_ok($$select pg_temp.post(3,1,'DRAW','2024-01-31',1)$$,'23514',null,'no draw before opening');
select throws_ok($$select pg_temp.post(3,1,'DRAW',current_date+2,1)$$,'22023',null,'no future draw');
select throws_ok($$select pg_temp.post(3,1,'DRAW','2024-02-22',10000001)$$,'23514',null,'limit enforced');
select throws_ok($$select pg_temp.post(3,1,'REPAY','2024-02-22',1)$$,'23514',null,'negative debt rejected');
select is(pg_temp.post(3,1,'DRAW','2024-02-22',6000000),pg_temp.key(3),'editor draw');
select is(pg_temp.post(3,1,'DRAW','2024-02-22',6000000),pg_temp.key(3),'retry same key');
select throws_ok($$select pg_temp.post(3,1,'DRAW','2024-02-22',6000001)$$,'23505',null,'changed amount rejected');
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000147',true);
select throws_ok($$select pg_temp.post(3,1,'DRAW','2024-02-22',6000000)$$,'23505',null,'key bound to actor');
select is(pg_temp.snap(1,'2024-02-21')->>'outstandingVnd','0','future entries excluded from historical balance');
select is(pg_temp.snap(1,'2024-02-22')->>'outstandingVnd','6000000','first draw counted once');
select is(pg_temp.snap(1,'2024-02-28')->>'graceThrough','2024-02-28','first draw day included');
select is(pg_temp.snap(1,'2024-02-28')->>'estimatedInterestVnd','0','seventh day free');
select is(pg_temp.snap(1,'2024-02-29')->>'estimatedInterestVnd','3000','eighth day charged on leap day with fixed 365');
select pg_temp.post(4,1,'DRAW','2024-02-29',2000000);
select pg_temp.post(5,1,'REPAY','2024-02-29',1000000);
select is(pg_temp.snap(1,'2024-02-29')->>'estimatedInterestVnd','3500','only end-of-day principal priced');
select is(pg_temp.snap(1,'2024-02-29')->>'availableVnd','3000000','available reflects partial repayment');
select is(pg_temp.snap(1,'2024-03-01','2024-03-01')->>'estimatedInterestVnd','3500','window includes prior balance and rate');
select throws_ok($$select pg_temp.post(6,1,'CLOSE','2024-03-01')$$,'23514',null,'cannot close with outstanding principal');
select throws_ok($$select pg_temp.post(6,1,'DRAW','2024-02-26',2500000)$$,'23514',null,'backdated draw cannot hide later intraday peak');
select throws_ok($$select pg_temp.post(6,2,'REVERSE','2024-02-22',null,null,3)$$,'23514',null,'cannot reverse other facility');
select throws_ok($$select pg_temp.post(6,1,'REVERSE','2024-02-23',null,null,3)$$,'23514',null,'reversal must correct original day');
select throws_ok($$select pg_temp.post(6,1,'RATE','2024-03-01',null,-1)$$,'22023',null,'invalid annual rate');
select pg_temp.post(6,1,'RATE','2024-03-01',null,36.50);
select is(pg_temp.snap(1,'2024-03-01')->>'estimatedInterestVnd','10500','new rate applies to the selected business day');
select throws_ok($$select pg_temp.post(7,1,'RATE','2024-03-01',null,10)$$,'23514',null,'no conflicting rate');
select pg_temp.post(7,1,'REVERSE','2024-03-01',null,null,6);
select is(pg_temp.snap(1,'2024-03-01')->>'estimatedInterestVnd','7000','undo rate');
select throws_ok($$select pg_temp.post(8,1,'REVERSE','2024-03-01',null,null,6)$$,'23514',null,'no double reversal');
select throws_ok($$select pg_temp.post(8,1,'REVERSE','2024-03-01',null,null,7)$$,'23514',null,'cannot reverse a reversal');
select pg_temp.post(8,1,'REPAY','2024-03-02',7000000);
select is(pg_temp.snap(1,'2024-03-02')->>'estimatedInterestVnd','7000','no interest on zero day');
select is(pg_temp.snap(1,'2024-03-02')->>'availableVnd','10000000','fully repaid facility remains open');
select throws_ok($$select pg_temp.post(9,1,'REVERSE','2024-02-22',null,null,3)$$,'23514',null,'reversal cannot make later balance negative');
select pg_temp.post(9,1,'DRAW','2024-03-08',10000000);
select is(pg_temp.snap(1,'2024-03-08')->>'estimatedInterestVnd','12000','no renewed grace on redraw');
select is(pg_temp.snap(1,'2024-03-08')->>'chargedDays','3','no days counted while balance zero');
select throws_ok($$select pg_temp.post(10,1,'REVERSE','2024-03-02',null,null,8)$$,'23514',null,'reversing repayment would exceed limit');
select throws_ok($$select pg_temp.post(10,1,'CLOSE','2024-03-04')$$,'23514',null,'cannot backdate close before a later draw');
select pg_temp.post(10,2,'DRAW','2024-03-08',2000000);
select is(pg_temp.snap(2,'2024-03-08')->>'estimatedInterestVnd','1500','independent zero grace and 360 basis');
select is(public.read_overdrafts('2024-03-08','2024-03-08')->>'outstandingVnd','12000000','sum of used balances');
select is(public.list_counterparties_with_financials('2024-03-08')#>>'{0,borrowingOutstandingVnd}','12000000','per-bank exposure');
create temp table dashboard147 as select public.get_management_dashboard_bundle_v5(
  '2024-03-01','2024-03-08','2024-02-01','2024-02-29','2024-02-01','2024-02-29','2024-03-01','2024-03-31','2024-03-08'
) as d;
select is((select d#>>'{dashboard,totalBorrowingExposureVnd}' from dashboard147),'12000000','v5 total');
select is((select d#>>'{previousBalanceDashboard,activeBorrowingOutstandingVnd}' from dashboard147),'7000000','comparison uses balance date');
select is((select d#>>'{analytics,counterpartyExposure,0,borrowingVnd}' from dashboard147),'12000000','counterparty ranking');
select is((select d#>'{dashboard,upcoming}' from dashboard147),'[]'::jsonb,'no inferred payment date');
select is((select d#>>'{dashboard,interestPaidVnd}' from dashboard147),'0','estimated interest is not cash paid');
select is(public.get_management_dashboard_bundle_v4('2024-03-01','2024-03-08','2024-02-01','2024-02-29','2024-02-01','2024-02-29')#>>'{dashboard,activeBorrowingOutstandingVnd}','12000000','v4 fallback');
select is(public.get_management_dashboard_bundle_v2('2024-03-01','2024-03-08','2024-02-01','2024-02-29')#>>'{dashboard,activeBorrowingOutstandingVnd}','12000000','v2 fallback');
select pg_temp.post(11,2,'REVERSE','2024-03-08',null,null,10);
select is(pg_temp.snap(2,'2024-03-08')->>'firstDrawOn',null::text,'incorrect first use removed by correction');
select pg_temp.post(12,1,'REPAY','2024-03-09',10000000);
select pg_temp.post(13,1,'CLOSE','2024-03-09');
select is(pg_temp.snap(1,'2024-03-09')->>'closed','true','close after full repayment');
select is(pg_temp.snap(1,'2024-03-09')->>'availableVnd','0','no availability on closed facility');
select throws_ok($$select pg_temp.post(14,1,'DRAW','2024-03-10',1)$$,'23514',null,'closed cannot draw');
select pg_temp.post(14,1,'REVERSE','2024-03-09',null,null,13);
select is(pg_temp.snap(1,'2024-03-09')->>'closed','false','undo close');
select pg_temp.post(15,1,'DRAW','2024-03-10',1000);
select is(pg_temp.snap(1,'2024-03-10','2024-03-10')->>'estimatedInterestVnd','1','round half VND up');
select is(pg_temp.snap(1,'2024-03-11','2024-03-10')->>'estimatedInterestVnd','1','single rounding over window');
select pg_temp.post(16,1,'REPAY','2024-03-10',1000);
select is(pg_temp.snap(1,'2024-03-11','2024-03-10')->>'estimatedInterestVnd','0','same day full repayment');
select pg_temp.post(17,1,'REVERSE','2024-03-10',null,null,16);
select is(pg_temp.snap(1,'2024-03-11')->>'outstandingVnd','1000','valid repayment reversal');
select pg_temp.open_od(18,'MYCASH',9007199254740993,0.123456789,366,1);
select pg_temp.post(19,18,'DRAW','2024-03-01',9007199254740993);
select is(pg_temp.snap(18,'2024-03-03')->>'outstandingVnd','9007199254740993','principal above JS safe integer stays exact');
select is(pg_temp.snap(18,'2024-03-03')->>'estimatedInterestVnd',round(9007199254740993::numeric*0.123456789*2/36600)::text,'decimal rate and fixed 366 basis');
select public.create_loan_v3((select id from public.counterparties where name='Ngân hàng mẫu C147'),
 'C147 regular borrowing','BORROWING',1000000,'2024-02-01',null,30::smallint,1.5,0::smallint,'c147-regular',null);
select is(public.get_management_dashboard('2024-02-01','2024-02-29')->>'activeBorrowingOutstandingVnd','8000000','regular principal and overdraft added once');
select is(public.list_counterparties_with_financials('2024-02-29')#>>'{0,borrowingOutstandingVnd}','8000000','combined bank balance');
reset role;
select is((select count(*) from private.overdraft_entries),19::bigint,'only committed operations retained');
select is((select count(*) from public.audit_logs where table_name='overdraft_entries'),19::bigint,'one audit per valid operation');
select is((select count(*) from public.audit_logs where table_name='overdraft_entries' and actor_user_id='00000000-0000-4000-8000-000000000148'),1::bigint,'retry preserved original actor');
set local role authenticated;
select pg_temp.open_od(20,'MYCASH',1000000,36,360,3);
select pg_temp.post(21,20,'DRAW','2024-02-28',200000);
select pg_temp.post(22,20,'REPAY','2024-02-28',200000);
select pg_temp.post(23,20,'DRAW','2024-03-02',800000);
select is(pg_temp.snap(20,'2024-03-02')->>'graceThrough','2024-03-01','same-day repayment preserves first use across leap day');
select is(pg_temp.snap(20,'2024-03-02')->>'estimatedInterestVnd','800','redraw after grace is charged');
select pg_temp.post(24,20,'REVERSE','2024-02-28',null,null,22);
select pg_temp.post(25,20,'REVERSE','2024-02-28',null,null,21);
select is(pg_temp.snap(20,'2024-03-02')->>'firstDrawOn','2024-03-02','reversing erroneous first use shifts grace');
select is(pg_temp.snap(20,'2024-03-02')->>'estimatedInterestVnd','0','recalculation after correction');
select throws_ok($$select pg_temp.post(26,20,'REVERSE','2024-02-01',null,null,20)$$,'23514',null,'cannot cancel the opening under other entries');
select throws_ok($$select pg_temp.post(27,20,'DRAW','2024-03-03',null)$$,'22023',null,'draw requires amount');
select * from finish();
rollback;
