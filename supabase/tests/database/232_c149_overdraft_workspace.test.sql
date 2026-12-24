begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
insert into auth.users(id,email) values
 ('00000000-0000-4000-8000-000000000147','owner149@example.test'),
 ('00000000-0000-4000-8000-000000000148','editor149@example.test'),
 ('00000000-0000-4000-8000-000000000149','viewer149@example.test');
insert into public.profiles(user_id,username,display_name,role,is_active,must_change_password) values
 ('00000000-0000-4000-8000-000000000147','owner148','Owner','OWNER',true,false),
 ('00000000-0000-4000-8000-000000000148','editor148','Editor','EDITOR',true,false),
 ('00000000-0000-4000-8000-000000000149','viewer148','Viewer','VIEWER',true,false);
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000147',true);
select public.create_counterparty('Ngân hàng mẫu C149',null);
create function pg_temp.key(n int) returns uuid language sql immutable as $$
  select ('10000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
$$;
select ok(not has_function_privilege('anon','public.overdraft_workspace(uuid,uuid)','execute'),'anon cannot read');
select ok(not has_function_privilege('anon','public.post_overdraft_ui(uuid,uuid,text,jsonb)','execute'),'anon cannot post');
select is(public.overdraft_workspace()->>'openVersion','0','no accounts yet');

create function pg_temp.send(n int,f int,v text,p jsonb) returns uuid language sql as $$
 select public.post_overdraft_ui(pg_temp.key(n),case when f is not null then pg_temp.key(f) end,v,p)
$$;
create function pg_temp.open_account(n int, v text) returns uuid language sql as $$
 select pg_temp.send(n,null,v,jsonb_build_object('kind','OPEN','day','2024-02-01','product','SHOPCASH',
    'bank',(select id from public.counterparties where name='Ngân hàng mẫu C149'),
    'amount','5000000','rate','12.5','basis','365','grace','3'))
$$;
select is(pg_temp.open_account(1,'0'),pg_temp.key(1),'open via validated UI');
select is(pg_temp.open_account(1,'0'),pg_temp.key(1),'retry with stale version');
select throws_ok($$select pg_temp.open_account(2,'0')$$,'PT409',null,'stale open');
select throws_ok($$select pg_temp.open_account(2,'1')$$,'23505',null,'duplicate open');
select is(public.overdraft_workspace()->>'outstandingVnd','0','limit is not debt');
select is(pg_temp.send(3,1,'1:0','{"kind":"DRAW","day":"2024-02-02","amount":"2000000"}'),pg_temp.key(3),'draw');
select throws_ok($$select pg_temp.send(3,1,'1:0','{"kind":"DRAW","day":"2024-02-02","amount":"2000001"}')$$,'23505',null,'changed retry');
select throws_ok($$select pg_temp.send(4,1,'1:0','{"kind":"CONFIG","day":"2024-02-01","noticeDay":"20"}')$$,'PT409',null,'changed principal blocks config');
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000148',true);
select is(pg_temp.send(4,1,'2:0','{"kind":"CONFIG","day":"2024-02-01","noticeDay":"20"}'),pg_temp.key(4),'editor config');
select throws_ok($$select pg_temp.send(4,1,'2:1','{"kind":"DRAW","day":"2024-02-03","amount":"100"}')$$,'23505',null,'retry cannot cross journals');
select is(pg_temp.send(5,1,'2:1','{"kind":"STATEMENT","day":"2024-02-02","through":"2024-02-20","month":"2024-02-01"}'),pg_temp.key(5),'statement');
select throws_ok($$select pg_temp.send(6,1,'2:1','{"kind":"REPAY","day":"2024-02-21","amount":"5000"}')$$,'PT409',null,'changed billing blocks repayment');
select is(pg_temp.send(6,1,'2:2',jsonb_build_object('kind','MONTH_END','day','2024-02-18','amount','1200',
  'statement',pg_temp.key(5),'reference','L1')),pg_temp.key(6),'interest');
select is(pg_temp.send(6,1,'2:2',jsonb_build_object('kind','MONTH_END','day','2024-02-18','amount','1200',
  'statement',pg_temp.key(5),'reference','L1')),pg_temp.key(6),'interest retry');
select is(public.overdraft_workspace()#>>'{billing,unpaidVnd}','1200','interest once');
select is(pg_temp.send(7,1,'2:3',jsonb_build_object('kind','UNDO_LINE','day','2024-02-18','target',pg_temp.key(6),
  'statement',pg_temp.key(5),'note','Test reversal')),pg_temp.key(7),'undo line');
select is(public.overdraft_workspace()#>>'{billing,unpaidVnd}','0','interest reversed');
select is(pg_temp.send(8,1,'2:4',jsonb_build_object('kind','REVERSE','day','2024-02-02','target',pg_temp.key(3),
  'note','Test reversal')),pg_temp.key(8),'undo draw');
select is(public.overdraft_workspace()->>'outstandingVnd','0','draw reversed');
select is(public.overdraft_workspace()->>'version','3:4','two journals track reversals');
select public.create_loan_v3((select id from public.counterparties where name='Ngân hàng mẫu C149'),
 'C149 borrowing','BORROWING',1000000,'2024-02-01',null,30::smallint,1.5,0::smallint,'c149-regular',null);
create function pg_temp.compare() returns jsonb language sql as $$
 select public.overdraft_workspace(pg_temp.key(1),(select id from public.loans where name='C149 borrowing'))->'comparison'
$$;
select is(pg_temp.compare()->>'outstandingVnd','1000000','old loan outstanding');
select is(pg_temp.compare()#>>'{entries,0,kind}','DISBURSEMENT','preview history');
select throws_ok($$select pg_temp.send(9,1,'3:4','{"kind":"DRAW","day":"2024-02-01","amount":"1000000"}')$$,'23514','Possible duplicate loan','block double counting');
select is(public.overdraft_workspace()->>'version','3:4','preview never writes');
select is(public.get_management_dashboard('2024-02-01','2024-02-29')->>'activeBorrowingOutstandingVnd','1000000','loan still counted once');
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000149',true);
select is(public.overdraft_workspace()->>'version','3:4','viewer reads journals');
select is(public.overdraft_workspace()->'loans','[]'::jsonb,'viewer receives no conversion candidates');
select throws_ok($$select pg_temp.compare()$$,'42501',null,'viewer cannot compare');
select throws_ok($$select pg_temp.send(10,1,'3:4','{"kind":"DRAW","day":"2024-02-03","amount":"1000"}')$$,'42501',null,'viewer cannot post');
select * from finish();
rollback;
