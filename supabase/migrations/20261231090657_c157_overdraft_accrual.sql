-- C157. Additive read model. Existing dashboards and the two immutable journals
-- keep their C147/C148 semantics until the reporting consumer is upgraded.
begin;

-- Prefix rounding makes adjacent windows telescope, even at a half dong.
-- Use the raw daily weights for allocating a bank total, including fractional
-- rates. Neither side of the ratio is cast to floating point.
create function private.od_round_vnd(numerator numeric, denominator numeric)
returns numeric language sql immutable strict parallel safe set search_path='' as $$
  select div(2*numerator + denominator, 2*denominator)
$$;

-- Only the checked reader below can access this function. One row per
-- statement or uncovered interval, including intervals before the report
-- needed for outstanding balances. No expansion into calendar days.
create function private.od_accrual_parts(p_start date, p_end date, p_as_of date)
returns table(
  facility uuid, statement_id uuid, starts date, ends date, status text,
  estimated numeric, accrued numeric, posted numeric, paid numeric,
  segment_estimate numeric, segment_accrued numeric, segment_posted numeric,
  segment_paid numeric, bank_total numeric
) language sql stable set search_path='' as $$
  with openings as (
    select o.id as facility, o.business_day as opened, o.day_basis
    from private.overdraft_entries o
    join public.counterparties c on c.id=o.counterparty_id and not c.is_test_data
    where o.kind='OPEN' and o.business_day<=p_as_of
  ), statements as (
    select o.facility, s.id, s.starts, s.ends, s.posted, s.paid, s.remainder, s.bank_total
    from openings o cross join lateral private.od_statement_state(o.facility,p_as_of) s
  ), boundaries as (
    select o.facility, o.opened as d from openings o
    union select s.facility, s.starts from statements s
    union select s.facility, s.ends+1 from statements s where s.ends<p_as_of
  ), segments as (
    select b.facility, b.d as lo,
      lead(b.d,1,p_as_of+1) over (partition by b.facility order by b.d)-1 as hi
    from boundaries b
  ), spans as (
    -- Charged days form a suffix after the one-time grace window.
    select d.facility, d.through_day-d.charged_days+1 as lo, d.through_day as hi,
      d.used_vnd*d.annual_percent as weight
    from private.overdraft_spans(date '1900-01-01',p_as_of) d
    where d.charged_days>0
  ), weights as (
    select g.facility,g.lo,g.hi,
      coalesce(sum(d.weight*(least(g.hi,d.hi)-greatest(g.lo,d.lo)+1)),0) as whole,
      coalesce(sum(d.weight*greatest(0,least(g.hi,d.hi,p_start-1)-greatest(g.lo,d.lo)+1)),0) as prior,
      coalesce(sum(d.weight*greatest(0,least(g.hi,d.hi,p_end)-greatest(g.lo,d.lo)+1)),0) as closing
    from segments g left join spans d on d.facility=g.facility and d.lo<=g.hi and d.hi>=g.lo
    group by g.facility,g.lo,g.hi
  ), movements as (
    -- A payment or posting can occur entirely outside its interest period.
    select e.statement_id, sum(greatest(e.delta,0)) as posted, sum(greatest(-e.delta,0)) as paid
    from private.od_statement_active e
    where e.delta is not null and e.business_day between p_start and p_end
    group by e.statement_id
  ), priced as (
    select w.*, s.id, s.ends, s.bank_total, coalesce(s.posted,0) as charges,
      coalesce(s.paid,0) as payments, coalesce(m.posted,0) as posted_in_range,
      coalesce(m.paid,0) as paid_in_range,
      private.od_round_vnd(w.whole,100*o.day_basis) as estimate,
      private.od_round_vnd(w.closing,100*o.day_basis)
        - private.od_round_vnd(w.prior,100*o.day_basis) as estimate_in_range,
      case
        when w.whole=0 and s.posted>0 then 'NO_WEIGHT'
        when s.ends<=p_as_of and s.bank_total=s.posted then 'MATCHED'
        when s.ends<=p_as_of and s.bank_total is not null then 'MISMATCH'
        when s.ends<=p_as_of and s.remainder>0 then 'REMAINDER'
        when s.posted>0 then 'PARTIAL'
        else 'ESTIMATED'
      end as reconciliation
    from weights w join openings o using(facility)
    left join statements s on s.facility=w.facility and s.starts=w.lo
    left join movements m on m.statement_id=s.id
  ), recognized as (
    -- A partial charge is a floor, never an addition to the whole estimate.
    -- An explicit conflicting notice prevents inferring a final remainder.
    select p.*, case when p.reconciliation in ('MATCHED','REMAINDER') then p.charges
      else greatest(p.estimate,p.charges) end as cost
    from priced p
  )
  select r.facility,r.id,r.lo,coalesce(r.ends,r.hi),r.reconciliation,r.estimate_in_range,
    case
      when r.whole=0 then r.posted_in_range
      when r.cost=r.estimate then r.estimate_in_range
      else private.od_round_vnd(r.cost*r.closing,r.whole)
         - private.od_round_vnd(r.cost*r.prior,r.whole)
    end,
    r.posted_in_range,r.paid_in_range,r.estimate,r.cost,r.charges,r.payments,r.bank_total::numeric
  from recognized r
$$;

-- p_as_of is the common evidence cutoff for every reporting slice. Backdated
-- corrections still cancel the original entry per C147/C148. Amounts sent to
-- the application are text, including zero and signed adjustments.
create function private.read_overdraft_accrual(p_start date,p_end date,p_as_of date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  result jsonb;
begin
  perform private.require_active_user();
  if auth.uid() is null then raise insufficient_privilege; end if;
  if p_start is null or p_end is null or p_as_of is null
     or p_start<date '1900-01-01' or p_start>p_end or p_end>p_as_of
     or p_as_of>(now() at time zone 'Asia/Ho_Chi_Minh')::date then
    raise exception 'Invalid overdraft report dates' using errcode='22007';
  end if;
  with totals as (
    select p.facility, sum(p.estimated) as estimated, sum(p.accrued) as accrued,
      sum(p.posted) as posted, sum(p.paid) as paid,
      sum(p.segment_accrued-p.segment_posted) as unposted,
      sum(p.segment_posted-p.segment_paid) as unpaid,
      jsonb_agg(jsonb_build_object(
        'statementId',p.statement_id,'from',p.starts,'through',p.ends,'status',p.status,
        'estimatedVnd',p.estimated::text,'accruedVnd',p.accrued::text,
        'postedVnd',p.posted::text,'paidVnd',p.paid::text,
        'segmentEstimateVnd',p.segment_estimate::text,'segmentAccruedVnd',p.segment_accrued::text,
        'segmentPostedVnd',p.segment_posted::text,'segmentPaidVnd',p.segment_paid::text,
        'bankTotalVnd',p.bank_total::text
      ) order by p.starts) filter (where (p.starts<=p_end and p.ends>=p_start)
        or p.posted>0 or p.paid>0 or p.segment_accrued<>p.segment_paid) as parts
    from private.od_accrual_parts(p_start,p_end,p_as_of) p
    group by p.facility
  )
  select jsonb_build_object(
    'from',p_start,'through',p_end,'asOf',p_as_of,
    'estimatedVnd',coalesce(sum(t.estimated),0)::text,
    'accruedVnd',coalesce(sum(t.accrued),0)::text,
    'adjustmentVnd',coalesce(sum(t.accrued-t.estimated),0)::text,
    'postedVnd',coalesce(sum(t.posted),0)::text,
    'paidVnd',coalesce(sum(t.paid),0)::text,
    'unpostedAsOfVnd',coalesce(sum(t.unposted),0)::text,
    'postedUnpaidAsOfVnd',coalesce(sum(t.unpaid),0)::text,
    'facilities',coalesce(jsonb_agg(jsonb_build_object(
      'id',t.facility,'product',o.product,'counterpartyId',o.counterparty_id,
      'estimatedVnd',t.estimated::text,'accruedVnd',t.accrued::text,
      'adjustmentVnd',(t.accrued-t.estimated)::text,
      'postedVnd',t.posted::text,'paidVnd',t.paid::text,
      'unpostedAsOfVnd',t.unposted::text,'postedUnpaidAsOfVnd',t.unpaid::text,
      'parts',coalesce(t.parts,'[]'::jsonb)
    ) order by o.ordinal),'[]'::jsonb)
  ) into result from totals t join private.overdraft_entries o on o.id=t.facility;
  return result;
end;
$$;

create function public.read_overdraft_accrual(p_start date,p_end date,p_as_of date)
returns jsonb language sql stable security invoker set search_path=''
return private.read_overdraft_accrual(p_start,p_end,p_as_of);

revoke all on function private.od_round_vnd(numeric,numeric),
  private.od_accrual_parts(date,date,date),private.read_overdraft_accrual(date,date,date),
  public.read_overdraft_accrual(date,date,date) from public,anon,authenticated,service_role;
grant execute on function private.read_overdraft_accrual(date,date,date),
  public.read_overdraft_accrual(date,date,date) to authenticated;
commit;
