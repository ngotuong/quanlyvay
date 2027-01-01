import { defineConfig, devices } from "@playwright/test";
import { localSupabaseEnvironment } from "./test/e2e/helpers";

const local = localSupabaseEnvironment();

export default defineConfig({
  testDir: "./test/e2e",
  // Evidence probes keep their own per-audit opt-in flags and disposable fixtures.
  testIgnore: process.env.E2E_AUDITS_ONLY === "true" ? [] : ["**/audits/**"],
  testMatch: process.env.E2E_AUDITS_ONLY === "true" ? "**/audits/*.spec.ts" : "**/*.spec.ts",
  timeout: process.env.CI ? 60_000 : 30_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: "line",
  globalSetup: "./test/e2e/global-setup.ts",
  globalTeardown: "./test/e2e/global-teardown.ts",
  use: {
    baseURL: "http://127.0.0.1:3101",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    ...devices["Desktop Chrome"],
    channel: "chrome",
  },
  webServer: {
    command: "pnpm exec next build && pnpm exec next start -p 3101",
    url: "http://127.0.0.1:3101/login",
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      ...process.env,
      NEXT_PUBLIC_SUPABASE_URL: local.API_URL,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: local.PUBLISHABLE_KEY || local.ANON_KEY,
      SUPABASE_SECRET_KEY: local.SECRET_KEY || local.SERVICE_ROLE_KEY,
      OPS_MONITORING_ENABLED: "true",
      OPS_HEARTBEAT_SECRET: "test-only-synthetic-ops-heartbeat-key",
      SYNC_SECRET: "e2e-sync-secret",
      INVESTMENT_SYNC_SECRET: "test-only-investment-sync-secret-c144",
      INVESTMENT_SYNC_OWNER_ID: "c1440000-0000-4000-8000-000000000001",
      E2E_PLAYGROUND: "true",
      E2E_AUTH_DELAY_ENABLED: "true",
    },
  },
});
