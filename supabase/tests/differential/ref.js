// Independent reference model built only from the documented business rules (docs/FINANCIAL_ENGINE.md §3).
const D = (s) => {
  const [y, m, d] = s.split("-").map(Number);
  return Date.UTC(y, m - 1, d) / 864e5;
};
const S = (n) => new Date(n * 864e5).toISOString().slice(0, 10);
const SCALE = 10n ** 10n; // rates stored as numeric(18,10)
function rateFromPeriod(periodPct, cycle) {
  // round half away from zero to 10dp: periodPct is decimal string
  const [i, f = ""] = String(periodPct).split(".");
  const num = BigInt(i + f.padEnd(30, "0"));
  const den = 10n ** 30n * BigInt(cycle);
  const q = (num * SCALE * 2n) / den;
  return (q + 1n) / 2n;
} // half-up for positive values
function halfUp(num, den) {
  return (num * 2n + den) / (2n * den);
}
exports.rateFromPeriod = rateFromPeriod;
// C137: an implicit resume snapshots the latest strictly earlier rate known
// when entered. Model that from the input stream, never from the SQL result.
function snapshotResumes(events, initial) {
  const prior = [];
  for (const event of events) {
    if (event.type === "INTEREST_RESUME" && event.daily == null) {
      const previous = prior
        .filter((e) => e.daily != null && e.date < event.date)
        .sort((a, b) => D(a.date) - D(b.date) || a.seq - b.seq)
        .at(-1);
      prior.push({ ...event, daily: previous?.daily ?? initial });
    } else prior.push(event);
  }
  return prior;
}
exports.compute = (loan, events, asOf, { snapshot = true } = {}) => {
  if (snapshot) events = snapshotResumes(events, loan.daily);
  const tx = events.filter((e) => e.kind === "TX" && !e.reversed),
    ev = events.filter((e) => e.kind === "EV");
  const start = D(loan.disbursement),
    end = D(asOf),
    cyc = loan.cycle;
  const principalOn = (d) =>
    BigInt(loan.principal) -
    tx
      .filter((t) => t.type === "PRINCIPAL_PAYMENT" && D(t.date) < d)
      .reduce((a, t) => a + BigInt(t.amount), 0n);
  const rateOn = (d) => {
    const r = ev
      .filter(
        (e) =>
          (e.type === "RATE_CHANGE" ||
            (e.type === "INTEREST_RESUME" && e.daily != null)) &&
          D(e.date) <= d,
      )
      .sort((a, b) => D(a.date) - D(b.date) || a.seq - b.seq)
      .pop();
    return r ? r.daily : loan.daily;
  };
  const accrues = (d) => {
    const s = ev
      .filter(
        (e) => e.type === "BAD_DEBT_START" || e.type === "INTEREST_RESUME",
      )
      .map((e) => ({
        eff: D(e.date) + (e.type === "BAD_DEBT_START" ? 1 : 0),
        bad: e.type === "BAD_DEBT_START",
        seq: e.seq,
      }))
      .filter((x) => x.eff <= d)
      .sort(
        (a, b) =>
          a.eff - b.eff || (a.bad === b.bad ? a.seq - b.seq : a.bad ? -1 : 1),
      )
      .pop();
    return s ? !s.bad : true;
  };
  const periods = [];
  let open = 0n;
  for (let ps = start; ps <= end; ps += cyc) {
    const pe = Math.min(ps + cyc - 1, end);
    let raw = 0n;
    for (let d = ps; d <= pe; d++) {
      const p = principalOn(d);
      if (p > 0n && accrues(d)) raw += p * rateOn(d);
    }
    const acc = halfUp(raw, SCALE * 100n);
    const pay = tx
      .filter(
        (t) =>
          t.type === "INTEREST_PAYMENT" && D(t.date) >= ps && D(t.date) <= pe,
      )
      .reduce((a, t) => a + BigInt(t.amount), 0n);
    const close = open + acc - pay;
    periods.push({
      startDate: S(ps),
      endDate: S(pe),
      accrued: acc,
      payments: pay,
      closing: close,
    });
    open = close;
  }
  const out =
    BigInt(loan.principal) -
    tx
      .filter((t) => t.type === "PRINCIPAL_PAYMENT" && D(t.date) <= end)
      .reduce((a, t) => a + BigInt(t.amount), 0n);
  return { periods, interestBalance: open, principal: out };
};
