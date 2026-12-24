begin;

-- Protect the same boundaries from older RPCs. Cash payments remain allowed.
create function private.guard_wait_conflict()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  target uuid;
  state public.principal_wait_events;
begin
  if tg_table_name = 'loans' then target := new.id; else target := new.loan_id; end if;
  state := private.wait_state(target);
  if state.id is null then return new; end if;
  if tg_table_name = 'loans' then
    if (old.disbursement_date,old.interest_cycle_days,old.initial_daily_rate_percent,old.original_principal_vnd,old.term_days)
      is not distinct from
       (new.disbursement_date,new.interest_cycle_days,new.initial_daily_rate_percent,new.original_principal_vnd,new.term_days)
      then return new; end if;
  elsif tg_table_name = 'loan_lifecycle_events' then
    if new.event_type = 'SETTLEMENT' and new.effective_date >= state.effective_date - (case when state.operation = 'RESUME' then 0 else 1 end) then return new; end if;
    if state.operation = 'RESUME' and new.effective_date >= state.effective_date then return new; end if;
  elsif tg_table_name in ('loan_principal_restructures','loan_interest_cycle_resets') then
    if state.operation = 'RESUME' and new.effective_date >= state.effective_date then return new; end if;
  end if;
  raise exception 'Conflicting principal wait timeline' using errcode='23514';
end;
$$;
revoke all on function private.guard_wait_conflict() from public,anon,authenticated;
create trigger wait_terms before update of disbursement_date,interest_cycle_days,initial_daily_rate_percent,original_principal_vnd,term_days
  on public.loans for each row execute function private.guard_wait_conflict();
create trigger wait_lifecycle before insert on public.loan_lifecycle_events for each row execute function private.guard_wait_conflict();
create trigger wait_restructure before insert on public.loan_principal_restructures for each row execute function private.guard_wait_conflict();
create trigger wait_reset before insert on public.loan_interest_cycle_resets for each row execute function private.guard_wait_conflict();
create trigger wait_opening before insert on public.legacy_loan_onboardings for each row execute function private.guard_wait_conflict();

-- A null expected token only previews. Confirmations repeat the calculation
-- under the loan lock, binding the operation to the exact preview and actor.
create function private.change_principal_wait(
  p_loan_id uuid, p_key uuid, p_operation text, p_date date, p_mode text,
  p_day integer, p_once date, p_expected text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  today date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
  actor uuid := auth.uid();
  loan public.loans;
  current_state public.principal_wait_events;
  previous_state public.principal_wait_events;
  existing public.principal_wait_events;
  ranges datemultirange;
  start_wait date;
  configured date := today;
  effective date;
  request_data jsonb;
  before_calc jsonb;
  after_calc jsonb;
  result jsonb;
  token text;
  version_no integer;
  target_id uuid;
begin
  perform private.require_writer();
  if actor is null then raise exception 'Login required' using errcode='42501'; end if;
  if p_operation is null or p_operation not in ('PAUSE','RESUME','UNDO','REMINDER')
     or p_key is null or p_mode is null or p_mode not in ('MONTHLY','OFF','ONCE')
     or (p_operation in ('PAUSE','RESUME')) <> (p_date is not null)
     or (p_mode='MONTHLY') <> (p_day is not null) or (p_mode='ONCE') <> (p_once is not null)
     or p_day not between 1 and 31 or (p_operation in ('UNDO','RESUME') and p_mode <> 'OFF')
     or not isfinite(p_date) or not isfinite(p_once)
    then raise exception 'Invalid wait request' using errcode='22023'; end if;

  request_data := jsonb_build_array(p_loan_id,actor,p_operation,p_date,p_mode,p_day,p_once);
  perform private.lock_idempotency_key('principal_wait',p_key::text);
  select * into existing from public.principal_wait_events where idempotency_key=p_key;
  if found then
    if existing.request <> request_data or existing.preview->>'token' is distinct from p_expected then
      raise exception 'Wait key reused' using errcode='23505';
    end if;
    return existing.preview;
  end if;

  select * into strict loan from public.loans where id=p_loan_id for update;
  if p_date < loan.disbursement_date or p_date > today or p_once < today then
    raise exception 'Invalid wait date' using errcode='22007';
  end if;
  current_state := private.wait_state(p_loan_id);
  select coalesce(max(revision),0)+1 into version_no from public.principal_wait_events where loan_id=p_loan_id;
  ranges := coalesce(current_state.paused_days,'{}'::datemultirange);
  select lower(r) into start_wait from unnest(ranges) r where upper_inf(r);
  before_calc := private.calculate_loan_json(p_loan_id,today);
  if loan.status='SETTLED' or before_calc->>'status' in ('SETTLED','BAD_DEBT') then
    raise exception 'Inactive loan' using errcode='23514';
  end if;

  case p_operation
    when 'PAUSE' then
      if start_wait is not null or p_date < current_state.effective_date
        or (before_calc->>'principalOutstandingVnd')::bigint <= 0 then
        raise exception 'Cannot pause here' using errcode='23514';
      end if;
      effective := p_date + 1;
      ranges := ranges + datemultirange(daterange(effective,null,'[)'));
    when 'RESUME' then
      if start_wait is null or p_date <= start_wait then raise exception 'Invalid resume' using errcode='23514'; end if;
      effective := p_date;
      ranges := ranges - datemultirange(daterange(effective,null,'[)'));
    when 'REMINDER' then
      if start_wait is null then raise exception 'Not waiting' using errcode='23514'; end if;
      effective := start_wait;
    when 'UNDO' then
      if current_state.id is null then raise exception 'Nothing to undo' using errcode='23514'; end if;
      previous_state := private.wait_state(p_loan_id,current_state.revision);
      target_id := current_state.id;
      ranges := coalesce(previous_state.paused_days,'{}'::datemultirange);
      effective := current_state.effective_date;
      p_mode := coalesce(previous_state.reminder_mode,'OFF');
      p_day := previous_state.month_day;
      p_once := previous_state.once_on;
      configured := coalesce(previous_state.configured_on,today);
  end case;
  if p_operation <> 'UNDO' and p_once < effective then
    raise exception 'Reminder before start of wait' using errcode='22007';
  end if;
  if exists(select 1 from public.loan_lifecycle_events e where e.loan_id=p_loan_id
      and (e.effective_date >= effective or (e.event_type='BAD_DEBT_START' and e.effective_date=effective-1))
      and not exists(select 1 from public.loan_settlement_reversals r where r.settlement_event_id=e.id))
    or exists(select 1 from public.loan_principal_restructures s where s.loan_id=p_loan_id and s.effective_date >= effective
      and not exists(select 1 from public.loan_principal_restructure_reversals r where r.restructure_id=s.id))
    or exists(select 1 from public.legacy_loan_onboardings o where o.loan_id=p_loan_id and o.as_of_date >= effective)
    then raise exception 'Wait conflicts with later events' using errcode='23514'; end if;

  after_calc := private.calculate_with_pauses(p_loan_id,today,ranges);
  if (after_calc->>'interestBalanceVnd')::bigint < 0 and
     (after_calc->>'interestBalanceVnd')::bigint < (before_calc->>'interestBalanceVnd')::bigint then
    raise exception 'Wait creates prepaid credit' using errcode='23514';
  end if;
  result := jsonb_build_object('asOf',today,'effective',effective,'operation',p_operation,
    'principal',before_calc->>'principalOutstandingVnd','before',before_calc->>'interestBalanceVnd',
    'after',after_calc->>'interestBalanceVnd',
    'delta',((after_calc->>'interestBalanceVnd')::bigint-(before_calc->>'interestBalanceVnd')::bigint)::text,
    'mode',p_mode,'next',case when p_once is null or p_once >= today then
       private.wait_reminder_on(p_mode,p_day,p_once,greatest(today,configured,effective)) end);
  token := encode(sha256(convert_to(jsonb_build_array(request_data,p_key,version_no,target_id,
    loan.updated_at,before_calc,after_calc,result)::text,'UTF8')),'hex');
  result := result || jsonb_build_object('token',token);
  if p_expected is null then return result; end if;
  if p_expected <> token then raise exception 'Stale wait preview' using errcode='40001'; end if;

  insert into public.principal_wait_events(loan_id,revision,operation,effective_date,paused_days,
    reminder_mode,month_day,once_on,configured_on,reversal_of,request,preview,idempotency_key,created_by)
  values(p_loan_id,version_no,p_operation,effective,ranges,p_mode,p_day,p_once,configured,
    target_id,request_data,result,p_key,actor);
  perform private.rebuild_loan_interest_periods(p_loan_id,today);
  -- Invalidate old amounts immediately; the scheduler creates remaining obligations.
  update public.notifications set superseded_at=now(), updated_at=now()
  where loan_id=p_loan_id and superseded_at is null and
    (type='PRINCIPAL_REMINDER' or (type='INTEREST_DUE' and p_operation <> 'REMINDER'
      and (after_calc->>'interestBalanceVnd')::bigint <= 0));
  return result;
end;
$$;
revoke all on function private.change_principal_wait(uuid,uuid,text,date,text,integer,date,text) from public,anon,authenticated,service_role;
grant execute on function private.change_principal_wait(uuid,uuid,text,date,text,integer,date,text) to authenticated;

create function public.change_principal_wait(
  p_loan_id uuid,p_key uuid,p_operation text,p_date date,p_mode text,
  p_day integer,p_once date,p_expected text default null
) returns jsonb language sql security invoker set search_path = ''
  return private.change_principal_wait(p_loan_id,p_key,p_operation,p_date,p_mode,p_day,p_once,p_expected);
revoke all on function public.change_principal_wait(uuid,uuid,text,date,text,integer,date,text) from public,anon,authenticated,service_role;
grant execute on function public.change_principal_wait(uuid,uuid,text,date,text,integer,date,text) to authenticated;

-- Keep the same occurrence and read state on a partial payment. Cancel
-- outstanding deliveries as soon as the corresponding balance is cleared.
create function private.refresh_wait_cards()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  today date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
  calc jsonb;
  principal bigint;
begin
  if new.transaction_date > today or not exists (
    select 1 from public.principal_wait_events where loan_id=new.loan_id
  ) or not exists (
    select 1 from public.notifications where loan_id=new.loan_id and superseded_at is null
      and type in ('PRINCIPAL_REMINDER','INTEREST_DUE')
  ) then return new; end if;
  calc := private.calculate_loan_json(new.loan_id,today);
  principal := (calc->>'principalOutstandingVnd')::bigint;
  update public.notifications set superseded_at=now(),updated_at=now()
    where loan_id=new.loan_id and superseded_at is null and
      ((type='PRINCIPAL_REMINDER' and principal <= 0) or
       (type='INTEREST_DUE' and (calc->>'interestBalanceVnd')::bigint <= 0));
  update public.notifications set updated_at=now(),
    body=regexp_replace(body,'Dư gốc · [0-9.]+ đ',
      'Dư gốc · ' || replace(to_char(principal,'FM9,999,999,999,999,999,990'),',','.') || ' đ')
    where loan_id=new.loan_id and type='PRINCIPAL_REMINDER' and superseded_at is null;
  return new;
end;
$$;
revoke all on function private.refresh_wait_cards() from public,anon,authenticated,service_role;
create trigger refresh_wait_cards after insert on public.transactions for each row
  when (new.type in ('PRINCIPAL_PAYMENT','INTEREST_PAYMENT','REVERSAL'))
  execute function private.refresh_wait_cards();

-- Principal reminders use an independent occurrence key. Daily runs do not
-- revive a read card or send a second Push for the same calendar occurrence.
create function private.sync_principal_wait(p_date date)
returns integer language plpgsql set search_path = '' as $$
declare
  candidate record;
  balance bigint;
  scheduled date;
  total integer := 0;
  changed integer;
  due_key text;
begin
  for candidate in
    select l.id,l.direction,l.disbursement_date,c.name,w.reminder_mode,w.month_day,w.once_on,w.configured_on,w.paused_days,w.id event_id
    from (select distinct loan_id from public.principal_wait_events) seen
    join public.loans l on l.id=seen.loan_id
    join public.counterparties c on c.id=l.counterparty_id
    left join lateral private.wait_state(l.id) w on true
    where l.disbursement_date <= p_date
    order by l.id for share of l
  loop
    balance := (private.dashboard_loan_state_at(candidate.id,p_date)).principal_outstanding_vnd;
    scheduled := null;
    if balance > 0 and candidate.paused_days @> p_date and p_date >= candidate.configured_on then
      scheduled := private.wait_reminder_on(candidate.reminder_mode,candidate.month_day,candidate.once_on,p_date);
    end if;
    due_key := 'PRINCIPAL_REMINDER:' || candidate.event_id || ':' || p_date || ':';
    update public.notifications n set superseded_at=now(),updated_at=now()
    where n.loan_id=candidate.id and n.type='PRINCIPAL_REMINDER' and n.superseded_at is null
      and n.notification_date <= p_date
      and (balance <= 0 or candidate.reminder_mode is null or candidate.reminder_mode='OFF'
        or (scheduled = p_date and n.notification_date < p_date));
    continue when scheduled is distinct from p_date;
    insert into public.notifications (user_id,loan_id,type,notification_date,title,body,idempotency_key,thread_key,obligation_date)
    select p.user_id,candidate.id,'PRINCIPAL_REMINDER',p_date,
      case candidate.direction when 'LENDING' then 'Nhắc thu gốc' else 'Nhắc trả gốc' end,
      candidate.name || E'\nDư gốc · ' || replace(to_char(balance,'FM9,999,999,999,999,999,990'),',','.') || ' đ'
        || E'\nNhắc theo lịch riêng · Không đổi ngày đáo hạn',
      due_key || p.user_id,due_key || p.user_id,p_date
    from public.profiles p where p.is_active
    on conflict (idempotency_key) do nothing;
    get diagnostics changed = row_count;
    total := total + changed;
  end loop;
  return total;
end;
$$;
revoke all on function private.sync_principal_wait(date) from public,anon,authenticated;
create or replace function public.generate_due_notifications(p_notification_date date)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  changed integer;
begin
  changed := private.sync_due_cards(p_notification_date,false);
  return changed + private.sync_principal_wait(p_notification_date);
end;
$$;
create trigger expire_principal_deliveries after update of revision, superseded_at, read_at
on public.notifications for each row when (new.type = 'PRINCIPAL_REMINDER')
execute function private.expire_interest_deliveries();
commit;
