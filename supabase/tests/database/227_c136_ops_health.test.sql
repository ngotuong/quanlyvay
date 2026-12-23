begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
insert into auth.users(id,email) values
 ('00000000-0000-4000-8000-000000000136','owner136@example.test'),
 ('00000000-0000-4000-8000-000000000137','editor136@example.test');
insert into public.profiles(user_id,username,display_name,role,is_active,must_change_password) values
 ('00000000-0000-4000-8000-000000000136','owner136','Owner','OWNER',true,false),
 ('00000000-0000-4000-8000-000000000137','editor136','Editor','EDITOR',true,false);
select ok((select relrowsecurity from pg_class where oid='public.ops_heartbeats'::regclass),'RLS');
select ok(not has_table_privilege(r,'public.ops_heartbeats','SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),r||' cannot access raw table')
 from unnest(array['authenticated','anon','service_role']) r;
select ok(not has_function_privilege('anon','public.get_ops_health()','execute'),'anonymous status denied');
select ok(not has_function_privilege('authenticated','public.record_ops_heartbeat(text,boolean,text)','execute'),'client writes denied');
select ok(not has_function_privilege('authenticated','public.generate_ops_alerts()','execute'),'clients cannot trigger alerts');
set local role service_role;
select throws_ok($$select public.record_ops_heartbeat('backup',false,'external details')$$,'22023',null,'free form errors refused');
select throws_ok($$select public.record_ops_heartbeat('other',true)$$,'22023',null,'unknown kind');
select throws_ok($$select public.record_ops_heartbeat('backup',true,'BACKUP_FAILED')$$,'22023',null,'contradictory success');
select public.record_ops_heartbeat(k,true) from unnest(array['backup','google_sync','notification_runner']) k;
select is(public.generate_ops_alerts(),0,'all healthy');
reset role;
create temp table before136 as select last_ok_at from public.ops_heartbeats where kind='backup';
set local role service_role;
select public.record_ops_heartbeat('backup',false,'MIRROR_FAILED');
reset role;
select is((select last_ok_at from public.ops_heartbeats where kind='backup'),(select last_ok_at from before136),'failure preserves last good backup');
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000137',true);
select throws_ok($$select public.get_ops_health()$$,'42501',null,'editor refused');
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000136',true);
select is(jsonb_array_length(public.get_ops_health()),3,'owner reads all jobs');
select is(public.get_ops_health()#>>'{0,error_code}','MIRROR_FAILED','fixed code');
select is(public.get_ops_health()#>>'{0,overdue}','true','failure flagged immediately');
select public.register_push_subscription('https://push.example.test/c136','test-key','test-secret');
reset role;
update public.push_subscriptions set created_at=now()-interval '1 second'
 where user_id='00000000-0000-4000-8000-000000000136';
set local role service_role;
select is(public.generate_ops_alerts(),1,'one alert');
select is(public.generate_ops_alerts(),0,'retry silent');
select is((select count(*) from public.claim_push_deliveries(10,6::smallint)),0::bigint,'respects owner delivery hour');
select is((select count(*) from public.claim_push_deliveries(10,7::smallint)
  where notification_type='OPS_ALERT' and loan_id is null and unread_count=1
  and endpoint='https://push.example.test/c136'),1::bigint,'one alert contributes one unread item to push badge');
select is((select count(*) from public.claim_push_deliveries(10,7::smallint)),0::bigint,'second worker cannot double claim');
reset role;
select is((select user_id from public.notifications where type='OPS_ALERT'),'00000000-0000-4000-8000-000000000136'::uuid,'owner only');
update public.ops_heartbeats set last_error_code=null,last_ok_at=now()-case kind
  when 'backup' then interval '26 hours' when 'google_sync' then interval '3 hours' else interval '2 hours' end;
select is((select count(*) from private.ops_status() where overdue),0::bigint,'exact thresholds');
update public.ops_heartbeats set last_ok_at=last_ok_at-interval '1 second';
select is((select count(*) from private.ops_status() where overdue),3::bigint,'all late by one second');
select * from finish();
rollback;
