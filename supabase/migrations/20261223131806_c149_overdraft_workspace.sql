begin;

-- Revisions change even for a reversal restoring the original balance.
create function private.od_ui_version(fid uuid) returns text
language sql stable set search_path='' as $$
  select case when fid is null then
    (select count(*)::text from private.overdraft_entries where kind='OPEN')
  else
    (select count(*)::text from private.overdraft_entries where facility=fid) || ':' ||
    (select count(*)::text from private.overdraft_statement_entries where facility=fid)
  end
$$;

-- One snapshot for balances, terms, both journals and optional read-only
-- comparison. No conversion target, migration command or synthetic repayment.
create function private.overdraft_workspace(p_facility uuid,p_loan uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  today date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
  book jsonb;
  selected uuid;
  history jsonb;
  billing jsonb;
  comparison jsonb;
  loans jsonb;
  banks jsonb;
  old_loan public.loans;
  writer boolean;
begin
  perform private.require_active_user();
  if auth.uid() is null then raise insufficient_privilege; end if;
  writer := private.can_write();
  book := private.read_overdrafts(date_trunc('month',today::timestamp)::date,today);
  selected := coalesce(p_facility,(book#>>'{facilities,0,id}')::uuid);
  if selected is not null then
    billing := private.read_overdraft_statements(selected,today);
    select jsonb_agg(jsonb_build_object(
      'id',e.id,'kind',e.kind,'day',e.business_day,'amountVnd',e.amount_vnd::text,
      'rate',e.annual_percent::text,'reason',e.note,'reversalOf',e.reversal_of,'createdAt',e.created_at
    ) order by e.business_day desc,e.ordinal desc) into history
    from private.overdraft_entries e where e.facility=selected;
  end if;
  select jsonb_agg(jsonb_build_object('id',c.id,'name',c.name) order by c.name,c.id)
    into banks from public.counterparties c where not c.is_test_data and
      (writer or exists (select from private.overdraft_entries o where o.counterparty_id=c.id));
  if writer then
    select jsonb_agg(jsonb_build_object('id',l.id,'name',l.name,'bank',l.counterparty_id,
      'day',l.disbursement_date,'amountVnd',l.original_principal_vnd::text)
      order by l.disbursement_date desc,l.id)
    into loans from public.loans l where l.direction='BORROWING' and l.status<>'SETTLED'
      and l.disbursement_date<=today and not l.is_test_data;
  end if;
  if p_loan is not null then
    perform private.require_writer();
    select * into old_loan from public.loans where id=p_loan and direction='BORROWING'
      and status<>'SETTLED' and disbursement_date<=today and not is_test_data;
    if not found then raise exception 'Ineligible comparison loan' using errcode='22023'; end if;
    select jsonb_build_object('id',old_loan.id,'name',old_loan.name,
      'outstandingVnd',private.calculate_loan_json(p_loan,today)->>'principalOutstandingVnd',
      'entries',jsonb_agg(jsonb_build_object(
        'id',t.id,'kind',t.type,'day',t.transaction_date,'amountVnd',t.amount_vnd::text,
        'reversalOf',t.reversal_of_id,'reason',t.note,'createdAt',t.created_at
      ) order by t.transaction_date,t.created_at,t.id))
      into comparison from public.transactions t where t.loan_id=p_loan and t.transaction_date<=today;
  end if;
  return book || jsonb_build_object('selected',selected,'billing',billing,
    'history',coalesce(history,'[]'),'banks',coalesce(banks,'[]'),'loans',coalesce(loans,'[]'),
    'comparison',comparison,'version',private.od_ui_version(selected),'openVersion',private.od_ui_version(null));
end;
$$;
create function public.overdraft_workspace(p_facility uuid default null,p_loan uuid default null)
returns jsonb language sql stable security invoker set search_path=''
  return private.overdraft_workspace(p_facility,p_loan);

-- Check the version while holding the C147/C148 posting lock. For a retry
-- the original RPC still verifies the actor and every immutable input.
create function private.post_overdraft_ui(p_id uuid,p_facility uuid,p_version text,p_input jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  k text := p_input->>'kind';
  d date := (p_input->>'day')::date;
  ledger boolean := k in ('OPEN','DRAW','REPAY','RATE','CLOSE','REVERSE');
  retry boolean;
  bank uuid;
begin
  perform private.require_writer();
  if auth.uid() is null then raise insufficient_privilege; end if;
  if p_id is null or p_version is null or k is null or (k='OPEN')<>(p_facility is null)
    or current_setting('transaction_isolation') not in ('read committed','read uncommitted')
  then raise exception 'Invalid workspace command' using errcode='22023'; end if;
  -- One UI request ID cannot cross journals, even if the operation is edited.
  perform private.lock_idempotency_key('overdraft_ui',p_id::text);
  if (ledger and exists(select from private.overdraft_statement_entries where id=p_id))
    or (not ledger and exists(select from private.overdraft_entries where id=p_id))
  then raise exception 'Overdraft request conflict' using errcode='23505'; end if;
  perform private.lock_idempotency_key(case when ledger then 'overdraft' else 'od_statement' end,p_id::text);
  if k='OPEN' then
    perform private.lock_idempotency_key('overdraft_ui','open');
    bank := (p_input->>'bank')::uuid;
  else
    select counterparty_id into bank from private.overdraft_entries
      where id=p_facility and kind='OPEN' for update;
    if not found then raise exception 'Unknown facility' using errcode='22023'; end if;
  end if;
  retry := case when ledger then exists(select from private.overdraft_entries where id=p_id)
    else exists(select from private.overdraft_statement_entries where id=p_id) end;
  if not retry then
    if p_version is distinct from private.od_ui_version(p_facility) then
      raise exception 'Overdraft snapshot changed' using errcode='PT409';
    end if;
    if k='OPEN' and exists (
      select from private.overdraft_entries o where o.counterparty_id=bank and o.product=p_input->>'product'
        and not exists(select from private.overdraft_effective c where c.facility=o.id and c.kind='CLOSE')
    ) then raise exception 'Facility already open' using errcode='23505'; end if;
    if k='DRAW' and exists (
      select from public.loans l where l.direction='BORROWING' and l.status<>'SETTLED' and not l.is_test_data
        and l.counterparty_id=bank and l.disbursement_date=d and l.original_principal_vnd=(p_input->>'amount')::numeric
    ) then raise exception 'Possible duplicate loan' using errcode='23514'; end if;
  end if;
  if ledger then
    return private.record_overdraft(p_id,k,d,p_facility,(p_input->>'amount')::numeric,
      (p_input->>'rate')::numeric,(p_input->>'bank')::uuid,p_input->>'product',
      (p_input->>'basis')::integer,(p_input->>'grace')::integer,(p_input->>'target')::uuid,
      coalesce(p_input->>'note',''));
  end if;
  return private.record_overdraft_statement(p_id,p_facility,case when k='UNDO_LINE' then 'REVERSE' else k end,
    d,(p_input->>'statement')::uuid,(p_input->>'through')::date,(p_input->>'month')::date,
    (p_input->>'noticeDay')::integer,(p_input->>'actual')::date,(p_input->>'due')::date,
    (p_input->>'reminder')::date,(p_input->>'total')::numeric,(p_input->>'amount')::numeric,
    p_input->>'reference',(p_input->>'target')::uuid,coalesce(p_input->>'note',''));
end;
$$;
create function public.post_overdraft_ui(p_id uuid,p_facility uuid,p_version text,p_input jsonb)
returns uuid language sql security invoker set search_path=''
  return private.post_overdraft_ui(p_id,p_facility,p_version,p_input);

revoke all on function private.od_ui_version,private.overdraft_workspace,public.overdraft_workspace,
  private.post_overdraft_ui,public.post_overdraft_ui from public,anon,authenticated,service_role;
grant execute on function private.overdraft_workspace,public.overdraft_workspace,
  private.post_overdraft_ui,public.post_overdraft_ui to authenticated;
commit;
