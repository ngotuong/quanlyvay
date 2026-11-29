#!/usr/bin/env node
// C128: keep the installed path and schedule; legacy implementation is retained for rollback.
import { main } from "./production-backup-v2.mjs";

main().catch(() => {
  console.error("Production backup failed; no credentials or SQL logged. Check checkpoint runbook.");
  process.exitCode = 1;
});
