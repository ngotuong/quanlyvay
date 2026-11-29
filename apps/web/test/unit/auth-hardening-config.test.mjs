import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

test("local Supabase Auth policy requires long passwords, recent reauthentication and native rate limiting", () => {
  const config = readFileSync(resolve(process.cwd(), "../../supabase/config.toml"), "utf8");
  assert.match(config, /^enable_signup = false$/m);
  assert.match(config, /^enable_anonymous_sign_ins = false$/m);
  assert.match(config, /^enable_refresh_token_rotation = true$/m);
  assert.match(config, /^refresh_token_reuse_interval = 10$/m);
  assert.match(config, /^minimum_password_length = 12$/m);
  assert.match(config, /^sign_in_sign_ups = 30$/m);
  assert.match(config, /^secure_password_change = true$/m);
  assert.doesNotMatch(config, /^\[auth\.captcha\]$/m);
});

test("Server Actions keep the native same-origin check and a small request body limit", () => {
  const config = readFileSync(resolve(process.cwd(), "next.config.ts"), "utf8");
  assert.match(config, /serverActions:\s*\{\s*bodySizeLimit:\s*"64kb"\s*\}/);
  assert.doesNotMatch(config, /allowedOrigins\s*:/);
});
