begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
insert into auth.users(id,email) values
 ('10000000-0000-4000-8000-000000000140','a140@example.invalid'),
 ('20000000-0000-4000-8000-000000000140','b140@example.invalid');
insert into public.profiles(user_id,username,display_name,role,is_active,must_change_password) values
 ('10000000-0000-4000-8000-000000000140','a140','A','VIEWER',true,false),
 ('20000000-0000-4000-8000-000000000140','b140','B','EDITOR',true,false);

select ok(not has_function_privilege('anon',name::regproc,'execute'),name||' denies anonymous')
from unnest(array['public.get_badge_state','public.set_private_push','public.refresh_push_device','public.get_push_state']) name;
select ok(not has_function_privilege('authenticated',name::regproc,'execute'),name||' denies browser')
from unnest(array['private.get_push_state','public.get_push_state','private.badge_snapshot']) name;
select ok(not has_table_privilege('authenticated','public.profiles','update'),'no direct badge writes');
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000140',true);
set local role authenticated;
select is(public.get_badge_state()->>'revision','0','starts at zero');
select is(public.get_badge_state()->>'privatePush','true','discreet by default');
select is(public.set_private_push(false),false,'explicit opt out');
select is(public.get_badge_state()->>'revision','0','preference does not touch badge');
select is(public.set_private_push(true),true,'re-enable');
select is(public.refresh_push_device('https://fcm.googleapis.com/a','k','a','https://tindung.vercel.app'),null::uuid,'no implicit subscription');
select public.register_push_subscription('https://fcm.googleapis.com/a','k','a');
select public.register_push_subscription('https://fcm.googleapis.com/b','k','a');
select isnt(public.refresh_push_device('https://fcm.googleapis.com/a','k','a','https://tindung.vercel.app'),null::uuid,'bind legacy subscription');
select is(public.refresh_push_device('https://fcm.googleapis.com/a','k','a','https://another.invalid'),null::uuid,'origin mismatch');
select is(public.refresh_push_device('https://fcm.googleapis.com/c','k2','a2','https://tindung.vercel.app','https://fcm.googleapis.com/a'),
  (select id from public.push_subscriptions where endpoint='https://fcm.googleapis.com/a'),'rotation keeps row id');
select is((select count(*) from public.push_subscriptions),2::bigint,'rotation creates no duplicates');
select is(public.refresh_push_device('https://fcm.googleapis.com/c','k2','a2','https://tindung.vercel.app','https://fcm.googleapis.com/a'),
  (select id from public.push_subscriptions where endpoint='https://fcm.googleapis.com/c'),'retry safe');
select is(public.remove_push_subscription('https://fcm.googleapis.com/b'),1,'logout removes one');
select is(public.remove_push_subscription('https://fcm.googleapis.com/b'),0,'logout retry harmless');
select set_config('request.jwt.claim.sub','20000000-0000-4000-8000-000000000140',true);
select is(public.refresh_push_device('https://fcm.googleapis.com/d','k','a','https://tindung.vercel.app','https://fcm.googleapis.com/c'),null::uuid,'cross-account forbidden');
select is(public.remove_push_subscription('https://fcm.googleapis.com/c'),0,'cross-account logout forbidden');
select public.register_push_subscription('https://fcm.googleapis.com/d','k','a');
reset role;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000140',true);
insert into public.notifications(user_id,type,notification_date,title,body,idempotency_key)
 select auth.uid(),'OPS_ALERT',current_date,'Synthetic','Synthetic','c140-'||i from generate_series(1,2)i;
select is(public.get_badge_state()->>'count','2','two unread');
select is(public.get_badge_state()->>'revision','1','one revision for bulk insert');
update public.notifications set body='other' where user_id=auth.uid();
select is(public.get_badge_state()->>'revision','1','text only no badge change');
insert into public.push_deliveries(notification_id,subscription_id,status,lease_until,notification_revision)
 select n.id,s.id,'PROCESSING',now()+interval '5 minutes',n.revision
 from public.notifications n join public.push_subscriptions s using(user_id) where n.idempotency_key='c140-1';
select is((select public.get_push_state(subscription_id,id)->>'count' from public.push_deliveries),'2','eligible delivery current count');
select is((select public.get_push_state(subscription_id,id)->>'privatePush' from public.push_deliveries),'true','eligible delivery current privacy');
update public.notifications set read_at=now() where idempotency_key='c140-1';
select is((select public.get_push_state(subscription_id,id) from public.push_deliveries),null::jsonb,'read during lease');
select is(public.get_badge_state()->>'revision','2','mark read');
update public.notifications set superseded_at=now() where idempotency_key='c140-2';
select is(public.get_badge_state()->>'count','0','retired not counted');
select is(public.get_badge_state()->>'revision','3','retire increments');
update public.notifications set read_at=null where idempotency_key='c140-1';
select is(public.get_badge_state()->>'revision','4','unread restored');
select is((select badge_revision from public.profiles where username='b140'),0::bigint,'other account unaffected');
update auth.users set encrypted_password='synthetic-password-hash' where id=auth.uid();
select is((select count(*) from public.push_subscriptions where user_id=auth.uid()),0::bigint,'password revocation');
select is((select count(*) from public.push_deliveries),0::bigint,'pending delivery removed');
select is(public.refresh_push_device('https://fcm.googleapis.com/c','k2','a2','https://tindung.vercel.app'),null::uuid,'no resurrection');
select is((select count(*) from public.push_subscriptions),1::bigint,'other user still bound');
update public.profiles set is_active=false where username='b140';
select is((select count(*) from public.push_subscriptions),0::bigint,'deactivation revokes');
update public.profiles set must_change_password=true where user_id=auth.uid();
select is(public.get_badge_state(),null::jsonb,'password reset never returns zero');
select throws_ok('select public.set_private_push(false)','42501',null,'reset blocks preference change');
select * from finish();
rollback;
