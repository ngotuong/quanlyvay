begin;

-- Keep the most recent card. Do not replay deliveries or delete older evidence.
lock table public.notifications in share row exclusive mode;
with ranked as (
  select id, row_number() over w as position,
    bool_or(read_at is null) over (partition by user_id, loan_id) as any_unread
  from public.notifications
  where type = 'INTEREST_DUE' and loan_id is not null and superseded_at is null
  window w as (partition by user_id, loan_id order by notification_date desc,
    obligation_date desc nulls last, updated_at desc, id desc)
)
update public.notifications n
set superseded_at = case when r.position > 1 then now() end,
    read_at = case when r.position = 1 and r.any_unread then null else n.read_at end,
    thread_key = case when r.position = 1 then 'INTEREST_DUE:' || n.loan_id || ':' || n.user_id
                      else n.thread_key end
from ranked r where r.id = n.id;

create unique index notifications_one_current_interest
  on public.notifications (loan_id, user_id)
  where type = 'INTEREST_DUE' and superseded_at is null;

create index notifications_interest_revision_history
  on public.notifications (loan_id, user_id, revision desc) where type = 'INTEREST_DUE';

comment on column public.notifications.thread_key is
  'Interest threads span periods for one loan and recipient. Principal threads retain maturity.';

-- Keep delivered rows intact. A failed obsolete revision is excluded by C41 claim joins.
update public.push_deliveries d
set status = 'FAILED', lease_until = null, last_error = 'Obsolete notification'
from public.notifications n
where n.id = d.notification_id and n.type = 'INTEREST_DUE'
  and (n.superseded_at is not null or n.read_at is not null or n.revision <> d.notification_revision)
  and d.status in ('PENDING', 'PROCESSING');

create function private.expire_interest_deliveries()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.push_deliveries d
  set status = 'FAILED', lease_until = null, last_error = 'Obsolete notification'
  where d.notification_id = new.id and d.status in ('PENDING','PROCESSING')
    and (new.superseded_at is not null or new.read_at is not null or d.notification_revision <> new.revision);
  return new;
end;
$$;
revoke all on function private.expire_interest_deliveries() from public, anon, authenticated;
create trigger expire_interest_deliveries after update of revision, superseded_at, read_at
on public.notifications for each row when (new.type = 'INTEREST_DUE')
execute function private.expire_interest_deliveries();

-- Use the engine's exact periods, including shortened periods and schedule resets.
-- Subtract only unbilled accrual, retaining all payments made by the business date.
-- FIFO means the unpaid remainder covers the newest accrued amounts first when
-- walking backwards. Never add closing balances from different periods.
create function private.interest_reminder_summary(
  p_loan public.loans, p_date date, p_calculation jsonb
) returns table (due_vnd bigint, first_due date, last_end date, periods text[])
language plpgsql stable set search_path = '' as $$
declare
  items jsonb := p_calculation -> 'periods';
  item jsonb := items -> -1;
  last_index integer := jsonb_array_length(items) - 1;
  start_day date;
  end_day date;
  accrued bigint;
  remaining bigint;
begin
  if last_index < 0 or p_calculation ->> 'status' not in ('ACTIVE','OVERDUE') then return; end if;
  due_vnd := (p_calculation ->> 'interestBalanceVnd')::bigint;
  start_day := (item ->> 'startDate')::date;
  end_day := least(start_day + p_loan.interest_cycle_days - 1, p_loan.maturity_date);
  if item ->> 'kind' = 'OVERDUE' or p_date < greatest(start_day, end_day - p_loan.interest_reminder_offset_days) then
    due_vnd := due_vnd - (item ->> 'accruedInterestVnd')::bigint;
    last_index := last_index - 1;
  elsif p_date < end_day then
    -- Early reminders project accrual only. A later payment must not be counted today.
    item := private.calculate_loan_json(p_loan.id, end_day) -> 'periods' -> last_index;
    due_vnd := due_vnd - (items -> last_index ->> 'accruedInterestVnd')::bigint
                       + (item ->> 'accruedInterestVnd')::bigint;
    items := jsonb_set(items, array[last_index::text], item);
  end if;

  if due_vnd <= 0 or last_index < 0 then return; end if;
  remaining := due_vnd;
  for i in reverse last_index..0 loop
    item := items -> i;
    accrued := (item ->> 'accruedInterestVnd')::bigint;
    continue when accrued <= 0;
    start_day := (item ->> 'startDate')::date;
    end_day := (item ->> 'endDate')::date;
    last_end := coalesce(last_end, end_day);
    first_due := greatest(start_day, end_day - p_loan.interest_reminder_offset_days);
    periods := array_prepend(to_char(start_day,'DD/MM/YYYY') || '–' || to_char(end_day,'DD/MM/YYYY'), periods);
    remaining := remaining - accrued;
    exit when remaining <= 0;
  end loop;
  if first_due is not null then return next; end if;
end;
$$;
revoke all on function private.interest_reminder_summary(public.loans,date,jsonb) from public, anon, authenticated;

-- Generation and the legacy cleanup RPC must agree about paid vs. not yet due.
create function private.sync_due_cards(p_date date, p_close_only boolean)
returns integer language plpgsql set search_path = '' as $$
declare
  loan public.loans%rowtype;
  calculation jsonb;
  summary record;
  heading text;
  details text;
  prefix text;
  changed integer;
  total integer := 0;
begin
  if p_date is null then raise exception 'notification_date is required' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('notifications.generate', 145));
  for loan in
    select l.* from public.loans l
    where l.disbursement_date <= p_date
      and ((not p_close_only and l.status <> 'SETTLED') or exists (
        select 1 from public.notifications n where n.loan_id = l.id
          and n.type = 'INTEREST_DUE' and n.superseded_at is null
      ))
    order by l.id for share
  loop
    calculation := private.calculate_loan_json(loan.id, p_date);
    select * into summary from private.interest_reminder_summary(loan, p_date, calculation);
    if summary.due_vnd is null then
      update public.notifications n set superseded_at = now(), updated_at = now()
      where n.loan_id = loan.id and n.type = 'INTEREST_DUE' and n.superseded_at is null
        and n.notification_date <= p_date;
      get diagnostics changed = row_count;
      if p_close_only then total := total + changed; end if;
    end if;
    continue when p_close_only;
    select c.name || ' • ' || replace(to_char(loan.original_principal_vnd, 'FM9,999,999,999,999,999,990'), ',', '.')
      || E'\nGiải ngân : ' || to_char(loan.disbursement_date, 'DD/MM/YYYY')
    into prefix from public.counterparties c where c.id = loan.counterparty_id;

    if calculation ->> 'status' = 'OVERDUE' then
      details := prefix || E'\nDư gốc quá hạn : '
        || replace(to_char((calculation ->> 'principalOutstandingVnd')::bigint, 'FM9,999,999,999,999,999,990'), ',', '.')
        || E'\nQuá hạn : ' || (p_date - loan.maturity_date) || ' ngày';
      insert into public.notifications as n
        (user_id, loan_id, type, notification_date, title, body, idempotency_key, thread_key, obligation_date)
      select p.user_id, loan.id, 'LOAN_OVERDUE', p_date, 'Khoản vay đã quá hạn', details,
        k.key || ':created:' || p_date, k.key, loan.maturity_date
      from public.profiles p
      cross join lateral (select 'LOAN_OVERDUE:' || loan.id || ':' || loan.maturity_date || ':' || p.user_id as key) k
      where p.is_active
      on conflict (thread_key) where superseded_at is null and thread_key is not null
      do update set notification_date = excluded.notification_date, title = excluded.title, body = excluded.body,
        read_at = null, revision = n.revision + 1, updated_at = now()
      where n.notification_date < p_date or (n.notification_date = p_date and (n.title,n.body) <> (excluded.title,excluded.body));
      get diagnostics changed = row_count;
      total := total + changed;
    end if;

    continue when summary.due_vnd is null;
    heading := case loan.direction when 'LENDING' then 'Đến ngày thu lãi' else 'Đến ngày đóng lãi' end;
    details := prefix || E'\n'
      || case loan.direction when 'LENDING' then 'Số lãi phải thu : ' else 'Số lãi phải trả : ' end
      || replace(to_char(summary.due_vnd, 'FM9,999,999,999,999,999,990'), ',', '.')
      || E'\nKỳ còn thiếu (' || cardinality(summary.periods) || ') · ' || array_to_string(summary.periods, ', ')
      || E'\nHạn đầu tiên · ' || to_char(summary.first_due, 'DD/MM/YYYY')
      || case when p_date > summary.first_due then
           E'\nQuá hạn từ ' || to_char(summary.first_due + 1, 'DD/MM/YYYY')
           || E'\nQuá hạn : ' || (p_date - summary.first_due) || ' ngày'
         else '' end;

    -- Archive the preceding period, including its read state. Reopening on the
    -- same day after a reversal must never reuse a historical delivery key.
    update public.notifications n set superseded_at = now(), updated_at = now()
    where n.loan_id = loan.id and n.type = 'INTEREST_DUE' and n.superseded_at is null
      and n.notification_date <= p_date and n.obligation_date is distinct from summary.last_end;
    insert into public.notifications as n
      (user_id, loan_id, type, notification_date, title, body, idempotency_key, thread_key, obligation_date, revision)
    select p.user_id, loan.id, 'INTEREST_DUE', p_date, heading, details,
      k.key || ':created:' || k.revision, k.key, summary.last_end, k.revision
    from public.profiles p
    cross join lateral (
      select 'INTEREST_DUE:' || loan.id || ':' || p.user_id as key, coalesce(max(h.revision),0) + 1 as revision
      from public.notifications h
      where h.loan_id = loan.id and h.user_id = p.user_id and h.type = 'INTEREST_DUE'
    ) k
    where p.is_active
      -- C43 starts only principal reminders after maturity. Keep existing interest threads separate.
      and (calculation ->> 'status' = 'ACTIVE' or k.revision > 1)
    on conflict (loan_id,user_id) where type = 'INTEREST_DUE' and superseded_at is null
    do update set notification_date = excluded.notification_date, title = excluded.title,
      body = excluded.body, thread_key = excluded.thread_key, read_at = null,
      revision = excluded.revision, updated_at = now()
    where n.notification_date < p_date or (n.notification_date = p_date and (n.title,n.body) <> (excluded.title,excluded.body));
    get diagnostics changed = row_count;
    total := total + changed;
  end loop;
  return total;
end;
$$;
revoke all on function private.sync_due_cards(date,boolean) from public, anon, authenticated;

create or replace function public.generate_due_notifications(p_notification_date date)
returns integer language sql security definer set search_path = '' as $$
  select private.sync_due_cards(p_notification_date, false)
$$;
create or replace function public.close_resolved_notification_deliveries(p_notification_date date)
returns integer language sql security definer set search_path = '' as $$
  select private.sync_due_cards(p_notification_date, true)
$$;
comment on function public.generate_due_notifications(date) is
  'Refreshes one current interest card per recipient and loan independently from overdue principal.';

-- A worker can lose its claim between the queue RPC and the provider call.
create function public.current_push_unread_count(p_delivery_id uuid)
returns integer language sql stable security definer set search_path = '' as $$
  select (select count(*)::integer from public.notifications u
          where u.user_id = n.user_id and u.superseded_at is null and u.read_at is null)
  from public.push_deliveries d
  join public.notifications n on n.id = d.notification_id and n.revision = d.notification_revision
  join public.push_subscriptions s on s.id = d.subscription_id and s.user_id = n.user_id
  join public.profiles p on p.user_id = n.user_id and p.is_active
  where d.id = p_delivery_id and d.status = 'PROCESSING' and d.lease_until > now()
    and n.superseded_at is null and n.read_at is null
$$;
revoke all on function public.current_push_unread_count(uuid) from public, anon, authenticated;
grant execute on function public.current_push_unread_count(uuid) to service_role;

commit;
