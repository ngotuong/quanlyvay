begin;
create extension if not exists pgtap with schema extensions;
select plan(38);

insert into auth.users (id,email,email_confirmed_at,raw_user_meta_data) values
('20000000-0000-0000-0000-000000000145','c145_owner@auth.local',now(),
 '{"provisioned_by_app":"true","username":"c145_owner","display_name":"C145 Owner","app_role":"OWNER"}'),
('20000000-0000-0000-0000-000000000146','c145_reader@auth.local',now(),
 '{"provisioned_by_app":"true","username":"c145_reader","display_name":"C145 Reader","app_role":"VIEWER"}');
update public.profiles set must_change_password = false;
insert into public.push_subscriptions(user_id,endpoint,p256dh,auth_secret)
select user_id, 'https://push.example.test/' || username, 'fake-key', 'fake-secret' from public.profiles;

select ok(not has_function_privilege('authenticated','public.current_push_unread_count(uuid)','execute'), 'users cannot inspect worker badges');
select ok(not has_function_privilege('anon','public.generate_due_notifications(date)','execute'), 'no anonymous generation');
select ok(not has_function_privilege('authenticated','private.sync_due_cards(date,boolean)','execute'), 'no direct scheduler access');

select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000145',true);
set local role authenticated;
select public.create_counterparty('Đối tác giả C145',null);
select public.create_loan_v3((select id from public.counterparties where name='Đối tác giả C145'),
 'C145 mẫu','LENDING',10000000,'2026-01-01',null,15::smallint,1.5,0::smallint,'c145-loan',null);

reset role;
set local role service_role;
select is(public.generate_due_notifications('2026-01-15'),2,'one reminder per user at first due date');
create temp table initial_claim as select * from public.claim_push_deliveries(1);
select is((select public.current_push_unread_count(delivery_id) from initial_claim),1,'first lease can be sent');
select is(public.generate_due_notifications('2026-01-30'),2,'second period updates both recipient threads');
select is(public.generate_due_notifications('2026-01-30'),0,'same-day retry is silent');
select is((select count(*) from public.notifications where superseded_at is null),2::bigint,'one current card per recipient');
select is((select count(*) from public.notifications where superseded_at is not null),2::bigint,'old periods retained');
select is((select count(distinct thread_key) from public.notifications),2::bigint,'thread identity spans periods');
select ok((select bool_and(body like '%Số lãi phải thu : 300.000%' and body like '%Kỳ còn thiếu (2) · 01/01/2026–15/01/2026, 16/01/2026–30/01/2026%'
 and body like '%Hạn đầu tiên · 15/01/2026%' and body like '%Quá hạn từ 16/01/2026%' and body like '%Quá hạn : 15 ngày') from public.notifications where superseded_at is null),
 'two periods use one closing balance, not the sum of cumulative balances');
select is((select public.current_push_unread_count(delivery_id) from initial_claim),null::integer,'leased obsolete revision fails last eligibility check');
select is((select count(*) from public.push_deliveries where status='FAILED' and lease_until is null),2::bigint,'pending and leased targets expired');
create temp table fresh_claim as select * from public.claim_push_deliveries(5);
select is((select count(*) from fresh_claim where unread_count=1),2::bigint,'each badge counts only the new card');
select is((select count(*) from public.claim_push_deliveries(5)),0::bigint,'no duplicate claims');
reset role;
select throws_ok($$insert into public.notifications(user_id,loan_id,type,notification_date,title,body,idempotency_key)
 select user_id,loan_id,type,notification_date,title,body,'c145-duplicate' from public.notifications limit 1$$,
 '23505',null,'unique active card even without a thread key');

set local role authenticated;
select is(public.mark_notifications_read(null),1,'owner marks only own active card read');
select is(public.mark_notifications_read(null),0,'rereading has no effect');
reset role;
set local role service_role;
select is(public.generate_due_notifications('2026-01-30'),0,'same-day retry preserves read state');
select is((select count(*) from fresh_claim where public.current_push_unread_count(delivery_id)=1),1::bigint,'only the other user still has an eligible lease');
select is(public.generate_due_notifications('2026-01-31'),2,'daily reminder reopens a read card');
select ok((select bool_and(body like '%300.000%') from public.notifications where superseded_at is null),'unbilled next day excluded');

reset role;
set local role authenticated;
select public.record_financial_transaction((select id from public.loans where name='C145 mẫu'),
 'INTEREST_PAYMENT','2026-01-31',180000,'c145-part',null,'2026-01-31');
reset role;
set local role service_role;
select is(public.generate_due_notifications('2026-01-31'),2,'partial payment refreshes same day');
select ok((select bool_and(body like '%120.000%' and body like '%Kỳ còn thiếu (1) · 16/01/2026–30/01/2026%'
 and body like '%Hạn đầu tiên · 30/01/2026%' and body like '%Quá hạn : 1 ngày') from public.notifications where superseded_at is null),
 'oldest debt paid first and day count moves to the next outstanding due date');
create temp table partial_claim as select * from public.claim_push_deliveries(5);
select is((select count(*) from partial_claim),2::bigint,'one valid target per recipient after partial payment');
reset role;
set local role authenticated;
select public.record_financial_transaction((select id from public.loans where name='C145 mẫu'),
 'INTEREST_PAYMENT','2026-01-31',120000,'c145-rest',null,'2026-01-31');
select public.mark_notifications_read(null);
reset role;
set local role service_role;
select is(public.close_resolved_notification_deliveries('2026-01-31'),2,'read and unread cards close despite unbilled daily accrual');
select is(public.generate_due_notifications('2026-01-31'),0,'no premature reminders after payment');
select is((select count(*) from public.notifications where superseded_at is null),0::bigint,'no active paid card');
select is((select count(*) from public.claim_push_deliveries(5)),0::bigint,'paid targets cannot be reclaimed');
reset role;
set local role authenticated;
select public.reverse_transaction((select id from public.transactions where idempotency_key='c145-rest'),
 '2026-01-31','Sửa giao dịch giả','c145-reverse','2026-01-31');
reset role;
set local role service_role;
select is(public.generate_due_notifications('2026-01-31'),2,'same-day reversal restores both cards');
select ok((select bool_and(body like '%120.000%' and read_at is null) from public.notifications where superseded_at is null),'restored remainder is unread');
select is((select count(*) from public.claim_push_deliveries(5) c where c.idempotency_key not in (select idempotency_key from partial_claim)
 and c.unread_count=1),2::bigint,'new revision keys survive reopening on the same day');
select is(public.generate_due_notifications('2026-01-30'),0,'late retry never regresses the reminder date');
reset role;
set local role authenticated;
select public.create_loan_v3((select id from public.counterparties where name='Đối tác giả C145'),
 'C145 ngắn','BORROWING',10000000,'2026-02-01',20,15::smallint,1.5,1::smallint,'c145-short',null);
reset role;
set local role service_role;
select public.generate_due_notifications('2026-02-19');
select ok((select bool_and(n.body like '%Số lãi phải trả : 200.000%' and n.body like '%16/02/2026–20/02/2026%')
 from public.notifications n join public.loans l on l.id=n.loan_id where l.name='C145 ngắn' and n.superseded_at is null),
 'early reminder includes full shortened maturity period');
select public.generate_due_notifications('2026-02-21');
select is((select count(*) from public.notifications n join public.loans l on l.id=n.loan_id
 where l.name='C145 ngắn' and n.superseded_at is null and n.type='LOAN_OVERDUE'),2::bigint,'independent overdue principal per user');
select is((select count(*) from public.notifications n join public.loans l on l.id=n.loan_id
 where l.name='C145 ngắn' and n.superseded_at is null and n.type='INTEREST_DUE' and n.body like '%200.000%'),2::bigint,
 'interest thread does not add unbilled post-maturity accrual');
select is((select count(*) from public.claim_push_deliveries(10) where unread_count=3),6::bigint,'two loans and one separate principal card count three for each recipient');
select is(public.close_resolved_notification_deliveries('2026-02-21'),0,'legacy cleanup agrees with generation');
select * from finish();
rollback;
