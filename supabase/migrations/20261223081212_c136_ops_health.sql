begin;
alter type public.notification_type add value if not exists 'OPS_ALERT';

create table public.ops_heartbeats (
  kind text primary key check(kind in ('backup','google_sync','notification_runner')),
  last_ok_at timestamptz,
  last_attempt_at timestamptz not null,
  last_error_code text check(length(last_error_code)<=64),
  updated_at timestamptz not null default now()
);
alter table public.ops_heartbeats enable row level security;
revoke all on public.ops_heartbeats from public,anon,authenticated,service_role;

-- Only the service role can call these pre-bound wrappers. No direct table grants.
create function private.record_ops_heartbeat(p_kind text,p_ok boolean,p_error_code text)
returns void language plpgsql security definer set search_path='' as $$
declare stamp timestamptz := clock_timestamp();
begin
  if p_kind is null or p_kind not in ('backup','google_sync','notification_runner') or p_ok is null
    or (p_ok and p_error_code is not null)
    or (not p_ok and (p_error_code is null or not case p_kind
      when 'backup' then p_error_code in ('BACKUP_FAILED','MIRROR_FAILED')
      when 'google_sync' then p_error_code='SYNC_FAILED'
      else p_error_code='RUNNER_FAILED' end))
  then raise exception 'Invalid heartbeat' using errcode='22023'; end if;

  insert into public.ops_heartbeats as h(kind,last_ok_at,last_attempt_at,last_error_code,updated_at)
    values(p_kind,case when p_ok then stamp end,stamp,p_error_code,stamp)
    on conflict(kind) do update set last_ok_at=coalesce(excluded.last_ok_at,h.last_ok_at),
      last_attempt_at=stamp,last_error_code=excluded.last_error_code,updated_at=stamp
    where h.last_attempt_at<=stamp;
end;
$$;
create function public.record_ops_heartbeat(p_kind text,p_ok boolean,p_error_code text default null)
returns void language sql security invoker set search_path=''
  return private.record_ops_heartbeat(p_kind,p_ok,p_error_code);

create function private.ops_status()
returns table(kind text,age_seconds bigint,overdue boolean,error_code text)
language sql stable set search_path='' as $$
  select s.job,floor(extract(epoch from now()-h.last_ok_at))::bigint,
    h.last_ok_at is null or h.last_ok_at < now()-s.sla or h.last_error_code is not null,
    h.last_error_code
  from (values ('backup',interval '26 hours'),('google_sync',interval '3 hours'),
               ('notification_runner',interval '2 hours')) s(job,sla)
  left join public.ops_heartbeats h on h.kind=s.job
$$;
create function private.get_ops_health() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  perform private.require_active_user();
  if auth.uid() is null or not coalesce(private.is_owner(),false) then raise insufficient_privilege; end if;
  return (select jsonb_agg(to_jsonb(s) order by s.kind) from private.ops_status() s);
end;
$$;
create function public.get_ops_health() returns jsonb
language sql stable security invoker set search_path=''
  return private.get_ops_health();

-- Called before the runner records success, so recovery after a missed run is observable.
create function private.generate_ops_alerts() returns integer
language plpgsql security definer set search_path='' as $$
declare
  d date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
  affected integer;
begin
  if not exists(select from private.ops_status() where overdue) then return 0; end if;
  insert into public.notifications(user_id,type,notification_date,title,body,idempotency_key)
  select p.user_id,'OPS_ALERT',d,'Cần kiểm tra hệ thống',
    'Mở Tổng quan để kiểm tra sao lưu, đồng bộ và lịch gửi thông báo.',
    'ops:'||p.user_id::text||':'||to_char(d,'YYYYMMDD')
  from public.profiles p where p.role='OWNER' and p.is_active and not p.must_change_password
  on conflict(idempotency_key) do nothing;
  get diagnostics affected=row_count;
  return affected;
end;
$$;
create function public.generate_ops_alerts() returns integer
language sql security invoker set search_path='' return private.generate_ops_alerts();

revoke all on function private.ops_status,private.record_ops_heartbeat,public.record_ops_heartbeat,
  private.get_ops_health,public.get_ops_health,private.generate_ops_alerts,public.generate_ops_alerts
  from public,anon,authenticated,service_role;
grant execute on function private.record_ops_heartbeat,public.record_ops_heartbeat,
  private.generate_ops_alerts,public.generate_ops_alerts to service_role;
grant execute on function private.get_ops_health,public.get_ops_health to authenticated;
commit;
