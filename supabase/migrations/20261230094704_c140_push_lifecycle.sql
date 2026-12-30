-- C140. Existing registrations and RPC signatures survive both rollout and rollback.
begin;
set local lock_timeout='5s';
alter table public.profiles
  add column private_push boolean not null default true,
  add column badge_revision bigint not null default 0 check (badge_revision>=0);

-- One increment per affected account per statement, even for "mark all read".
-- Serialize on the account row. A rollback undoes both the count and revision.
create function private.advance_badge_revision() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='INSERT' then
    update public.profiles set badge_revision=badge_revision+1 where user_id in
      (select user_id from added where read_at is null and superseded_at is null);
  elsif tg_op='DELETE' then
    update public.profiles set badge_revision=badge_revision+1 where user_id in
      (select user_id from removed where read_at is null and superseded_at is null);
  else
    update public.profiles set badge_revision=badge_revision+1 where user_id in (
      select distinct coalesce(a.user_id,b.user_id)
      from (select id,user_id from added where read_at is null and superseded_at is null) a
      full join (select id,user_id from removed where read_at is null and superseded_at is null) b
        using(id,user_id)
      where a.id is null or b.id is null);
  end if;
  return null;
end;
$$;
create trigger badge_created after insert on public.notifications
  referencing new table as added for each statement execute function private.advance_badge_revision();
create trigger badge_removed after delete on public.notifications
  referencing old table as removed for each statement execute function private.advance_badge_revision();
create trigger badge_changed after update on public.notifications
  referencing old table as removed new table as added for each statement execute function private.advance_badge_revision();

-- Revoke all devices in the same transaction as a password change or deactivation.
-- Cascading FKs remove the matching queue entries and diagnostic handles.
create function private.revoke_account_push() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_table_schema='auth' then
    delete from public.push_subscriptions where user_id=new.id;
  else
    delete from public.push_subscriptions where user_id=new.user_id;
  end if;
  return null;
end;
$$;
create trigger revoke_push_on_password after update of encrypted_password on auth.users
  for each row when (old.encrypted_password is distinct from new.encrypted_password)
  execute function private.revoke_account_push();
create trigger revoke_push_on_access after update of is_active,must_change_password,password_reset_generation on public.profiles
  for each row when (not new.is_active or new.must_change_password or new.password_reset_generation<>old.password_reset_generation)
  execute function private.revoke_account_push();

create function private.badge_snapshot(p_user uuid) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object('count',(select count(*) from public.notifications n where n.user_id=p.user_id
      and n.read_at is null and n.superseded_at is null),
    'revision',p.badge_revision::text,'scope',md5('badge:'||p.user_id::text),'privatePush',p.private_push)
  from public.profiles p where p.user_id=p_user and p.is_active and not p.must_change_password
$$;

create function private.get_badge_state() returns jsonb
language sql stable security definer set search_path='' as $$
  select private.badge_snapshot(auth.uid()) where private.is_active_user()
$$;
create function public.get_badge_state() returns jsonb
language sql stable security invoker set search_path=''
return private.get_badge_state();

create function private.set_private_push(p_enabled boolean) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  perform private.require_active_user();
  if p_enabled is null then raise exception 'Missing preference' using errcode='22023'; end if;
  update public.profiles set private_push=p_enabled
    where user_id=auth.uid() and is_active and not must_change_password and private_push<>p_enabled;
  return (select private_push from public.profiles where user_id=auth.uid() and is_active and not must_change_password);
end;
$$;
create function public.set_private_push(p_enabled boolean) returns boolean
language sql security invoker set search_path=''
return private.set_private_push(p_enabled);

-- Silent reconciliation may refresh an existing device, never create a new
-- subscription after revocation. Keep the row identity for pending deliveries.
create function private.refresh_push_device(p_endpoint text,p_p256dh text,p_auth text,
  p_origin text,p_old_endpoint text,p_device uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare
  s public.push_subscriptions;
begin
  perform private.require_active_user();
  if auth.uid() is null or coalesce(p_endpoint,'') !~ '^https://[^/@:]+(:443)?(/|$)'
    or length(p_endpoint)>2048 or length(btrim(coalesce(p_p256dh,''))) not between 1 and 1024
    or length(btrim(coalesce(p_auth,''))) not between 1 and 1024
    or coalesce(p_origin,'') !~ '^(https://[a-zA-Z0-9.-]+(:[0-9]+)?|http://(localhost|127[.]0[.]0[.]1):[0-9]+)$'
  then raise exception 'Invalid device' using errcode='22023'; end if;
  select * into s from public.push_subscriptions
    where user_id=auth.uid() and (app_origin=p_origin or app_origin is null)
      and (endpoint=p_endpoint or endpoint=p_old_endpoint or
        (p_old_endpoint is null and id=p_device and app_origin=p_origin))
    order by (endpoint=p_endpoint) desc limit 1 for update;
  if not found then return null; end if;
  if (s.endpoint,s.p256dh,s.auth_secret,s.app_origin) is distinct from (p_endpoint,p_p256dh,p_auth,p_origin) then
    update public.push_subscriptions set endpoint=p_endpoint,p256dh=p_p256dh,auth_secret=p_auth,app_origin=p_origin
      where id=s.id;
  end if;
  return s.id;
end;
$$;
create function public.refresh_push_device(p_endpoint text,p_p256dh text,p_auth text,
  p_origin text,p_old_endpoint text default null,p_device uuid default null) returns uuid
language sql security invoker set search_path=''
return private.refresh_push_device(p_endpoint,p_p256dh,p_auth,p_origin,p_old_endpoint,p_device);

-- Check the live endpoint, keys and recipient immediately before sending. Both
-- delivery and diagnostic use the same snapshot. The latter has no delivery id.
create function private.get_push_state(p_subscription_id uuid,p_delivery_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select private.badge_snapshot(s.user_id) || jsonb_build_object(
    'endpoint',s.endpoint,'p256dh',s.p256dh,'auth',s.auth_secret,'origin',s.app_origin)
  from public.push_subscriptions s
  where s.id=p_subscription_id and (p_delivery_id is null or exists (
    select from public.push_deliveries d join public.notifications n on n.id=d.notification_id
    where d.subscription_id=s.id and d.id=p_delivery_id and n.user_id=s.user_id
      and d.status='PROCESSING' and d.lease_until>now() and n.revision=d.notification_revision
      and n.read_at is null and n.superseded_at is null))
$$;
create function public.get_push_state(p_subscription_id uuid,p_delivery_id uuid)
returns jsonb language sql stable security invoker set search_path=''
return private.get_push_state(p_subscription_id,p_delivery_id);

revoke all on function private.advance_badge_revision(),private.revoke_account_push(),
  private.badge_snapshot(uuid),private.get_badge_state(),public.get_badge_state(),
  private.set_private_push(boolean),public.set_private_push(boolean),
  private.refresh_push_device(text,text,text,text,text,uuid),public.refresh_push_device(text,text,text,text,text,uuid),
  private.get_push_state(uuid,uuid),public.get_push_state(uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function private.get_badge_state(),public.get_badge_state(),
  private.set_private_push(boolean),public.set_private_push(boolean),
  private.refresh_push_device(text,text,text,text,text,uuid),public.refresh_push_device(text,text,text,text,text,uuid) to authenticated;
grant execute on function private.get_push_state(uuid,uuid),public.get_push_state(uuid,uuid) to service_role;
commit;
