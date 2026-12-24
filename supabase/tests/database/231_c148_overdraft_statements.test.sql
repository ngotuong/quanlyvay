begin;
create extension if not exists pgtap with schema extensions;
select plan(104);
insert into auth.users(id,email) values
 ('00000000-0000-4000-8000-000000000147','owner148@example.test'),
 ('00000000-0000-4000-8000-000000000148','editor148@example.test'),
 ('00000000-0000-4000-8000-000000000149','viewer148@example.test');
insert into public.profiles(user_id,username,display_name,role,is_active,must_change_password) values
 ('00000000-0000-4000-8000-000000000147','owner148','Owner','OWNER',true,false),
 ('00000000-0000-4000-8000-000000000148','editor148','Editor','EDITOR',true,false),
 ('00000000-0000-4000-8000-000000000149','viewer148','Viewer','VIEWER',true,false);
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000147',true);
select public.create_counterparty('Ngân hàng mẫu C148',null);
create function pg_temp.key(n int) returns uuid language sql immutable as $$
  select ('10000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
$$;
create function pg_temp.open_od(n int,product text,lim numeric,rate numeric,basis int,grace int)
returns uuid language sql as $$
  select public.record_overdraft(pg_temp.key(n),'OPEN','2024-02-01',null,lim,rate,
    (select id from public.counterparties where name='Ngân hàng mẫu C148'),product,basis,grace)
$$;
create function pg_temp.post(n int,fid int,kind text,d date,amt numeric default null,
  rate numeric default null,target int default null)
returns uuid language sql as $$
  select public.record_overdraft(pg_temp.key(n),kind,d,pg_temp.key(fid),amt,rate,
    p_reversal_of=>pg_temp.key(target),p_note=>'Test C148')
$$;
create function pg_temp.snap(fid int,d date,start_on date default '2024-02-01')
returns jsonb language sql as $$
  select item from jsonb_array_elements(public.read_overdrafts(start_on,d)->'facilities') item
  where item->>'id'=pg_temp.key(fid)::text
$$;
select pg_temp.open_od(1,'SHOPCASH',10000000,18.25,365,7);
select pg_temp.open_od(2,'MYCASH',5000000,27,360,0);
select pg_temp.post(3,1,'DRAW','2024-02-02',6000000);
select public.record_overdraft_statement(pg_temp.key(4),pg_temp.key(1),'CONFIG','2024-02-01',p_notice_day=>31);
select public.record_overdraft_statement(pg_temp.key(5),pg_temp.key(1),'STATEMENT','2024-02-02',
  p_through=>'2024-03-03',p_notice_month=>'2024-02-01');
create function pg_temp.line(n int,k text,d date,amt numeric,ref text,f int default 1,s int default 5)
returns uuid language sql as $$
  select public.record_overdraft_statement(pg_temp.key(n),pg_temp.key(f),k,d,pg_temp.key(s),p_amount_vnd=>amt,p_bank_ref=>ref)
$$;
create function pg_temp.snapshot(d date default '2024-03-08') returns jsonb language sql as $$
  select public.read_overdraft_statements(pg_temp.key(1),d)#>'{statements,0}'
$$;
create function pg_temp.undo(n int,target int,d date,s int default 5)
returns uuid language sql as $$
  select public.record_overdraft_statement(pg_temp.key(n),pg_temp.key(1),'REVERSE',d,pg_temp.key(s),
    p_reversal_of=>pg_temp.key(target),p_reason=>'Correction')
$$;
select is(pg_temp.snapshot()->>'plannedNotice','2024-02-29','leap year notice capped at last day');
select is(pg_temp.snapshot()->>'actualNotice',null::text,'posting is not evidence of notice');
select is(pg_temp.snapshot()->>'dueOn',null::text,'due date unknown');
select is(pg_temp.snapshot()->>'remindOn',null::text,'no implied reminder');
select is(pg_temp.snapshot()->>'bankComparison','UNKNOWN','no assumption of reconciliation');
select is(pg_temp.snapshot()->>'postedMinusBankVnd',null::text,'unknown bank total is not zero');
select is(pg_temp.snapshot()->>'estimatedVnd','72000','grace and day basis across month boundary');
select is(pg_temp.snapshot('2024-02-09')->>'estimatedVnd','3000','partial period stops at report day');
select is(pg_temp.snapshot()->>'postedVnd','0','estimate not posted');
select is(pg_temp.snapshot()->>'paidVnd','0','estimate not paid');
select throws_ok($$select public.record_overdraft_statement(pg_temp.key(10),pg_temp.key(1),'STATEMENT','2024-03-03',
  p_through=>'2024-03-21',p_notice_month=>'2024-03-01')$$,'23514',null,'overlap rejected');
select throws_ok($$select public.record_overdraft_statement(pg_temp.key(10),pg_temp.key(1),'CONFIG','2024-03-01',
  p_notice_day=>32)$$,'22023',null,'invalid notice day');
select throws_ok($$select public.record_overdraft_statement(pg_temp.key(10),pg_temp.key(2),'STATEMENT','2024-03-01',
  p_through=>'2024-03-10',p_notice_month=>'2024-03-01')$$,'23514',null,'calendar not shared');
select public.record_overdraft_statement(pg_temp.key(10),pg_temp.key(2),'CONFIG','2024-02-01',p_notice_day=>12);
select public.record_overdraft_statement(pg_temp.key(11),pg_temp.key(2),'STATEMENT','2024-03-01',
  p_through=>'2024-03-10',p_notice_month=>'2024-03-01');
select is(public.read_overdraft_statements(pg_temp.key(2),'2024-03-20')#>>'{statements,0,plannedNotice}','2024-03-12','independent calendar');
select throws_ok($$select pg_temp.line(12,'MONTH_END','2024-03-10',400,'x',2,11)$$,'23514',null,'no draw on unused facility');
select throws_ok($$select pg_temp.line(12,'MONTH_END','2024-03-10',400,'x',2,5)$$,'23514',null,'foreign statement');
select throws_ok($$select pg_temp.line(12,'PAYMENT','2024-03-10',1,'x')$$,'23514',null,'no payment against estimate');
select throws_ok($$select pg_temp.line(12,'MONTH_END','2024-03-01',1.1,'x')$$,'22023',null,'no fractional VND');
select throws_ok($$select pg_temp.line(12,'MONTH_END','2024-03-01','NaN','x')$$,'22023',null,'NaN rejected');
select throws_ok($$select pg_temp.line(12,'MONTH_END','2024-03-01',10,' ')$$,'22023',null,'line reference required');
select throws_ok($$select pg_temp.line(12,'MONTH_END',current_date+2,10,'z')$$,'22023',null,'no future postings');
select throws_ok($$select public.record_overdraft_statement(pg_temp.key(12),pg_temp.key(1),'SCHEDULE','2024-03-04',pg_temp.key(5),
 p_reminder=>'2024-03-04')$$,'22023',null,'reminder needs explicit due date');
select throws_ok($$select public.record_overdraft_statement(pg_temp.key(12),pg_temp.key(1),'SCHEDULE','2024-03-04',pg_temp.key(5),
 p_due=>'2024-03-05',p_reminder=>'2024-03-06')$$,'22023',null,'reminder cannot follow due date');
select throws_ok($$select public.record_overdraft_statement(pg_temp.key(12),pg_temp.key(1),'SCHEDULE','2024-03-04',pg_temp.key(5),
 p_actual_notice=>'2024-03-04',p_due=>'2024-03-03')$$,'22007',null,'due date cannot precede actual notice');
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000149',true);
select is(pg_temp.snapshot()->>'estimatedVnd','72000','viewer can read');
select throws_ok($$select pg_temp.line(12,'MONTH_END','2024-03-01',12,'Z')$$,'42501',null,'viewer cannot write');
reset role;
select ok((select relrowsecurity from pg_class where oid='private.overdraft_statement_entries'::regclass),'RLS');
select ok(not has_table_privilege('authenticated','private.overdraft_statement_entries','SELECT,INSERT,UPDATE,DELETE'),'no direct access');
select ok(not has_function_privilege('anon','public.read_overdraft_statements(uuid,date)','execute'),'no anonymous read');
select ok(not has_function_privilege('anon',(select oid from pg_proc where proname='record_overdraft_statement' and pronamespace='public'::regnamespace),'execute'),'no anonymous write');
select ok(not has_function_privilege('authenticated','private.sync_od_statement(uuid,date,boolean)','execute'),'no direct sync');
select throws_ok($$delete from private.overdraft_statement_entries where id=pg_temp.key(5)$$,'55000',null,'no delete');
select throws_ok($$update private.overdraft_statement_entries set notice_day=10 where id=pg_temp.key(4)$$,'55000',null,'no update');
update public.profiles set is_active=false where username='viewer148';
set local role authenticated;
select throws_ok($$select pg_temp.snapshot()$$,'42501',null,'disabled user denied');
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000148',true);
select is(pg_temp.line(6,'MONTH_END','2024-03-01',63001,'a'),pg_temp.key(6),'editor posts first part');
select is(pg_temp.line(6,'MONTH_END','2024-03-01',63001,'a'),pg_temp.key(6),'retry idempotent');
select throws_ok($$select pg_temp.line(6,'MONTH_END','2024-03-01',63002,'a')$$,'23505',null,'changed retry');
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000147',true);
select throws_ok($$select pg_temp.line(6,'MONTH_END','2024-03-01',63001,'a')$$,'23505',null,'key bound to actor');
select throws_ok($$select pg_temp.line(12,'REMAINDER','2024-03-04',63001,' A ')$$,'23505',null,'duplicate bank line across types');
select pg_temp.line(7,'REMAINDER','2024-03-04',9000,'b');
select is(pg_temp.snapshot('2024-03-03')->>'postedVnd','63001','only lines posted by report date');
select is(pg_temp.snapshot()->>'postedVnd','72001','sum of two posted amounts');
select is(pg_temp.snapshot()->>'postedMinusEstimateVnd','1','one dong difference');
select is(pg_temp.snapshot()->>'monthEndVnd','63001','separate month end');
select is(pg_temp.snapshot()->>'remainderVnd','9000','separate remainder');
select is(pg_temp.snapshot()->>'paidVnd','0','debit posting is not payment');
select throws_ok($$select pg_temp.post(81,1,'REVERSE','2024-02-02',null,null,3)$$,'23514',null,'cannot remove only draw behind charge');
select throws_ok($$select pg_temp.undo(81,5,'2024-02-02')$$,'23514',null,'cannot orphan lines');
reset role;
select is(public.generate_due_notifications('2024-03-08'),0,'no automatic deadline or implied reminder');
insert into public.push_subscriptions(user_id,endpoint,p256dh,auth_secret)
select user_id,'https://push.example.test/' || username,'fake-key','fake-secret' from public.profiles where is_active;
set local role authenticated;
select public.record_overdraft_statement(pg_temp.key(8),pg_temp.key(1),'SCHEDULE','2024-03-04',pg_temp.key(5),
 p_actual_notice=>'2024-03-04',p_due=>'2024-03-10',p_reminder=>'2024-03-08',p_bank_total=>72002);
select is(pg_temp.snapshot()->>'actualNotice','2024-03-04','actual date overrides plan');
select is(pg_temp.snapshot()->>'dueOn','2024-03-10','Sunday retained as supplied');
select is(pg_temp.snapshot()->>'bankComparison','MISMATCH','flag one dong discrepancy');
select is(pg_temp.snapshot()->>'postedMinusBankVnd','-1','signed mismatch to notice');
select is(pg_temp.snapshot()->>'unpaidVnd','72001','notice not added again');
select public.record_overdraft_statement(pg_temp.key(9),pg_temp.key(1),'SCHEDULE','2024-03-05',pg_temp.key(5),
 p_actual_notice=>'2024-03-04',p_due=>'2024-03-10',p_reminder=>'2024-03-08',p_bank_total=>72001);
select is(pg_temp.snapshot()->>'bankComparison','MATCH','exact match independent of payment');
select is(pg_temp.snapshot()->>'postedMinusBankVnd','0','exact notice reconciliation');
select is(pg_temp.snapshot('2024-03-04')->>'postedMinusBankVnd','-1','as-of before second schedule');
reset role;
select is(public.generate_due_notifications('2024-03-07'),0,'too early');
select is(public.generate_due_notifications('2024-03-08'),2,'one early reminder per active profile');
select is(public.generate_due_notifications('2024-03-08'),0,'hourly retry');
select ok((select bool_and(body like '%72.001%' and body like '%10/03/2024%' and loan_id is null) from public.notifications where superseded_at is null),'real remaining posted balance and due date');
set local role service_role;
create temp table claimed as select * from public.claim_push_deliveries(10);
select is((select count(*) from claimed where notification_type='OVERDRAFT_INTEREST' and unread_count=1),2::bigint,'two valid leases with one badge each');
reset role;
set local role authenticated;
select is(public.mark_notifications_read(null),1,'only own card marked read');
reset role;
select is(public.generate_due_notifications('2024-03-09'),0,'same reminder stage stays silent');
select is((select count(*) from public.notifications where read_at is not null),1::bigint,'read state retained');
select is(public.generate_due_notifications('2024-03-10'),2,'due date transition');
select is(public.generate_due_notifications('2024-03-11'),2,'overdue transition');
select is(public.generate_due_notifications('2024-03-12'),0,'overdue stage not sent daily');
select is((select count(*) from public.notifications where superseded_at is null),2::bigint,'one card per user throughout');
select is((select count(*) from claimed where public.current_push_unread_count(delivery_id) is not null),0::bigint,'obsolete leases cancelled');
set local role authenticated;
select throws_ok($$select pg_temp.line(12,'AUTO_PAYMENT','2024-03-02',72001,'C')$$,'23514',null,'backdated overpayment blocked');
select pg_temp.line(12,'AUTO_PAYMENT','2024-03-12',30000,'C');
select is(pg_temp.snapshot('2024-03-12')->>'unpaidVnd','42001','partial debit');
select is(pg_temp.snapshot('2024-03-12')->>'overdue','true','unpaid after explicit due date');
select throws_ok($$select pg_temp.line(13,'PAYMENT','2024-03-12',30000,'c')$$,'23505',null,'manual payment cannot duplicate automatic debit');
select throws_ok($$select pg_temp.line(13,'AUTO_PAYMENT','2024-03-13',42002,'d')$$,'23514',null,'one dong overpayment rejected');
select throws_ok($$select pg_temp.undo(13,6,'2024-03-01')$$,'23514',null,'cannot cancel paid charge');
reset role;
select ok((select bool_and(body like '%42.001%') from public.notifications where superseded_at is null),'partial payment refreshes amount');
set local role service_role;
create temp table refreshed as select * from public.claim_push_deliveries(10);
reset role;
set local role authenticated;
select pg_temp.line(13,'PAYMENT','2024-03-13',42001,'D');
select is(pg_temp.snapshot('2024-03-13')->>'paidVnd','72001','cash payments sum exactly once');
select is(pg_temp.snapshot('2024-03-13')->>'unpaidVnd','0','paid in full');
select is(pg_temp.snapshot('2024-03-13')->>'overdue','false','settled not overdue');
select is(pg_temp.snap(1,'2024-03-13')->>'outstandingVnd','6000000','interest payments leave principal intact');
select is(public.list_counterparties_with_financials('2024-03-13')#>>'{0,interestPaidVnd}','72001','counterparty paid once');
create temp table dashboard148 as select public.get_management_dashboard_bundle_v5(
  '2024-03-12','2024-03-13','2024-03-01','2024-03-11','2024-02-01','2024-02-29','2024-03-01','2024-03-31','2024-03-13'
) d;
select is((select d#>>'{dashboard,interestPaidVnd}' from dashboard148),'72001','payments on cash date');
select is((select d#>>'{dashboard,cashProfitVnd}' from dashboard148),'-72001','cash profit');
select is((select d#>>'{dashboard,cashFlow,0,outflowVnd}' from dashboard148),'72001','cash flow');
select is((select d#>>'{dashboard,borrowingAccruedVnd}' from dashboard148),'0','no duplicate accrual at payment');
select is((select d#>>'{previousDashboard,borrowingAccruedVnd}' from dashboard148),'72001','bank posting date used for accrual');
select is((select d#>>'{previousDashboard,interestPaidVnd}' from dashboard148),'0','previous period no payments');
select is(public.get_management_dashboard_bundle_v4('2024-03-01','2024-03-13','2024-02-01','2024-02-29','2024-02-01','2024-02-29')#>>'{dashboard,interestPaidVnd}','72001','v4 fallback');
select is(public.get_management_dashboard_bundle_v2('2024-03-01','2024-03-13','2024-02-01','2024-02-29')#>>'{dashboard,interestPaidVnd}','72001','v2 fallback');
reset role;
select is((select count(*) from public.notifications where superseded_at is null),0::bigint,'full payment closes reminders immediately');
select is((select count(*) from refreshed),2::bigint,'both refreshed deliveries were leased');
select is((select count(*) from refreshed where public.current_push_unread_count(delivery_id) is not null),0::bigint,'paid delivery cannot be sent');
select is(public.generate_due_notifications((now() at time zone 'Asia/Ho_Chi_Minh')::date),0,'no revival after payment');
set local role authenticated;
select pg_temp.undo(14,13,'2024-03-13');
select is(pg_temp.snapshot('2024-03-13')->>'unpaidVnd','42001','undo payment reopens obligation');
select throws_ok($$select pg_temp.undo(15,13,'2024-03-13')$$,'23514',null,'no double reversal');
select is(public.get_management_dashboard('2024-03-01','2024-03-31')->>'interestPaidVnd','30000','reversed payment removed from reporting');
reset role;
select is(public.generate_due_notifications((now() at time zone 'Asia/Ho_Chi_Minh')::date),2,'scheduler reopens after correction');
set local role authenticated;
select public.record_overdraft_statement(pg_temp.key(15),pg_temp.key(1),'SCHEDULE','2024-03-14',pg_temp.key(5),
 p_actual_notice=>'2024-03-04',p_due=>'2024-03-10',p_bank_total=>72001);
reset role;
select is((select count(*) from public.notifications where superseded_at is null),0::bigint,'turning reminders off archives active cards');
set local role authenticated;
select public.record_overdraft_statement(pg_temp.key(16),pg_temp.key(1),'STATEMENT','2025-02-01',
 p_through=>'2025-02-28',p_notice_month=>'2025-02-01');
select is(pg_temp.snapshot('2025-02-28')->>'plannedNotice','2025-02-28','short month non-leap year');
select is(pg_temp.snapshot('2025-02-28')->>'dueOn',null::text,'no inferred due date for next period');
select public.record_overdraft_statement(pg_temp.key(17),pg_temp.key(1),'SCHEDULE','2025-02-01',pg_temp.key(16),
 p_actual_notice=>'2025-02-28',p_bank_total=>12345);
select is(pg_temp.snapshot('2025-02-27')->>'bankTotalVnd',null::text,'future notice total not visible in earlier report');
select is(pg_temp.snapshot('2025-02-28')->>'bankTotalVnd','12345','bank amount visible on actual date');
select is(pg_temp.snapshot('2025-02-28')->>'unpaidVnd','0','notice alone creates no posted debt');
reset role;
select is((select count(*) from public.audit_logs where table_name='overdraft_statement_entries'),
 (select count(*) from private.overdraft_statement_entries),'one audit per statement entry');
select * from finish();
rollback;
