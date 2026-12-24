begin;
alter type public.notification_type add value if not exists 'PRINCIPAL_REMINDER';

-- The latest non-reversed event carries the complete set of non-accruing dates.
-- A calendar reminder is independent of contractual maturity and of bad debt.
create table public.principal_wait_events (
  id uuid primary key default gen_random_uuid(),
  loan_id uuid not null references public.loans(id),
  revision integer not null check (revision > 0),
  operation text not null check (operation in ('PAUSE','RESUME','REMINDER','UNDO')),
  effective_date date not null,
  paused_days datemultirange not null,
  reminder_mode text not null check (reminder_mode in ('MONTHLY','ONCE','OFF')),
  month_day integer,
  once_on date,
  configured_on date not null,
  reversal_of uuid unique references public.principal_wait_events(id),
  request jsonb not null,
  preview jsonb not null,
  idempotency_key uuid not null unique,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  unique(loan_id, revision),
  check ((operation = 'UNDO') = (reversal_of is not null)),
  check ((reminder_mode = 'MONTHLY') = (month_day is not null) and month_day between 1 and 31),
  check ((reminder_mode = 'ONCE') = (once_on is not null) and once_on >= configured_on)
);
create index principal_wait_actor on public.principal_wait_events(created_by);
alter table public.principal_wait_events enable row level security;
revoke all on public.principal_wait_events from public, anon, authenticated, service_role;
grant select on public.principal_wait_events to authenticated, service_role;
create policy wait_read on public.principal_wait_events for select to authenticated
  using ((select private.is_active_user()));
create trigger wait_immutable before update or delete on public.principal_wait_events
  for each row execute function private.prevent_immutable_change();
create trigger wait_audit after insert on public.principal_wait_events
  for each row execute function private.write_audit_log('id');

create function private.wait_state(p_loan uuid, p_before integer default null)
returns public.principal_wait_events language sql stable set search_path = '' as $$
  select e.* from public.principal_wait_events e
  where e.loan_id = p_loan and e.operation <> 'UNDO'
    and (p_before is null or e.revision < p_before)
    and not exists (select 1 from public.principal_wait_events r where r.reversal_of = e.id)
  order by e.revision desc limit 1
$$;

create function private.wait_reminder_on(p_mode text,p_day integer,p_once date,p_from date)
returns date language sql immutable set search_path = '' as $$
  select case when p_mode = 'ONCE' then p_once when p_mode = 'MONTHLY' then (
    select min(d) from (
      select least(first_day + (p_day - 1), (first_day + interval '1 month')::date - 1) d
      from (values (date_trunc('month',p_from::timestamp)::date),
                   ((date_trunc('month',p_from::timestamp) + interval '1 month')::date)) m(first_day)
    ) days where d >= p_from
  ) end
$$;

-- Extend the single C119 engine rather than maintaining a second implementation
-- for previews. Abort migration on drift in either daily accrual path.
do $patch$
declare
  definition text := pg_get_functiondef('private.calculate_loan_json(uuid,date)'::regprocedure);
  needle text := 'where accrues_interest';
begin
  if regexp_count(definition, needle) <> 2 then raise exception 'C146 unexpected engine'; end if;
  definition := replace(definition,
    'private.calculate_loan_json(p_loan_id uuid, p_as_of_date date)',
    'private.calculate_with_pauses(p_loan_id uuid, p_as_of_date date, p_pauses datemultirange)');
  if position('private.calculate_with_pauses(' in definition) = 0 then raise exception 'C146 engine signature'; end if;
  execute replace(definition, needle, needle || ' and not (p_pauses @> business_date)');
end;
$patch$;

create or replace function private.calculate_loan_json(p_loan_id uuid, p_as_of_date date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  state public.principal_wait_events;
  result jsonb;
  waiting boolean;
begin
  perform private.require_active_user();
  state := private.wait_state(p_loan_id);
  result := private.calculate_with_pauses(p_loan_id,p_as_of_date,coalesce(state.paused_days,'{}'::datemultirange));
  if state.id is null then return result; end if;
  waiting := result->>'status' <> 'SETTLED' and state.paused_days @> (p_as_of_date + 1);
  return result || jsonb_build_object('principalWait', jsonb_build_object(
    'id',state.id,'operation',state.operation,'waiting',waiting,
    'lastInterestDay',(select lower(r)-1 from unnest(state.paused_days) r where r @> (p_as_of_date+1)),
    'mode',state.reminder_mode,'monthDay',state.month_day,'onceOn',state.once_on,
    'nextReminder',case when waiting and (result->>'principalOutstandingVnd')::bigint > 0
      and (state.once_on is null or state.once_on >= p_as_of_date)
      then private.wait_reminder_on(state.reminder_mode,state.month_day,state.once_on,
        greatest(p_as_of_date,state.configured_on,state.effective_date)) end));
end;
$$;

-- Never offer a new interest cycle during a wait. An outstanding accrued
-- balance remains collectible, and principal still belongs in exposures.
do $patch$
declare
  fn regprocedure;
  definition text;
  patched text;
begin
  foreach fn in array array['public.get_loan_schedule_summary(uuid,date)'::regprocedure,
    'public.list_loan_summaries_page(date,text,public.loan_direction,public.loan_status,date,date,text,integer,integer)'::regprocedure]
  loop
    definition := pg_get_functiondef(fn);
    patched := replace(definition, '<> ''SETTLED'' then',
      '<> ''SETTLED'' and not coalesce((calculation #>> ''{principalWait,waiting}'')::boolean,false) then');
    if patched = definition then raise exception 'C146 schedule drift %',fn; end if;
    execute patched;
  end loop;
end;
$patch$;

revoke all on function private.wait_state(uuid,integer), private.wait_reminder_on(text,integer,date,date),
  private.calculate_with_pauses(uuid,date,datemultirange) from public, anon, authenticated, service_role;
commit;
