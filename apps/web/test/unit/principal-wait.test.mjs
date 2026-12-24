import assert from "node:assert/strict";
import test from "node:test";
import { principalWaitSchema } from "../../src/lib/business/validation.ts";

const pause = {
  operation: "PAUSE", effective: "2026-02-28", mode: "MONTHLY", monthDay: "21",
  loanId: "d82adc66-97f5-4cc0-874c-9da0cdefaa64", idempotencyKey: "387682ad-ea88-4adc-8628-3688bc553d27",
};
const valid = changes => principalWaitSchema.safeParse({ ...pause, ...changes }).success;

test("principal wait accepts only the fields applicable to each schedule and action", () => {
  assert.ok(valid({}));
  assert.ok(valid({ monthDay: "31" }));
  assert.ok(valid({ mode: "ONCE", monthDay: undefined, onceOn: "2028-02-29" }));
  assert.ok(valid({ operation: "RESUME", mode: undefined, monthDay: undefined }));
  assert.ok(valid({ operation: "UNDO", mode: undefined, monthDay: undefined, effective: undefined }));
  for (const invalid of [{ monthDay: "32" }, { monthDay: "0" }, { monthDay: "1.5" }, { mode: "OFF" },
    { mode: "ONCE", monthDay: undefined }, { effective: "2026-02-29" }, { operation: "REMINDER" },
    { operation: "RESUME" }, { operation: "UNDO" }, { operation: "SETTLEMENT" }]) {
    assert.equal(valid(invalid), false);
  }
});

test("confirmation requires a preview token and explicit consent together", () => {
  const expected = "a".repeat(64);
  const confirmation = "confirmed";
  assert.equal(valid({ expected }), false);
  assert.equal(valid({ confirmation }), false);
  assert.equal(valid({ expected: "invalid", confirmation }), false);
  assert.equal(valid({ expected, confirmation }), true);
});
