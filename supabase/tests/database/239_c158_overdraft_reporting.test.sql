begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select ok(not has_table_privilege('authenticated','private.od_opening_names','select,insert,update,delete'),'no direct access');
select ok(not has_function_privilege('authenticated','private.od_profit_period(jsonb,date,boolean)','execute'),'no raw aggregates');
select ok(not has_function_privilege('anon','public.open_overdraft_c158(uuid,text,jsonb)','execute'),'anon cannot open');
select ok(not has_function_privilege('anon','public.overdraft_workspace_c158(uuid,uuid)','execute'),'anon cannot read');
select ok(not has_function_privilege('service_role','public.get_management_dashboard_bundle_c158(date,date,date,date,date,date,date,date,date)','execute'),'dashboard restricted');
create function pg_temp.k(i int) returns uuid language sql immutable as $$
  select ('15800000-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid
$$;
insert into auth.users(id,email) values (pg_temp.k(1),'owner158@example.test'),(pg_temp.k(2),'viewer158@example.test');
insert into public.profiles(user_id,username,display_name,role,is_active,must_change_password) values
 (pg_temp.k(1),'owner158','Owner','OWNER',true,false),
 (pg_temp.k(2),'viewer158','Reader','VIEWER',true,false);
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.k(1)::text,true);
select public.create_counterparty('Test bank 158',null);
create function pg_temp.opening(i int,v text,extra jsonb) returns uuid language sql as $$
  select public.open_overdraft_c158(pg_temp.k(i),v,jsonb_build_object(
    'kind','OPEN','product','MYCASH','day','2024-01-01','amount','1000000',
    'bank',(select id from public.counterparties where name='Test bank 158'),
    'rate','36.5','basis','365','grace','0') || extra)
$$;
create function pg_temp.bundle() returns jsonb language sql stable as $$
  select public.get_management_dashboard_bundle_c158('2024-03-01','2024-03-31','2024-02-01','2024-02-29',
    '2024-02-29','2024-02-29','2024-03-01','2024-03-31','2024-03-20')
$$;
select is(pg_temp.bundle()#>'{dashboard,profitBridge,facilities}','[]'::jsonb,'empty portfolio');
select is(pg_temp.opening(10,'0','{"nickname":"Mẫu   A"}'),pg_temp.k(10),'named first');
select is(pg_temp.opening(10,'0','{"nickname":"Mẫu A"}'),pg_temp.k(10),'normalized replay');
select throws_ok($$select pg_temp.opening(10,'0','{"nickname":"Other"}')$$,'23505',null,'changed name');
select throws_ok($$select pg_temp.opening(20,'0','{}')$$,'PT409',null,'stale book');
select throws_ok($$select pg_temp.opening(20,'1','{"nickname":"Second"}')$$,'23505',null,'missing confirmation');
select throws_ok($$select pg_temp.opening(20,'1','{"additional":"yes","nickname":" "}')$$,'22023',null,'empty name');
select throws_ok($$select pg_temp.opening(20,'1','{"additional":"yes","nickname":" mẫu a "}')$$,'23505',null,'duplicate');
select is(pg_temp.opening(20,'1','{"additional":"yes","nickname":"B","rate":"18.25"}'),pg_temp.k(20),'different terms');
select throws_ok($$select pg_temp.opening(20,'1','{"nickname":"B","rate":"18.25"}')$$,'23505',null,'changed acknowledgement');
select is(public.overdraft_workspace_c158()#>>'{facilities,0,nickname}','Mẫu A','workspace name');
select is(public.overdraft_workspace_c158()#>>'{facilities,1,number}','2','stable sibling number');
select is(public.overdraft_workspace_c158(pg_temp.k(20))->>'selected',pg_temp.k(20)::text,'selection by UUID');
select is(public.overdraft_workspace_c158()->>'outstandingVnd','0','opening no principal');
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
select pg_temp.tx(11,10,'DRAW','2024-02-28',100000);
select pg_temp.tx(12,10,'DRAW','2024-03-01',100000);
select pg_temp.tx(13,10,'REPAY','2024-03-02',200000);
select pg_temp.tx(21,20,'DRAW','2024-03-01',100000);
select pg_temp.tx(22,20,'REPAY','2024-03-02',100000);
select is(pg_temp.bundle()#>>'{dashboard,accrualProfitVnd}','-250','two separate rates');
select is(pg_temp.bundle()#>>'{dashboard,cashProfitVnd}','0','principal movements are not cash interest');
select is(public.overdraft_workspace_c158()#>>'{facilities,0,unpostedAsOfVnd}','400','unposted survives repayment');
select public.record_overdraft_statement(pg_temp.k(100),pg_temp.k(10),'CONFIG','2024-01-01',p_notice_day=>3);
select throws_ok($$select pg_temp.opening(100,'2','{"product":"SHOPCASH"}')$$,'23505',null,'cannot reuse statement request');
select public.record_overdraft_statement(pg_temp.k(101),pg_temp.k(10),'STATEMENT','2024-02-28',
  p_through=>'2024-03-03',p_notice_month=>'2024-03-01');
select pg_temp.line(102,10,101,'MONTH_END','2024-03-01',196);
select is(pg_temp.bundle()#>>'{dashboard,accrualProfitVnd}','-250','partial does not double count');
select pg_temp.line(103,10,101,'REMAINDER','2024-03-04',197);
select pg_temp.line(104,10,101,'AUTO_PAYMENT','2024-03-06',300);
create temp table results as select pg_temp.bundle() b,public.get_management_dashboard_bundle_v5(
  '2024-03-01','2024-03-31','2024-02-01','2024-02-29','2024-02-29','2024-02-29',
  '2024-03-01','2024-03-31','2024-03-20') old;
select is(b#>>'{dashboard,cashProfitVnd}','-300','payment only') from results;
select is(b#>'{dashboard,cashFlow}',old#>'{dashboard,cashFlow}','cashflow unchanged') from results;
select is(b#>>'{dashboard,accrualProfitVnd}','-246','current allocation and sibling') from results;
select is(b#>>'{previousDashboard,accrualProfitVnd}','-197','adjusted previous period') from results;
select is(b#>>'{analytics,borrowingAccruedVnd}','246','consistent chart') from results;
select ok(b#>'{dashboard,profitBridge}' @> '{"gapVnd":"54","overdraftVnd":"54","borrowingVnd":"0","lendingVnd":"0"}','gap paid minus accrued') from results;
select ok(b#>'{dashboard,profitBridge,facilities,0}' @> '{"nickname":"Mẫu A","inferred":true,"postedUnpaidAsOfVnd":"93","unpostedAsOfVnd":"0","adjustmentVnd":"-4","paidVnd":"300","postedVnd":"393"}','balances and inferred adjustment') from results;
select is(b#>>'{dashboard,profitBridge,facilities,1,unpostedAsOfVnd}','50','sibling unaffected') from results;
select pg_temp.line(105,10,101,'REVERSE','2024-03-06',104);
select is(pg_temp.bundle()#>>'{dashboard,profitBridge,gapVnd}','-246','reversed payment');
select is(pg_temp.opening(30,'2','{"product":"SHOPCASH"}'),pg_temp.k(30),'first ShopCash unnamed');
select is(pg_temp.opening(40,'3','{"product":"SHOPCASH","nickname":"B","additional":"yes"}'),pg_temp.k(40),'second ShopCash with same rate');
select set_config('request.jwt.claim.sub',pg_temp.k(2)::text,true);
select is(public.overdraft_workspace_c158()->>'openVersion','4','viewer can read');
select is(pg_temp.bundle()#>>'{dashboard,accrualProfitVnd}','-246','viewer read same results');
select throws_ok($$select pg_temp.opening(50,'4','{}')$$,'42501',null,'viewer cannot write');
select set_config('request.jwt.claim.sub',pg_temp.k(1)::text,true);
select public.create_loan_v3((select id from public.counterparties where name='Test bank 158'),
  'Regular loan','BORROWING',1000000,'2024-03-01',null,30::smallint,1.5,0::smallint,'regular-158',null);
select public.create_loan_v3((select id from public.counterparties where name='Test bank 158'),
  'Lending','LENDING',1000000,'2024-03-01',null,30::smallint,2,0::smallint,'lend-158',null);
select public.record_financial_transaction((select id from public.loans where name='Regular loan'),
  'INTEREST_PAYMENT','2024-03-21',1000,'paid-158');
select public.record_financial_transaction((select id from public.loans where name='Lending'),
  'INTEREST_PAYMENT','2024-03-21',2000,'collected-158');
select public.record_expense(null,'2024-03-19',200,'Other','expense-158');
create temp table mixed as select pg_temp.bundle()->'dashboard' d;
select is(d->>'cashProfitVnd','800','cash includes other expenses exactly once') from mixed;
select is(d#>>'{profitBridge,lendingVnd}',((d->>'lendingAccruedVnd')::numeric-2000)::text,'lending bridge') from mixed;
select is(d#>>'{profitBridge,borrowingVnd}',(1000-((d->>'borrowingAccruedVnd')::numeric-246))::text,'loan bridge excludes overdrafts') from mixed;
select is((d#>>'{profitBridge,lendingVnd}')::numeric+(d#>>'{profitBridge,borrowingVnd}')::numeric+
  (d#>>'{profitBridge,overdraftVnd}')::numeric,(d->>'accrualProfitVnd')::numeric-(d->>'cashProfitVnd')::numeric,
  'bridge ties with both loan directions and expenses') from mixed;
select * from finish();
rollback;
