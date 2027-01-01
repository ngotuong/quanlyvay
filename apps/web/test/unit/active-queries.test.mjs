import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { readRpcWithGatewayRetry } from "../../src/lib/business/read-rpc-retry.mjs";

const source = readFileSync(new URL("../../src/lib/business/queries.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function queries(result) {
  const calls = [];
  const client = {
    rpc(name, args) { calls.push({ name, args }); return Promise.resolve(result); },
    from() { assert.fail("Cannot replace an unavailable RPC with an unbounded table read"); },
  };
  const imports = {
    react: { cache: fn => fn },
    "@/lib/supabase/server": { createClient: async () => client },
    "@/lib/app/read-timing.mjs": { readWithTiming: (_, read) => read() },
    "@/lib/app/e2e-faults": { e2eFaultRequested: async () => false },
    "@/lib/notifications/state": { badgeSchema: { safeParse: () => ({ success: false }) } },
    "./format": { todayInVietnam: () => "2027-01-01" },
    "./read-failure-diagnostics.mjs": { readFailureDiagnostic: () => ({}) },
    "./read-rpc-retry.mjs": { readRpcWithGatewayRetry },
  };
  const api = {};
  vm.runInNewContext(compiled, { exports: api, require: name => imports[name] ?? {} });
  return { api, calls };
}

for (const [method, rpc] of [
  ["listGeneralExpenses", "get_general_expenses_page"],
  ["listLoans", "list_loan_summaries_page_v2"],
  ["getManagementDashboardBundle", "get_management_dashboard_bundle_v6"],
  ["listCounterparties", "list_counterparties_with_financials"],
]) {
  test(method + " fails closed on a missing RPC", async () => {
    const { api, calls } = queries({ data: null, error: { code: "PGRST202" }, status: 404 });
    await assert.rejects(api[method](), /Không thể tải/);
    assert.deepEqual(calls.map(call => call.name), [rpc]);
  });
}

test("a missing badge RPC cannot overwrite the current badge with zero", async () => {
  const { api, calls } = queries({ data: null, error: { code: "PGRST202" }, status: 404 });
  assert.equal(await api.getBadgeState(), null);
  assert.deepEqual(calls.map(call => call.name), ["get_badge_state"]);
});

test("paged reads preserve exact money, reversal status and facet counts from the server", async () => {
  const data = { items: [{ reversed: true }], totalVnd: "9007199254740993", counts: { all: 52 }, totalCount: 27 };
  const { api, calls } = queries({ data, error: null });
  assert.equal(await api.listGeneralExpenses(2), data);
  assert.equal(await api.listLoans({ sort: "name" }, 2), data);
  assert.deepEqual(calls.map(({ args }) => [args.p_page, args.p_size]), [[2, 25], [2, 25]]);
  assert.equal(calls[1].args.p_sort, "name");
});
