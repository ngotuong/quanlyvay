import assert from "node:assert/strict";
import test from "node:test";
import {
  isValidPassword,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  PASSWORD_PATTERN,
} from "../../src/lib/auth/password-policy.mjs";

test("password policy accepts long passphrases without composition requirements", () => {
  assert.equal(PASSWORD_MIN_LENGTH, 12);
  assert.equal(PASSWORD_MAX_LENGTH, 128);
  assert.equal(PASSWORD_PATTERN, "[^\\x00-\\x1F\\x7F]+");
  assert.equal(isValidPassword("correct horse battery staple"), true);
  assert.equal(isValidPassword("mật khẩu dài an toàn"), true);
  assert.equal(isValidPassword("123456789012"), true);
  assert.equal(isValidPassword("Symbols!@#$%^"), true);
});

test("password policy rejects short, oversized and control-character values", () => {
  assert.equal(isValidPassword("12345678901"), false);
  assert.equal(isValidPassword("a".repeat(129)), false);
  assert.equal(isValidPassword("valid length\n"), false);
  assert.equal(isValidPassword("valid length\u007f"), false);
  assert.equal(isValidPassword(undefined), false);
});
