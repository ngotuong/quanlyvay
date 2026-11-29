begin;

create or replace function private.current_app_role()
returns public.app_role
language sql
stable
security definer
set search_path = ''
as $$
  select p.role
  from public.profiles as p
  where p.user_id = (select auth.uid())
    and p.is_active
    and not p.must_change_password
$$;

comment on function private.current_app_role() is
  'Returns an application role only for active accounts that have completed the required password change.';

commit;
