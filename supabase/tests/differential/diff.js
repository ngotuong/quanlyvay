// Deterministic audit corpus. Only run against the disposable Supabase instance.
const assert = require("node:assert/strict");
const { Client } = require("pg");
const {
  localSupabaseEnvironment,
} = require("../../../scripts/test-environment.cjs");
const R = require("./ref");

const cases = [
  // seed, expected loans, periods, invalid events rejected by the RPCs
  [7, 38, 443, 22],
  [11, 37, 397, 23],
  [23, 39, 448, 16],
  [101, 38, 429, 23],
  [138, 39, 466, 0, true],
  [271, 40, 560, 0, true],
];
async function compare(
  c,
  initialSeed,
  expectedLoans,
  expectedPeriods,
  expectedRejected,
  backdated = false,
) {
  // Preserve the audit generator's exact sequence (Number is only used for sampling).
  let seed = initialSeed;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const addDays = (s, n) =>
    new Date(Date.parse(s + "T00:00:00Z") + n * 864e5)
      .toISOString()
      .slice(0, 10);

  const uid = "00000000-0000-0000-0000-0000000000a1";
  await c.query(
    "insert into auth.users(id,email) values($1,'diff137@example.invalid')",
    [uid],
  );
  await c.query(
    "insert into public.profiles(user_id,username,display_name,role,must_change_password,is_active) values($1,'diff137','diff137','OWNER',false,true)",
    [uid],
  );
  await c.query("select set_config('request.jwt.claim.sub',$1,true)", [uid]);
  await c.query("set local role authenticated");
  const cp = (
    await c.query(
      "select public.create_counterparty('Đối tác giả DIFF',null) v",
    )
  ).rows[0].v;

  let checked = 0,
    rejected = 0,
    periodsChecked = 0;
  let backdatedPairs = 0;
  for (let i = 0; i < 40; i++) {
    const cycle = pick([15, 30]);
    const periodRate = pick(["3", "2", "1.5", "1.7", "0.9", "2.25", "0", "5"]);
    const principal = pick([
      "1000000",
      "100000000",
      "2500000000",
      "999999999999",
      "9007199254740993",
      "123456789",
    ]);
    const disb = pick([
      "2024-01-31",
      "2024-02-15",
      "2024-12-20",
      "2025-02-28",
      "2025-06-30",
      "2026-01-01",
    ]);
    const asOf = addDays(disb, Math.floor(30 + rnd() * 400));
    if (asOf > "2026-12-17") continue;
    const k = "diff-" + seed + "-" + i;
    const loanId = (
      await c.query(
        "select public.create_loan_v2($1,$2,$3,$4,$5,null,$6::smallint,$7,$8,null) v",
        [
          cp,
          "DIFF " + i,
          pick(["LENDING", "BORROWING"]),
          principal,
          disb,
          cycle,
          periodRate,
          k,
        ],
      )
    ).rows[0].v;
    const loan = {
      principal,
      disbursement: disb,
      cycle,
      daily: R.rateFromPeriod(periodRate, cycle),
    };
    const events = [];
    let seq = 0;
    // Enter three pause/resume pairs newest first. The two later resumes
    // must both inherit the earliest explicit rate, even when that rate is zero.
    if (backdated) {
      for (const offset of [24, 14, 4]) {
        for (const type of ["BAD_DEBT_START", "INTEREST_RESUME"]) {
          const resume = type === "INTEREST_RESUME";
          const date = addDays(disb, offset + (resume ? pick([1, 2, 3]) : 0));
          const rate =
            resume && offset === 4 ? pick(["0", "2.5", "6", "1.7"]) : null;
          await c.query(
            "select public.record_lifecycle_event_v4($1,$2,$3,$4,$5,null,false)",
            [loanId, type, date, k + ":backdated:" + seq, rate],
          );
          events.push({
            kind: "EV",
            type,
            date,
            rate,
            daily: rate == null ? null : R.rateFromPeriod(rate, cycle),
            seq: seq++,
          });
        }
        backdatedPairs++;
      }
    }
    const nev = backdated ? 0 : Math.floor(rnd() * 9);
    for (let j = 0; j < nev; j++) {
      const date = addDays(
        disb,
        Math.floor(rnd() * ((Date.parse(asOf) - Date.parse(disb)) / 864e5 + 1)),
      );
      const t = pick([
        "INTEREST_PAYMENT",
        "INTEREST_PAYMENT",
        "PRINCIPAL_PAYMENT",
        "RATE_CHANGE",
        "BAD_DEBT_START",
        "INTEREST_RESUME",
        "REVERSE",
      ]);
      await c.query("savepoint s");
      try {
        if (t === "INTEREST_PAYMENT" || t === "PRINCIPAL_PAYMENT") {
          const amt =
            t === "PRINCIPAL_PAYMENT"
              ? String(BigInt(principal) / BigInt(pick([2, 4, 10, 3])))
              : pick(["150000", "3000000", "77777", "1"]);
          const r = (
            await c.query(
              "select public.record_financial_transaction($1,$2,$3,$4,$5,null,$6) v",
              [loanId, t, date, amt, k + ":" + j, asOf],
            )
          ).rows[0].v;
          events.push({
            kind: "TX",
            type: t,
            date,
            amount: amt,
            id: typeof r === "object" ? r.id || r.transactionId : r,
            seq: seq++,
          });
        } else if (t === "REVERSE") {
          const cand = events.filter((e) => e.kind === "TX" && !e.reversed);
          if (!cand.length) {
            await c.query("release savepoint s");
            continue;
          }
          const v = pick(cand);
          await c.query(
            "select public.reverse_transaction($1,$2,'đảo thử',$3,$4)",
            [v.id, asOf, k + ":r" + j, asOf],
          );
          v.reversed = true;
        } else {
          const rate =
            t === "BAD_DEBT_START"
              ? null
              : t === "RATE_CHANGE"
                ? pick(["2", "4", "1.2"])
                : pick([null, "2.5"]);
          await c.query(
            "select public.record_lifecycle_event_v4($1,$2,$3,$4,$5,null,false)",
            [loanId, t, date, k + ":e" + j, rate],
          );
          events.push({
            kind: "EV",
            type: t,
            date,
            rate,
            daily: rate == null ? null : R.rateFromPeriod(rate, cycle),
            seq: seq++,
          });
        }
        await c.query("release savepoint s");
      } catch (e) {
        await c.query("rollback to savepoint s");
        await c.query("release savepoint s");
        const duplicate =
          e.code === "23505" &&
          e.constraint === "history_active_kind" &&
          e.message === "HISTORY_DATE_CONFLICT";
        const invalid =
          e.code === "23514" &&
          [
            "Principal payment exceeds outstanding principal",
            "Interest can only resume after a bad-debt pause",
            "Interest accrual is already paused for bad debt",
          ].includes(e.message);
        if (!duplicate && !invalid) throw e;
        rejected++;
      }
    }
    const { db, identical } = (
      await c.query(
        `with baseline as materialized (select public.calculate_loan($1,$2) as db)
         select db, db = public.calculate_loan_v2($1,$2) as identical from baseline`,
        [loanId, asOf],
      )
    ).rows[0];
    const ref = R.compute(loan, events, asOf);
    const label = "seed " + initialSeed + ", loan " + i;
    assert.equal(identical, true, label + ": C141 full calculation differs");
    assert.equal(
      db.principalOutstandingVnd,
      String(ref.principal),
      label + " principal",
    );
    assert.equal(
      db.interestBalanceVnd,
      String(ref.interestBalance),
      label + " interest",
    );
    assert.deepEqual(
      db.periods.map((p) => [
        p.kind,
        p.startDate,
        p.endDate,
        p.accruedInterestVnd,
        p.interestPaymentsVnd,
        p.closingInterestBalanceVnd,
      ]),
      ref.periods.map((p) => [
        "SCHEDULED",
        p.startDate,
        p.endDate,
        String(p.accrued),
        String(p.payments),
        String(p.closing),
      ]),
      label + " periods",
    );
    checked++;
    periodsChecked += ref.periods.length;
    if (initialSeed === 7 && i === 11) {
      assert.equal(
        db.interestBalanceVnd,
        "12466666",
        "FIN-01 historical example",
      );
    }
  }
  if (backdated) assert.equal(backdatedPairs, checked * 3);
  assert.deepEqual(
    [checked, periodsChecked, rejected],
    [expectedLoans, expectedPeriods, expectedRejected],
    "Unexpected coverage",
  );
  console.log({
    seed: initialSeed,
    loans: checked,
    periods: periodsChecked,
    rejected,
    mismatches: 0,
    backdatedPairs,
  });
}

async function main() {
  const { DB_URL } = localSupabaseEnvironment();
  const db = new URL(DB_URL);
  assert.ok(
    ["127.0.0.1", "localhost"].includes(db.hostname) &&
      db.pathname === "/postgres" &&
      db.port === (process.env.CI === "true" ? "54322" : "55322") &&
      !db.search,
    "Expected local test database",
  );
  const c = new Client({ connectionString: DB_URL });
  await c.connect();
  try {
    for (const entry of cases) {
      await c.query("begin");
      try {
        await compare(c, ...entry);
      } finally {
        await c.query("rollback");
      }
    }
  } finally {
    await c.end();
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
