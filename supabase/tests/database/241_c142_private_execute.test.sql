begin;
select plan(5);

select is((
  select count(*) from pg_proc p
  cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
  where p.pronamespace = 'private'::regnamespace and a.grantee = 0
    and a.privilege_type = 'EXECUTE'
), 0::bigint, 'no implicit or explicit PUBLIC execute in private');

select is((
  select count(*) from pg_proc
  where pronamespace = 'private'::regnamespace and has_function_privilege('anon', oid, 'EXECUTE')
), 0::bigint, 'anonymous users cannot execute private functions');

select ok(has_function_privilege('authenticated', 'private.calculate_c141(uuid,date)', 'EXECUTE'),
  'authenticated calculation wrapper retains its explicit grant');
select ok(has_function_privilege('service_role', 'private.run_reminders_c141(date)', 'EXECUTE'),
  'scheduler retains its explicit grant');
select ok(not has_function_privilege('authenticated', 'private.run_reminders_c141(date)', 'EXECUTE'),
  'authenticated users cannot run the scheduler');

select * from finish();
rollback;
