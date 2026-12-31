begin;
create extension if not exists pgtap with schema extensions;
select plan(64);
select ok(not has_function_privilege('anon','public.read_overdraft_accrual(date,date,date)','execute'),'no anon');
select ok(not has_function_privilege('service_role','public.read_overdraft_accrual(date,date,date)','execute'),'no service role');
select ok(not has_function_privilege('authenticated','private.od_accrual_parts(date,date,date)','execute'),'no raw parts');
select ok(not has_function_privilege('authenticated','private.od_round_vnd(numeric,numeric)','execute'),'no raw helper');
select ok(not (select prosecdef from pg_proc where oid='public.read_overdraft_accrual(date,date,date)'::regprocedure),'public invoker');
select is(private.od_round_vnd(0.4999999999,1),0::numeric,'below half');
select is(private.od_round_vnd(0.5,1),1::numeric,'at half');

create function pg_temp.k(i int) returns uuid language sql immutable as $$
  select ('15700000-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid
$$;
insert into auth.users(id,email) values (pg_temp.k(1),'owner157@example.test'),(pg_temp.k(2),'viewer157@example.test');
insert into public.profiles(user_id,username,display_name,role,is_active,must_change_password) values
 (pg_temp.k(1),'owner157','Owner','OWNER',true,false),
 (pg_temp.k(2),'viewer157','Reader','VIEWER',true,false);
set local role authenticated;
select throws_ok($$select public.read_overdraft_accrual(current_date,current_date,current_date)$$,'42501',null,'missing uid');
select set_config('request.jwt.claim.sub',pg_temp.k(1)::text,true);
select public.create_counterparty('Test bank 157',null);
create function pg_temp.fac(i int,product text,rate numeric,basis int,grace int default 0)
returns uuid language sql as $$
  select public.record_overdraft(pg_temp.k(i),'OPEN','2024-01-01',null,9223372036854775807,rate,
    (select id from public.counterparties where name='Test bank 157'),product,basis,grace)
$$;
create function pg_temp.tx(i int,f int,k text,d date,v numeric) returns uuid language sql as $$
  select public.record_overdraft(pg_temp.k(i),k,d,pg_temp.k(f),
    case when k in ('DRAW','REPAY') then v end,case when k='RATE' then v end,
    p_reversal_of=>case when k='REVERSE' then pg_temp.k(v::int) end,p_note=>'Synthetic')
$$;
create function pg_temp.line(i int,f int,s int,k text,d date,v numeric) returns uuid language sql as $$
  select public.record_overdraft_statement(pg_temp.k(i),pg_temp.k(f),k,d,pg_temp.k(s),
    p_amount_vnd=>case when k<>'REVERSE' then v end,
    p_bank_ref=>case when k<>'REVERSE' then 'REF-'||i end,
    p_reversal_of=>case when k='REVERSE' then pg_temp.k(v::int) end,p_reason=>'Synthetic')
$$;
create function pg_temp.report(f int,a date,b date,cutoff date default '2024-04-30')
returns jsonb language sql stable as $$
  select item from jsonb_array_elements(public.read_overdraft_accrual(a,b,cutoff)->'facilities') item
  where item->>'id'=pg_temp.k(f)::text
$$;
create function pg_temp.cycle(f int,cutoff date default '2024-04-30')
returns jsonb language sql stable as $$
  select pg_temp.report(f,'2024-02-28','2024-03-03',cutoff)
$$;
select throws_ok($$select public.read_overdraft_accrual(null,'2024-01-01','2024-01-01')$$,'22007',null,'no null');
select throws_ok($$select public.read_overdraft_accrual('2024-01-02','2024-01-01','2024-01-01')$$,'22007',null,'reversed range');
select throws_ok($$select public.read_overdraft_accrual('2024-01-01','2024-01-02','2024-01-01')$$,'22007',null,'invalid cutoff');
select throws_ok($$select public.read_overdraft_accrual('2024-01-01','2024-01-02','infinity')$$,'22007',null,'no future');
select ok(public.read_overdraft_accrual('2024-01-01','2024-01-02','2024-01-02')
 @> '{"facilities":[],"estimatedVnd":"0","accruedVnd":"0","paidVnd":"0"}','empty book');
select pg_temp.fac(10,'MYCASH',36.5,365);
select pg_temp.fac(20,'MYCASH',18,360);
select pg_temp.fac(30,'SHOPCASH',36.6,366,2);
select pg_temp.fac(40,'SHOPCASH',12,365);
select is(pg_temp.cycle(40)->>'accruedVnd','0','unused facility');
select pg_temp.tx(11,10,'DRAW','2024-02-28',100000);
select pg_temp.tx(12,10,'DRAW','2024-03-01',100000);
select pg_temp.tx(13,10,'REPAY','2024-03-02',200000);
select pg_temp.tx(21,20,'DRAW','2024-02-28',100000);
select pg_temp.tx(22,20,'REPAY','2024-03-01',50000);
select pg_temp.tx(23,20,'RATE','2024-03-02',36);
select pg_temp.tx(31,30,'DRAW','2024-02-28',100000);
select pg_temp.tx(32,30,'REPAY','2024-02-28',100000);
select pg_temp.tx(33,30,'DRAW','2024-03-01',100000);
select pg_temp.tx(34,30,'REPAY','2024-03-02',100000);
select pg_temp.tx(35,30,'DRAW','2024-03-03',100000);
select pg_temp.tx(36,30,'REPAY','2024-03-04',100000);
select pg_temp.tx(37,30,'CLOSE','2024-03-05',null);
select ok(pg_temp.cycle(10) @> '{"accruedVnd":"400","paidVnd":"0","postedVnd":"0","unpostedAsOfVnd":"400"}','end of day, no postings');
select is(pg_temp.cycle(20)->>'accruedVnd','225','same bank and product, independent rate and repayments');
select is(pg_temp.cycle(30)->>'accruedVnd','200','same day repay starts grace once, redraw after grace, closed history');
select is(pg_temp.cycle(40)->>'accruedVnd','0','sibling ShopCash unaffected');
select is(public.read_overdraft_accrual('2024-02-28','2024-03-03','2024-03-03')->>'accruedVnd','825','sum facilities once');
select pg_temp.tx(24,20,'REVERSE','2024-03-02',23);
select is(pg_temp.cycle(20)->>'accruedVnd','175','rate reversal recalculates');
select pg_temp.tx(25,20,'REVERSE','2024-03-01',22);
select is(pg_temp.cycle(20)->>'accruedVnd','250','repayment correction recalculates');

-- A cross-month cycle has equal weights on either side of the boundary.
select public.record_overdraft_statement(pg_temp.k(100),pg_temp.k(10),'CONFIG','2024-01-01',p_notice_day=>3);
select public.record_overdraft_statement(pg_temp.k(101),pg_temp.k(10),'STATEMENT','2024-02-28',
  p_through=>'2024-03-03',p_notice_month=>'2024-03-01');
select pg_temp.line(102,10,101,'MONTH_END','2024-03-01',196);
select ok(pg_temp.cycle(10) @> '{"accruedVnd":"400","postedVnd":"196","unpostedAsOfVnd":"204","postedUnpaidAsOfVnd":"196"}','partial posting consumes estimate once');
select is(pg_temp.cycle(10)#>>'{parts,0,status}','PARTIAL','month end alone is not final');
select pg_temp.line(103,10,101,'REMAINDER','2024-03-04',197);
select pg_temp.line(103,10,101,'REMAINDER','2024-03-04',197);
select is(pg_temp.cycle(10,'2024-03-03')->>'accruedVnd','400','no future charges at earlier cutoff');
select is(pg_temp.cycle(10)#>>'{parts,0,status}','REMAINDER','last part without bank total is distinguishable');
select ok(pg_temp.cycle(10) @> '{"accruedVnd":"393","adjustmentVnd":"-7","postedVnd":"196","unpostedAsOfVnd":"0"}','postings replace estimates, retry counted once');
select is(pg_temp.report(10,'2024-02-01','2024-02-29')->>'accruedVnd','197','adjusted first share rounded half up');
select is(pg_temp.report(10,'2024-03-01','2024-03-31')->>'accruedVnd','196','residual goes to second month');
select is(pg_temp.report(10,'2024-03-04','2024-03-04')->>'accruedVnd','0','late post never charged again');
select public.record_overdraft_statement(pg_temp.k(104),pg_temp.k(10),'SCHEDULE','2024-03-05',pg_temp.k(101),
  p_actual_notice=>'2024-03-05',p_bank_total=>410);
select is(pg_temp.cycle(10)#>>'{parts,0,status}','MISMATCH','difference explicitly identified');
select is(pg_temp.cycle(10)->>'accruedVnd','400','conflict keeps estimate, no inferred bank charge');
select public.record_overdraft_statement(pg_temp.k(105),pg_temp.k(10),'SCHEDULE','2024-03-06',pg_temp.k(101),
  p_actual_notice=>'2024-03-05',p_bank_total=>393);
select is(pg_temp.cycle(10)#>>'{parts,0,status}','MATCHED','bank confirmed');
select pg_temp.line(106,10,101,'PAYMENT','2024-03-07',100);
select pg_temp.line(107,10,101,'AUTO_PAYMENT','2024-04-01',293);
select ok(pg_temp.report(10,'2024-03-01','2024-03-31','2024-03-31')
  @> '{"postedVnd":"393","accruedVnd":"196","paidVnd":"100","postedUnpaidAsOfVnd":"293"}','partial cash and payable');
select ok(pg_temp.report(10,'2024-04-01','2024-04-30')
  @> '{"postedVnd":"0","accruedVnd":"0","paidVnd":"293","postedUnpaidAsOfVnd":"0"}','payment in next period only');
select is((select sum((pg_temp.report(10,d::date,d::date)->>'accruedVnd')::numeric)
 from generate_series(timestamp '2024-02-28',timestamp '2024-03-03',interval '1 day') d),393::numeric,'all daily slices add up');
select is(pg_temp.report(10,'2024-03-02','2024-03-03')->>'accruedVnd','0','no allocation to idle days');
select pg_temp.line(108,10,101,'REVERSE','2024-04-01',107);
select is(pg_temp.report(10,'2024-04-01','2024-04-30')->>'paidVnd','0','payment reversal');
select is(pg_temp.cycle(10)->>'accruedVnd','393','cash reversal preserves cost');
select pg_temp.line(109,10,101,'REVERSE','2024-03-04',103);
select is(pg_temp.cycle(10)->>'accruedVnd','400','charge reversal returns to provisional cost');
select is(pg_temp.cycle(10)->>'postedUnpaidAsOfVnd','96','only effective entries');
select pg_temp.line(110,10,101,'REMAINDER','2024-03-04',220);
select is(pg_temp.cycle(10)->>'accruedVnd','416','charge above estimate is a floor despite notice conflict');
select public.record_overdraft_statement(pg_temp.k(111),pg_temp.k(10),'SCHEDULE','2024-03-08',pg_temp.k(101),p_bank_total=>416);
select is(pg_temp.cycle(10)->>'adjustmentVnd','16','positive adjustment');

-- Fill the gaps before, between and after statements. A bank total is not a payment.
select public.record_overdraft_statement(pg_temp.k(200),pg_temp.k(20),'CONFIG','2024-01-01',p_notice_day=>29);
select public.record_overdraft_statement(pg_temp.k(201),pg_temp.k(20),'STATEMENT','2024-02-29',
  p_through=>'2024-02-29',p_notice_month=>'2024-02-01',p_bank_total=>0);
select public.record_overdraft_statement(pg_temp.k(202),pg_temp.k(20),'STATEMENT','2024-03-02',
  p_through=>'2024-03-02',p_notice_month=>'2024-03-01',p_bank_total=>75);
select is(pg_temp.cycle(20)->>'accruedVnd','200','zero confirmed for one day only');
select is(pg_temp.cycle(20)->>'paidVnd','0','notice alone has no cash effect');
select is(jsonb_array_length(pg_temp.cycle(20)->'parts'),5,'both statements plus three gaps');
select is(pg_temp.cycle(20)#>>'{parts,3,status}','MISMATCH','notice with missing post');

-- No interest weight: never invent a draw or split a charge across idle days.
select pg_temp.tx(41,40,'DRAW','2024-02-01',100);
select pg_temp.tx(42,40,'REPAY','2024-02-01',100);
select public.record_overdraft_statement(pg_temp.k(400),pg_temp.k(40),'CONFIG','2024-01-01',p_notice_day=>5);
select public.record_overdraft_statement(pg_temp.k(401),pg_temp.k(40),'STATEMENT','2024-02-01',
  p_through=>'2024-02-29',p_notice_month=>'2024-03-01');
select pg_temp.line(402,40,401,'REMAINDER','2024-03-01',5);
select is(pg_temp.report(40,'2024-02-01','2024-02-29')->>'accruedVnd','0','zero balance February');
select is(pg_temp.report(40,'2024-03-01','2024-03-01')#>>'{parts,0,status}','NO_WEIGHT','unallocatable charge flagged');
select is(pg_temp.report(40,'2024-03-01','2024-03-01')->>'accruedVnd','5','unallocatable charge falls back to posting date');

select pg_temp.fac(50,'MYCASH',18.25,365);
select pg_temp.tx(51,50,'DRAW','2024-02-01',1000);
select is(pg_temp.report(50,'2024-02-01','2024-02-01')->>'accruedVnd','1','half dong rounded once');
select is(pg_temp.report(50,'2024-02-02','2024-02-02')->>'accruedVnd','0','no duplicated rounding');
select pg_temp.fac(60,'SHOPCASH',100,365);
select pg_temp.tx(61,60,'DRAW','2024-01-01',9223372036854775807);
select is(pg_temp.report(60,'2024-01-01','2025-12-30','2025-12-30')->>'accruedVnd',
  '18446744073709551614','no bigint overflow or JS conversion');

-- Different rates within a statement, including grace and same-day collection.
-- Rates give weights 0:1:2:2. The bank's adjustment must follow those weights.
select pg_temp.fac(70,'MYCASH',3.65,365,1);
select pg_temp.tx(71,70,'DRAW','2024-01-30',100000);
select pg_temp.tx(72,70,'RATE','2024-02-01',7.30);
select pg_temp.tx(73,70,'REPAY','2024-02-03',100000);
select public.record_overdraft_statement(pg_temp.k(700),pg_temp.k(70),'CONFIG','2024-01-01',p_notice_day=>2);
select public.record_overdraft_statement(pg_temp.k(701),pg_temp.k(70),'STATEMENT','2024-01-30',
  p_through=>'2024-02-02',p_notice_month=>'2024-02-01',p_actual_notice=>'2024-02-03',p_bank_total=>55);
select pg_temp.line(702,70,701,'MONTH_END','2024-01-31',11);
select pg_temp.line(703,70,701,'REMAINDER','2024-02-02',44);
select pg_temp.line(704,70,701,'AUTO_PAYMENT','2024-02-02',55);
select is(pg_temp.report(70,'2024-01-30','2024-01-30')->>'accruedVnd','0','grace has zero weight');
select is(pg_temp.report(70,'2024-01-30','2024-01-31')->>'accruedVnd','11','first month allocation');
select ok(pg_temp.report(70,'2024-02-01','2024-02-02')
  @> '{"estimatedVnd":"40","accruedVnd":"44","paidVnd":"55","postedVnd":"44","postedUnpaidAsOfVnd":"0"}',
  'rate change, split charges and immediate cash settlement');
select is(pg_temp.report(70,'2024-02-01','2024-02-02','2024-02-02')#>>'{parts,0,bankTotalVnd}',null::text,'future notice hidden');
select is(pg_temp.report(70,'2024-01-30','2024-01-31','2024-01-31')#>>'{parts,0,status}','PARTIAL','open cycle remains provisional');
select is(pg_temp.report(70,'2024-02-02','2024-02-02')->>'accruedVnd','22','last day included once');
select is(pg_temp.report(70,'2024-02-03','2024-02-03')->>'accruedVnd','0','following day excluded');
select is(pg_temp.report(70,'2024-01-30','2024-02-02')#>>'{parts,0,status}','MATCHED','notice now available');
select is(pg_temp.report(70,'2024-01-30','2024-02-02')->>'accruedVnd',
  (public.read_overdraft_statements(pg_temp.k(70),'2024-04-30')#>>'{statements,0,postedVnd}'),
  'full period ties to C148');

select set_config('request.jwt.claim.sub',pg_temp.k(2)::text,true);
select is(pg_temp.cycle(10)->>'accruedVnd','416','active viewer reads');
reset role;
update public.profiles set must_change_password=true where user_id=pg_temp.k(2);
set local role authenticated;
select throws_ok($$select pg_temp.cycle(10)$$,'42501',null,'forced reset blocked');
reset role;
update public.profiles set must_change_password=false,is_active=false where user_id=pg_temp.k(2);
set local role authenticated;
select throws_ok($$select pg_temp.cycle(10)$$,'42501',null,'inactive blocked');
reset role;
select * from finish();
rollback;
