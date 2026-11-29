begin;
create extension if not exists pgtap with schema extensions;
select plan(13);

insert into auth.users (id, email)
values
  ('10000000-0000-0000-0000-000000000124', 'c124-owner@example.test'),
  ('20000000-0000-0000-0000-000000000124', 'c124-ready@example.test'),
  ('30000000-0000-0000-0000-000000000124', 'c124-pending@example.test'),
  ('40000000-0000-0000-0000-000000000124', 'c124-inactive@example.test');

insert into public.profiles (user_id, username, display_name, role, is_active, must_change_password)
values
  ('10000000-0000-0000-0000-000000000124', 'c124_owner', 'C124 Owner', 'OWNER', true, false),
  ('20000000-0000-0000-0000-000000000124', 'c124_ready', 'C124 Ready', 'EDITOR', true, false),
  ('30000000-0000-0000-0000-000000000124', 'c124_pending', 'C124 Pending', 'EDITOR', true, true),
  ('40000000-0000-0000-0000-000000000124', 'c124_inactive', 'C124 Inactive', 'EDITOR', false, false);

insert into public.counterparties (id, name, created_by, updated_by)
values (
  '50000000-0000-0000-0000-000000000124',
  'C124 synthetic counterparty',
  '10000000-0000-0000-0000-000000000124',
  '10000000-0000-0000-0000-000000000124'
);

select set_config('request.jwt.claim.sub', '20000000-0000-0000-0000-000000000124', true);
select is((select private.current_app_role())::text, 'EDITOR', 'completed active account keeps its role');
select ok((select private.is_active_user()), 'completed active account remains active');
select ok((select private.can_write()), 'completed editor keeps write permission');
set local role authenticated;
select is((select count(*) from public.counterparties), 1::bigint, 'completed account can read application data');

reset role;
select set_config('request.jwt.claim.sub', '30000000-0000-0000-0000-000000000124', true);
select is((select private.current_app_role())::text, null::text, 'password-reset account has no application role');
select is(coalesce((select private.is_active_user()), false), false, 'password-reset account is not application-active');
select is(coalesce((select private.can_write()), false), false, 'password-reset editor cannot write');
set local role authenticated;
select is((select count(*) from public.counterparties), 0::bigint, 'password-reset account cannot read application data');
select is((select count(*) from public.profiles where user_id = auth.uid()), 1::bigint, 'password-reset account can still read its own profile');
select throws_ok(
  $$select public.create_counterparty('Blocked by C124', null)$$,
  '42501',
  null,
  'password-reset account cannot bypass the gate through an RPC'
);

reset role;
select set_config('request.jwt.claim.sub', '40000000-0000-0000-0000-000000000124', true);
select is((select private.current_app_role())::text, null::text, 'inactive account has no application role');
select is(coalesce((select private.is_active_user()), false), false, 'inactive account remains denied');
set local role authenticated;
select is((select count(*) from public.counterparties), 0::bigint, 'inactive account cannot read application data');

select * from finish();
rollback;
