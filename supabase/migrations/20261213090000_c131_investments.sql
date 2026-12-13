-- A project's opening entry and all subsequent events form an append-only journal.
create table private.investment_entries (
  id uuid primary key,
  actor uuid not null references public.profiles(user_id),
  project uuid not null references private.investment_entries(id),
  kind text not null check (kind in ('project','fund','return','period','receipt','deposit_rate','loan_rate','borrow','repay','interest','reverse')),
  day date not null,
  until_day date,
  amount bigint,
  rate numeric,
  target uuid references private.investment_entries(id),
  note text not null,
  created_at timestamptz not null default clock_timestamp()
);
alter table private.investment_entries enable row level security;
revoke all on private.investment_entries from public, anon, authenticated, service_role;
create trigger investment_audit after insert on private.investment_entries
  for each row execute function private.write_audit_log('id');
create index investment_history on private.investment_entries(actor,project,day);
create unique index investment_single_reversal on private.investment_entries(target) where kind='reverse';

create view private.investment_active with (security_invoker=true) as
select e.* from private.investment_entries e
where e.kind <> 'reverse' and not exists (
  select from private.investment_entries r where r.kind='reverse' and r.target=e.id
);
revoke all on private.investment_active from public, anon, authenticated, service_role;

create function public.record_investment(
  p_id uuid, p_kind text, p_day date, p_project uuid default null,
  p_amount bigint default null, p_rate numeric default null, p_until date default null,
  p_target uuid default null, p_note text default ''
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  uid uuid := auth.uid();
  pid uuid := coalesce(p_project,p_id);
  old_entry private.investment_entries;
  linked private.investment_entries;
  today date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
begin
  if private.current_app_role() is distinct from 'OWNER' then raise insufficient_privilege; end if;
  if p_id is null or p_kind is null or p_day is null or p_day not between date '1900-01-01' and today
    or (p_kind='project') <> (p_project is null)
    or (p_kind in ('fund','return','period','receipt','borrow','repay','interest')) <> (p_amount is not null)
    or p_amount <= 0 or (p_kind in ('deposit_rate','loan_rate')) <> (p_rate is not null)
    or p_rate not between 0 and 100 or scale(p_rate)>6
    or (p_kind='period') <> (p_until is not null) or p_until not between p_day and today
    or (p_kind in ('receipt','reverse')) <> (p_target is not null)
    or p_note is null or length(p_note)>500 or (p_kind in ('project','reverse') and btrim(p_note)='')
    or (p_kind='project' and length(p_note)>120)
  then raise exception 'invalid_entry'; end if;

  -- Serialize the owner's operations, including retried creates and backdated corrections.
  perform 1 from public.profiles where user_id=uid for update;
  select * into old_entry from private.investment_entries where id=p_id;
  if found then
    if (old_entry.actor,old_entry.project,old_entry.kind,old_entry.day,old_entry.amount,old_entry.rate,old_entry.until_day,old_entry.target,old_entry.note)
      is distinct from (uid,pid,p_kind,p_day,p_amount,p_rate,p_until,p_target,btrim(p_note))
    then raise exception 'request_conflict'; end if;
    return p_id;
  end if;
  if p_kind <> 'project' and not exists (
    select from private.investment_active where actor=uid and id=pid and kind='project'
  ) then raise exception 'invalid_project'; end if;
  if p_target is not null then
    select * into linked from private.investment_active where project=pid and id=p_target;
    if not found or linked.kind='project' or (p_kind='receipt' and
      (linked.kind <> 'period' or p_day<linked.until_day)) then raise exception 'invalid_target'; end if;
    if p_kind='reverse' and exists(select from private.investment_active where target=p_target)
      then raise exception 'linked_receipts'; end if;
  end if;
  if p_kind='period' and exists(select from private.investment_active where project=pid
    and kind='period' and day<=p_until and until_day>=p_day) then raise exception 'period_overlap'; end if;
  if p_rate is not null and exists(select from private.investment_active where project=pid
    and kind=p_kind and day=p_day) then raise exception 'duplicate_rate'; end if;

  insert into private.investment_entries(id,actor,project,kind,day,until_day,amount,rate,target,note)
  values(p_id,uid,pid,p_kind,p_day,p_until,p_amount,p_rate,p_target,btrim(p_note));
  if p_kind='receipt' and (select sum(amount) from private.investment_active where target=p_target)>linked.amount
    then raise exception 'excess_receipt'; end if;
  if exists (
    select from (
      select sum(case kind when 'fund' then amount when 'return' then -amount else 0 end) over w capital,
             sum(case kind when 'borrow' then amount when 'repay' then -amount else 0 end) over w debt
      from private.investment_active where project=pid
      window w as (order by day range unbounded preceding)
    ) balances where capital<0 or debt<0
  ) then raise exception 'negative_balance'; end if;
  return p_id;
end $$;

-- Split only at changes in end-of-day capital or deposit rate. Round once per period.
create function private.investment_benchmark(pid uuid, first_day date, last_day date)
returns numeric language sql stable set search_path='' as $$
  with changes as (
    select first_day as d union
    select day from private.investment_active where project=pid and day between first_day and last_day
      and kind in ('fund','return','deposit_rate')
  ), segments as (
    select lead(d,1,last_day+1) over(order by d)-d as days,
      coalesce((select sum(case when kind='fund' then amount else -amount end)
        from private.investment_active where project=pid and kind in ('fund','return') and day<=d),0) capital,
      (select rate from private.investment_active where project=pid and kind='deposit_rate'
        and day<=d order by day desc limit 1) rate
    from changes
  )
  select case when bool_or(capital>0 and rate is null) then null
    else round(sum(days*capital*coalesce(rate,0))/36500) end from segments
$$;
revoke all on function private.investment_benchmark from public, anon, authenticated, service_role;

create function public.read_investments() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if private.current_app_role() is distinct from 'OWNER' then raise insufficient_privilege; end if;
  return (
    with active as materialized (
      select * from private.investment_active where actor=auth.uid()
    ), balances as (
      select project, grouping(project) as overall,
        coalesce(sum(amount) filter(where kind='fund'),0) as funded,
        coalesce(sum(amount) filter(where kind='return'),0) as returned,
        coalesce(sum(amount) filter(where kind='period'),0) as allocated,
        coalesce(sum(amount) filter(where kind='receipt'),0) as received,
        coalesce(sum(amount) filter(where kind='borrow'),0) as borrowed,
        coalesce(sum(amount) filter(where kind='repay'),0) as repaid,
        coalesce(sum(amount) filter(where kind='interest'),0) as paid
      from active group by grouping sets ((project),())
    ), totals as (
      select project,overall,jsonb_build_object(
        'funded',funded::text,'returned',returned::text,'capital',(funded-returned)::text,
        'allocated',allocated::text,'received',received::text,'pending',(allocated-received)::text,
        'debt',(borrowed-repaid)::text,'interest',paid::text,'net',(received-paid)::text
      ) as summary from balances
    ), history as (
      select e.*, r.id is not null as reversed,
        case when e.kind='period' and r.id is null then
          private.investment_benchmark(e.project,e.day,e.until_day) end benchmark,
        case when e.kind='period' and r.id is null then e.amount-
          coalesce((select sum(amount) from active where target=e.id),0) end remaining
      from private.investment_entries e left join private.investment_entries r on r.target=e.id and r.kind='reverse'
      where e.actor=auth.uid() and e.kind<>'project'
    )
    select jsonb_build_object('summary',(select summary from totals where overall=1),
      'projects',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'name',p.note,'summary',t.summary,
        'entries',coalesce((select jsonb_agg(jsonb_build_object('id',h.id,'kind',h.kind,'day',h.day,
          'until',h.until_day,'note',h.note,'rate',h.rate::text,'amount',h.amount::text,'target',h.target,
          'reversed',h.reversed,'remaining',h.remaining::text,'benchmark',h.benchmark::text,
          'difference',(h.amount-h.benchmark)::text) order by h.day desc,h.created_at desc)
          from history h where h.project=p.id),'[]'::jsonb)) order by p.created_at desc)
        from active p join totals t on t.project=p.id where p.kind='project'),'[]'::jsonb))
  );
end $$;
revoke all on function public.record_investment, public.read_investments from public, anon, authenticated, service_role;
grant execute on function public.record_investment, public.read_investments to authenticated;
