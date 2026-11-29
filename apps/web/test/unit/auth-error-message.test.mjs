import assert from "node:assert/strict";
import test from "node:test";
import { isAuthRateLimitError, loginErrorMessage } from "../../src/lib/auth/error-message.mjs";

test("Auth rate limits are recognized without leaking account existence", () => {
  for (const error of [
    { status: 429 },
    { code: "over_request_rate_limit", status: 400 },
    { code: "over_email_send_rate_limit" },
  ]) {
    assert.equal(isAuthRateLimitError(error), true);
    assert.equal(loginErrorMessage(error), "Có quá nhiều lần đăng nhập. Vui lòng chờ vài phút rồi thử lại.");
  }
});

test("ordinary Auth failures keep the same generic message", () => {
  const expected = "Tên đăng nhập hoặc mật khẩu không đúng. Vui lòng thử lại.";
  assert.equal(isAuthRateLimitError({ code: "invalid_credentials", status: 400 }), false);
  assert.equal(loginErrorMessage({ code: "invalid_credentials", status: 400 }), expected);
  assert.equal(loginErrorMessage(null), expected);
});
