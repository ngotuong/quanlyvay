begin;

-- A statement groups multiple bank charges. Only payment entries move cash.
-- A reversal is a correction on the original business date, as in C147.
create table private.overdraft_statement_entries (
  id uuid primary key,
  ordinal bigint generated always as identity,
  facility uuid not null references private.overdraft_entries(id),
  statement_id uuid references private.overdraft_statement_entries(id),
  actor uuid not null references public.profiles(user_id),
  kind text not null check (kind in ('CONFIG','STATEMENT','SCHEDULE','MONTH_END','REMAINDER','PAYMENT','AUTO_PAYMENT','REVERSE')),
  business_day date not null check (isfinite(business_day)),
  through_day date,
  notice_day integer check (notice_day between 1 and 31),
  planned_notice date,
  actual_notice date,
  due_on date,
  remind_on date,
  bank_total bigint check (bank_total >= 0),
  amount_vnd bigint check (amount_vnd > 0),
  bank_ref text check (length(bank_ref) between 1 and 120),
  reversal_of uuid references private.overdraft_statement_entries(id),
  reason text not null check (length(reason)<=500),
  created_at timestamptz not null default clock_timestamp(),
  check ((kind='CONFIG')=(notice_day is not null)),
  check ((kind='STATEMENT')=(through_day is not null)),
  check ((kind='STATEMENT')=(planned_notice is not null)),
  check (through_day >= business_day),
  check (remind_on is null or (due_on is not null and remind_on<=due_on)),
  check ((kind='REVERSE')=(reversal_of is not null)),
  check (kind <> 'REVERSE' or btrim(reason)<>''),
  check ((kind in ('MONTH_END','REMAINDER','PAYMENT','AUTO_PAYMENT'))=(amount_vnd is not null)),
  check ((amount_vnd is not null)=(bank_ref is not null))
);
create index od_stmt_facility on private.overdraft_statement_entries(facility,business_day,ordinal);
create index od_stmt_history on private.overdraft_statement_entries(statement_id,business_day,ordinal);
create index od_stmt_actor on private.overdraft_statement_entries(actor);
create index od_stmt_ref on private.overdraft_statement_entries(facility,bank_ref) where bank_ref is not null;
create unique index od_stmt_reverse on private.overdraft_statement_entries(reversal_of) where reversal_of is not null;
alter table private.overdraft_statement_entries enable row level security;
revoke all on private.overdraft_statement_entries from public,anon,authenticated,service_role;
revoke all on sequence private.overdraft_statement_entries_ordinal_seq from public,anon,authenticated,service_role;
create trigger od_stmt_immutable before update or delete on private.overdraft_statement_entries
  for each row execute function private.prevent_immutable_change();
create trigger od_stmt_audit after insert on private.overdraft_statement_entries
  for each row execute function private.write_audit_log('id');

create view private.od_statement_active with (security_invoker=true) as
select e.*, case when e.kind in ('PAYMENT','AUTO_PAYMENT') then -e.amount_vnd else e.amount_vnd end as delta
from private.overdraft_statement_entries e
where e.kind <> 'REVERSE' and not exists (
  select from private.overdraft_statement_entries r where r.reversal_of=e.id
);
revoke all on private.od_statement_active from public,anon,authenticated,service_role;

create function private.od_notice_date(p_month date,p_day integer)
returns date language sql immutable strict set search_path='' as $$
  select least(p_month+p_day-1,(p_month+interval '1 month')::date-1)
$$;

-- Read posted amounts independently of estimates, notification totals and
-- repayments. A schedule correction replaces the full set of optional fields.
create function private.od_statement_state(p_facility uuid,p_as_of date)
returns table(id uuid,starts date,ends date,planned date,actual date,due date,reminder date,
  bank_total bigint,month_end numeric,remainder numeric,paid numeric,posted numeric,unpaid numeric)
language sql stable set search_path='' as $$
  with active as (
    select * from private.od_statement_active e
    where e.facility=p_facility and e.business_day<=p_as_of
  ), schedule as (
    select distinct on (statement_id) statement_id,actual_notice,due_on,remind_on,bank_total
    from active where kind in ('STATEMENT','SCHEDULE')
    order by statement_id,business_day desc,ordinal desc
  ), amounts as (
    select statement_id,
      coalesce(sum(amount_vnd) filter (where kind='MONTH_END'),0) as first_part,
      coalesce(sum(amount_vnd) filter (where kind='REMAINDER'),0) as last_part,
      coalesce(sum(amount_vnd) filter (where delta<0),0) as payments
    from active group by statement_id
  )
  select e.id,e.business_day,e.through_day,e.planned_notice,s.actual_notice,s.due_on,s.remind_on,
    case when s.actual_notice is null or s.actual_notice<=p_as_of then s.bank_total end,
    a.first_part,a.last_part,a.payments,a.first_part+a.last_part,a.first_part+a.last_part-a.payments
  from active e join schedule s on s.statement_id=e.id join amounts a on a.statement_id=e.id
  where e.kind='STATEMENT'
$$;

-- A single live thread per recipient and statement. The writer takes the
-- facility lock too, so a scheduler cannot revive a just-paid obligation.
create function private.sync_od_statement(p_facility uuid,p_day date,p_generate boolean)
returns integer language plpgsql set search_path='' as $$
declare
  item record;
  changed integer;
  total integer := 0;
  details text;
  heading text;
  prefix text := 'OVERDRAFT_INTEREST:' || p_facility || ':';
begin
  update public.notifications n set superseded_at=now(),updated_at=now()
    where n.type='OVERDRAFT_INTEREST' and n.thread_key like prefix || '%'
      and n.superseded_at is null and n.notification_date<=p_day
      and not exists (
        select from private.od_statement_state(p_facility,p_day) s
        where n.thread_key=prefix || s.id || ':' || n.user_id
          and s.unpaid>0 and s.reminder<=p_day
      );

  for item in
    select s.*,o.product from private.od_statement_state(p_facility,p_day) s
    join private.overdraft_entries o on o.id=p_facility
    where s.unpaid>0 and s.reminder<=p_day
  loop
    heading := case when item.due<p_day then 'Quá hạn trả lãi thấu chi'
      when item.due=p_day then 'Đến hạn trả lãi thấu chi' else 'Nhắc trả lãi thấu chi' end;
    details := case item.product when 'SHOPCASH' then 'ShopCash' else 'MyCash' end
      || ' · ' || to_char(item.starts,'DD/MM/YYYY') || '–' || to_char(item.ends,'DD/MM/YYYY')
      || E'\nLãi còn phải trả · ' || replace(to_char(item.unpaid,'FM999,999,999,999,999,999,999,999,990'),',','.') || ' đ'
      || E'\nHạn thanh toán · ' || to_char(item.due,'DD/MM/YYYY');

    insert into public.notifications as n
      (user_id,type,notification_date,title,body,idempotency_key,thread_key,obligation_date,revision)
    select p.user_id,'OVERDRAFT_INTEREST',p_day,heading,details,k.key || ':' || v.rev,k.key,item.due,v.rev
    from public.profiles p
    cross join lateral (select prefix || item.id || ':' || p.user_id as key) k
    cross join lateral (
      select coalesce(max(h.revision),0)+1 as rev from public.notifications h where h.type='OVERDRAFT_INTEREST' and h.thread_key=k.key
    ) v
    where p.is_active and (p_generate or exists (
      select from public.notifications cur where cur.thread_key=k.key and cur.superseded_at is null
    ))
    on conflict (thread_key) where superseded_at is null and thread_key is not null
    do update set title=excluded.title,body=excluded.body,obligation_date=excluded.obligation_date,
      revision=n.revision+1,notification_date=p_day,read_at=null,updated_at=now()
    where n.notification_date<=p_day and (n.title,n.body) is distinct from (excluded.title,excluded.body);
    get diagnostics changed = row_count;
    total := total + changed;
  end loop;
  return total;
end;
$$;
create index notifications_od_thread on public.notifications(thread_key,revision desc)
  where type='OVERDRAFT_INTEREST';
create trigger expire_od_deliveries after update of revision,superseded_at,read_at
  on public.notifications for each row when (new.type='OVERDRAFT_INTEREST')
  execute function private.expire_interest_deliveries();

create or replace function public.generate_due_notifications(p_notification_date date)
returns integer language plpgsql security definer set search_path='' as $$
declare
  total integer;
  fid uuid;
begin
  total := private.sync_due_cards(p_notification_date,false);
  total := total + private.sync_principal_wait(p_notification_date);
  for fid in select o.id from private.overdraft_entries o
    where o.kind='OPEN' and exists (select from private.overdraft_statement_entries e
      where e.facility=o.id and e.kind='STATEMENT' and e.business_day<=p_notification_date)
    order by o.id for share of o
  loop
    total := total + private.sync_od_statement(fid,p_notification_date,true);
  end loop;
  return total;
end;
$$;

revoke all on function private.od_notice_date,private.od_statement_state,private.sync_od_statement
  from public,anon,authenticated,service_role;

create function private.record_overdraft_statement(
  p_id uuid,p_facility uuid,p_kind text,p_day date,p_statement uuid,p_through date,p_notice_month date,
  p_notice_day integer,p_actual_notice date,p_due date,p_reminder date,p_bank_total numeric,
  p_amount_vnd numeric,p_bank_ref text,p_reversal_of uuid,p_reason text
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  uid uuid := auth.uid();
  today date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
  opening private.overdraft_entries;
  prior private.overdraft_statement_entries;
  sid uuid := case when p_kind='STATEMENT' then p_id else p_statement end;
  is_amount boolean := p_kind in ('MONTH_END','REMAINDER','PAYMENT','AUTO_PAYMENT');
  ref text := upper(btrim(p_bank_ref));
  planned date;
  start_day date;
  end_day date;
begin
  perform private.require_writer();
  if uid is null then raise insufficient_privilege; end if;
  if current_setting('transaction_isolation') not in ('read committed','read uncommitted') then
    raise exception 'Statement posting requires read committed' using errcode='25000';
  end if;
  if p_id is null or p_facility is null or p_day is null or p_day not between date '1900-01-01' and today
    or p_kind is null or p_kind not in ('CONFIG','STATEMENT','SCHEDULE','MONTH_END','REMAINDER','PAYMENT','AUTO_PAYMENT','REVERSE')
    or (p_kind<>'REVERSE' and (p_kind in ('CONFIG','STATEMENT')) <> (p_statement is null))
    or (p_kind='CONFIG') <> (p_notice_day is not null) or p_notice_day not between 1 and 31
    or (p_kind='STATEMENT') <> (p_through is not null) or p_through not between p_day and p_day+366
    or (p_kind='STATEMENT') <> (p_notice_month is not null)
    or p_notice_month not between date '1900-01-01' and date '9999-12-01' or extract(day from p_notice_month) <> 1
    or (p_kind not in ('STATEMENT','SCHEDULE') and
        num_nonnulls(p_actual_notice,p_due,p_reminder,p_bank_total)>0)
    or p_actual_notice not between date '1900-01-01' and today
    or p_due not between date '1900-01-01' and date '9999-12-31'
    or (p_reminder is not null and (p_due is null or not isfinite(p_reminder) or p_reminder>p_due))
    or p_bank_total not between 0 and 9223372036854775807 or trunc(p_bank_total)<>p_bank_total
    or is_amount <> (p_amount_vnd is not null) or is_amount <> (ref is not null)
    or p_amount_vnd not between 1 and 9223372036854775807 or trunc(p_amount_vnd)<>p_amount_vnd
    or length(ref) not between 1 and 120 or ref ~ '[[:cntrl:]]'
    or (p_kind='REVERSE') <> (p_reversal_of is not null)
    or p_reason is null or length(p_reason)>500 or (p_kind='REVERSE' and btrim(p_reason)='')
  then raise exception 'Invalid statement input' using errcode='22023'; end if;

  perform private.lock_idempotency_key('od_statement',p_id::text);
  select * into prior from private.overdraft_statement_entries where id=p_id;
  if found then
    if (prior.actor,prior.facility,prior.kind,prior.business_day,prior.statement_id,prior.through_day,
        date_trunc('month',prior.planned_notice::timestamp)::date,prior.notice_day,prior.actual_notice,
        prior.due_on,prior.remind_on,prior.bank_total,prior.amount_vnd,prior.bank_ref,prior.reversal_of,prior.reason)
      is distinct from
       (uid,p_facility,p_kind,p_day,sid,p_through,p_notice_month,p_notice_day,p_actual_notice,
        p_due,p_reminder,p_bank_total,p_amount_vnd,ref,p_reversal_of,btrim(p_reason)) then
      raise exception 'Statement request conflict' using errcode='23505';
    end if;
    return p_id;
  end if;

  select * into opening from private.overdraft_entries where id=p_facility and kind='OPEN' for update;
  if not found or p_day<opening.business_day then
    raise exception 'Unknown facility or invalid day' using errcode='23514';
  end if;
  if p_kind='CONFIG' then
    if exists (select from private.od_statement_active where facility=p_facility
      and kind='CONFIG' and business_day=p_day) then
      raise exception 'Notice day already configured on this day' using errcode='23514';
    end if;
  elsif p_kind='REVERSE' then
    perform 1 from private.od_statement_active where id=p_reversal_of and facility=p_facility
      and statement_id is not distinct from sid and business_day=p_day;
    if not found or (p_reversal_of=sid and exists (
      select from private.od_statement_active where statement_id=sid and id<>sid
    )) then raise exception 'Invalid statement reversal' using errcode='23514'; end if;
  elsif p_kind='STATEMENT' then
    if exists (select from private.od_statement_active e where e.facility=p_facility and e.kind='STATEMENT'
      and e.business_day<=p_through and e.through_day>=p_day) then
      raise exception 'Overlapping statement periods' using errcode='23514';
    end if;
    select private.od_notice_date(p_notice_month,e.notice_day) into planned
      from private.od_statement_active e where e.facility=p_facility and e.kind='CONFIG'
        and e.business_day<=private.od_notice_date(p_notice_month,e.notice_day)
      order by e.business_day desc,e.ordinal desc limit 1;
    if planned is null or planned<p_day then
      raise exception 'Missing or invalid notice calendar' using errcode='23514';
    end if;
    start_day := p_day;
  else
    select business_day,through_day into start_day,end_day from private.od_statement_active
      where id=sid and facility=p_facility and kind='STATEMENT';
    if not found or p_day<start_day then
      raise exception 'Unknown statement or invalid day' using errcode='23514';
    end if;
    if is_amount then
      if exists (select from private.od_statement_active where facility=p_facility and bank_ref=ref) then
        raise exception 'Bank reference already posted' using errcode='23505';
      end if;
      if p_kind in ('MONTH_END','REMAINDER') and not exists (
        select from private.overdraft_effective where facility=p_facility and kind='DRAW'
          and business_day<=least(p_day,end_day)
      ) then raise exception 'No draw for interest charge' using errcode='23514'; end if;
    end if;
  end if;
  if p_actual_notice<start_day or p_due<start_day or p_reminder<start_day or p_due<p_actual_notice then
    raise exception 'Invalid statement dates' using errcode='22007';
  end if;

  insert into private.overdraft_statement_entries(id,facility,actor,kind,business_day,statement_id,
    through_day,notice_day,planned_notice,actual_notice,due_on,remind_on,bank_total,amount_vnd,bank_ref,reversal_of,reason)
  values(p_id,p_facility,uid,p_kind,p_day,sid,p_through,p_notice_day,planned,p_actual_notice,p_due,p_reminder,
    p_bank_total,p_amount_vnd,ref,p_reversal_of,btrim(p_reason));

  -- Reconcile at every end of day so backdated corrections cannot create a
  -- payment before the corresponding posted amount. A bank total is evidence,
  -- not an extra charge. The same applies to an automatic payment.
  if sid is not null and (is_amount or p_kind='REVERSE') and exists (
    select from (
      select sum(sum(delta)) over (order by business_day) as outstanding
      from private.od_statement_active where statement_id=sid and delta is not null group by business_day
    ) days where outstanding<0
  ) then raise exception 'Payment exceeds posted interest' using errcode='23514'; end if;
  if sid is not null and exists (
    select from public.notifications n where n.type='OVERDRAFT_INTEREST' and n.superseded_at is null
    and n.thread_key='OVERDRAFT_INTEREST:' || p_facility || ':' || sid || ':' || n.user_id
  ) then perform private.sync_od_statement(p_facility,today,false); end if;
  return p_id;
end;
$$;

create function public.record_overdraft_statement(
  p_id uuid,p_facility uuid,p_kind text,p_day date,p_statement uuid default null,
  p_through date default null,p_notice_month date default null,p_notice_day integer default null,
  p_actual_notice date default null,p_due date default null,p_reminder date default null,
  p_bank_total numeric default null,p_amount_vnd numeric default null,p_bank_ref text default null,
  p_reversal_of uuid default null,p_reason text default ''
) returns uuid language sql security invoker set search_path=''
  return private.record_overdraft_statement(p_id,p_facility,p_kind,p_day,p_statement,p_through,p_notice_month,
    p_notice_day,p_actual_notice,p_due,p_reminder,p_bank_total,p_amount_vnd,p_bank_ref,p_reversal_of,p_reason);

-- A principal correction cannot erase the only draw supporting a charge.
create function private.guard_od_charges()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if exists (
    select from private.od_statement_active c join private.od_statement_active s on s.id=c.statement_id
    where c.facility=new.facility and c.kind in ('MONTH_END','REMAINDER')
      and not exists (select from private.overdraft_effective e where e.facility=c.facility
        and e.kind='DRAW' and e.business_day<=least(c.business_day,s.through_day))
  ) then raise exception 'Reverse dependent charges first' using errcode='23514'; end if;
  return new;
end;
$$;
revoke all on function private.guard_od_charges from public,anon,authenticated,service_role;
create trigger protect_od_charges after insert on private.overdraft_entries
  for each row when (new.kind='REVERSE') execute function private.guard_od_charges();

create function private.read_overdraft_statements(p_facility uuid,p_as_of date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  opening private.overdraft_entries;
  config_day integer;
  result jsonb;
begin
  perform private.require_active_user();
  if auth.uid() is null then raise insufficient_privilege; end if;
  select * into opening from private.overdraft_entries where id=p_facility and kind='OPEN';
  if not found or p_as_of is null or p_as_of not between opening.business_day and (now() at time zone 'Asia/Ho_Chi_Minh')::date then
    raise exception 'Unknown facility or invalid reporting date' using errcode='22023';
  end if;
  select notice_day into config_day from private.od_statement_active where facility=p_facility
    and kind='CONFIG' and business_day<=p_as_of order by business_day desc,ordinal desc limit 1;

  -- Price each non-overlapping statement against the same C147 spans. Grace
  -- is counted once from first use, even across a statement boundary.
  with statements as (
    select * from private.od_statement_state(p_facility,p_as_of)
  ), spans as (
    select * from private.overdraft_spans(opening.business_day,p_as_of) where facility=p_facility
  ), estimates as (
    select s.id,div(coalesce(sum(d.used_vnd*d.annual_percent*
      greatest(0,least(s.ends,d.through_day)-greatest(s.starts,d.from_day,d.first_draw+opening.grace_days)+1)
    ),0)+50*opening.day_basis,100*opening.day_basis) as estimate
    from statements s left join spans d on d.from_day<=s.ends and s.starts<=d.through_day group by s.id
  )
  select jsonb_build_object(
    'facility',p_facility,'asOf',p_as_of,'noticeDay',config_day,
    'unpaidVnd',coalesce(sum(s.unpaid),0)::text,
    'statements',coalesce(jsonb_agg(jsonb_build_object(
      'id',s.id,'from',s.starts,'through',s.ends,'estimatedThrough',least(s.ends,p_as_of),
      'plannedNotice',s.planned,'actualNotice',case when s.actual<=p_as_of then s.actual end,
      'dueOn',s.due,'remindOn',s.reminder,'estimatedVnd',e.estimate::text,
      'monthEndVnd',s.month_end::text,'remainderVnd',s.remainder::text,
      'postedVnd',s.posted::text,'bankTotalVnd',s.bank_total::text,
      'postedMinusEstimateVnd',(s.posted-e.estimate)::text,
      'postedMinusBankVnd',(s.posted-s.bank_total)::text,
      'paidVnd',s.paid::text,'unpaidVnd',s.unpaid::text,
      'bankComparison',case when s.bank_total is null then 'UNKNOWN' when s.posted=s.bank_total then 'MATCH' else 'MISMATCH' end,
      'overdue',coalesce(s.unpaid>0 and s.due<p_as_of,false)
    ) order by s.starts desc),'[]'::jsonb),
    'entries',(select coalesce(jsonb_agg(jsonb_build_object(
      'id',h.id,'statementId',h.statement_id,'kind',h.kind,'day',h.business_day,
      'amountVnd',h.amount_vnd::text,'bankRef',h.bank_ref,'reversalOf',h.reversal_of,
      'noticeDay',h.notice_day,'dueOn',h.due_on,'remindOn',h.remind_on,
      'actualNotice',case when h.actual_notice<=p_as_of then h.actual_notice end,
      'bankTotalVnd',case when h.actual_notice is null or h.actual_notice<=p_as_of then h.bank_total::text end,
      'reason',h.reason,'createdAt',h.created_at
    ) order by h.ordinal desc),'[]'::jsonb) from private.overdraft_statement_entries h
      where h.facility=p_facility and h.business_day<=p_as_of)
  ) into result from statements s join estimates e on e.id=s.id;
  return result;
end;
$$;
create function public.read_overdraft_statements(p_facility uuid,p_as_of date)
returns jsonb language sql stable security invoker set search_path=''
  return private.read_overdraft_statements(p_facility,p_as_of);
revoke all on function private.record_overdraft_statement,public.record_overdraft_statement,
  private.read_overdraft_statements,public.read_overdraft_statements from public,anon,authenticated,service_role;
grant execute on function private.record_overdraft_statement,public.record_overdraft_statement,
  private.read_overdraft_statements,public.read_overdraft_statements to authenticated;

-- Bank-posted interest is recognized on its posting date. Only cleared
-- payments change cash profit, cash flow and the counterparty's paid total.
create view private.od_statement_flows with (security_invoker=true) as
select o.counterparty_id,e.business_day,greatest(e.delta,0) as posted,greatest(-e.delta,0) as paid
from private.od_statement_active e join private.overdraft_entries o on o.id=e.facility
join public.counterparties c on c.id=o.counterparty_id and not c.is_test_data
where e.delta is not null;
revoke all on private.od_statement_flows from public,anon,authenticated,service_role;

-- Extend the same aggregates in the current and fallback dashboard RPCs.
-- Reject drift rather than silently producing different reports.
do $patch$
declare
  fn regprocedure;
  definition text;
  anchor text;
  is_bundle boolean;
begin
  foreach fn in array array[
    'public.get_management_dashboard(date,date)'::regprocedure,
    'public.get_management_dashboard_bundle_v4(date,date,date,date,date,date)'::regprocedure,
    'public.get_management_dashboard_bundle_v5(date,date,date,date,date,date,date,date,date)'::regprocedure,
    'private.get_management_flow_comparison(date,date)'::regprocedure
  ] loop
    definition := pg_get_functiondef(fn);
    is_bundle := position('previous_interest_paid' in definition)>0;
    anchor := E'into interest_collected, interest_paid, expenses_paid\n  from effective;';
    if array_length(string_to_array(definition,anchor),1)<>2 then raise exception 'C148 totals drift %',fn; end if;
    definition := replace(definition,'interest_paid bigint','interest_paid numeric');
    definition := replace(definition,'borrowing_accrued bigint','borrowing_accrued numeric');
    definition := replace(definition,anchor,anchor || $body$
  select interest_paid+coalesce(sum(f.paid),0),borrowing_accrued+coalesce(sum(f.posted),0)
  into interest_paid,borrowing_accrued from private.od_statement_flows f
  where f.business_day between p_period_start and p_period_end;
$body$);
    if is_bundle then
      anchor := E'into previous_interest_collected, previous_interest_paid, previous_expenses_paid\n  from effective;';
      if array_length(string_to_array(definition,anchor),1)<>2 then raise exception 'C148 comparison drift %',fn; end if;
      definition := replace(definition,anchor,anchor || $body$
  select previous_interest_paid+coalesce(sum(f.paid),0),previous_borrowing_accrued+coalesce(sum(f.posted),0)
  into previous_interest_paid,previous_borrowing_accrued from private.od_statement_flows f
  where f.business_day between p_previous_start and p_previous_end;
$body$);
    end if;
    if fn <> 'private.get_management_flow_comparison(date,date)'::regprocedure then
      anchor := '  from monthly;';
      if array_length(string_to_array(definition,anchor),1)<>2 then raise exception 'C148 flow drift %',fn; end if;
      definition := replace(definition,anchor,$body$
  from (
    select m.month_start,m.inflow,m.outflow+coalesce(f.paid,0) as outflow
    from monthly m left join (
      select date_trunc('month',business_day::timestamp)::date as month_start,sum(paid) as paid
      from private.od_statement_flows where business_day between p_period_start and p_period_end
      group by 1
    ) f using (month_start)
  ) combined_months;
$body$);
    end if;
    execute definition;
  end loop;
  definition := pg_get_functiondef('public.list_counterparties_with_financials(date)'::regprocedure);
  anchor := 'coalesce(interest_financials.interest_paid_vnd, 0)::text';
  if array_length(string_to_array(definition,anchor),1)<>2
    or array_length(string_to_array(definition,'  left join interest_financials on'),1)<>2
    then raise exception 'C148 counterparty drift'; end if;
  definition := replace(definition,anchor,
    '(coalesce(interest_financials.interest_paid_vnd, 0)+coalesce(od_paid.paid,0))::text');
  execute replace(definition,'  left join interest_financials on',$body$
  left join (
    select counterparty_id,sum(paid) as paid from private.od_statement_flows
    where business_day<=p_as_of_date group by counterparty_id
  ) od_paid on od_paid.counterparty_id=counterparty.id
  left join interest_financials on$body$);
end;
$patch$;
commit;
