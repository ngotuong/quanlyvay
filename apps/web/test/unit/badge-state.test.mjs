import assert from "node:assert/strict";
import test from "node:test";
import { badgeAction } from "../../src/lib/notifications/badge-state.mjs";

test("C135 an unknown or unauthenticated count never clears the icon badge", () => {
  for (const count of [null, undefined, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1, "3"]) {
    assert.equal(badgeAction(count, true), "skip", String(count));
  }
  for (const count of [null, 0, 4]) assert.equal(badgeAction(count, false), "skip");
});

test("C135 only a verified count changes the badge", () => {
  assert.equal(badgeAction(0, true), "clear");
  assert.equal(badgeAction(1, true), "set");
  assert.equal(badgeAction(250, true), "set");
});
