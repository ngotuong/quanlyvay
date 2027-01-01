import "server-only";
import { cache } from "react";
import { badgeSchema } from "@/lib/notifications/state";
import { readWithTiming } from "@/lib/app/read-timing.mjs";

import { fetchAllRows } from "@/lib/export/pagination.mjs";
import { readFailureDiagnostic } from "./read-failure-diagnostics.mjs";
import { readRpcWithGatewayRetry } from "./read-rpc-retry.mjs";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import type { AppProfile } from "@/lib/auth/types";
import { todayInVietnam } from "./format";
import { e2eFaultRequested } from "@/lib/app/e2e-faults";
import type {
  AuditLog,
  CalculationSnapshot,
  Counterparty,
  DashboardData,
  GeneralExpense,
  InterestPeriod,
  LifecycleEvent,
  Loan,
  LoanScheduleSummary,
  LoanManagementSummary,
  LoanTermSummary,
  LoanTransaction,
  PrincipalRestructure,
  SettlementReversal,
  AppNotification,
  ManagementAnalytics,
} from "./types";

export async function listManagedProfiles() {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("profiles")
    .select("user_id,username,display_name,role,must_change_password,password_reset_generation,is_active,notification_delivery_hour,created_at")
    .order("created_at");
  if (error) throw new Error("Không thể tải danh sách tài khoản.");
  return (data ?? []) as AppProfile[];
}

export async function listGeneralExpenses(page = 1) {
  const supabase = await createClient();
  const pageResult = await supabase.rpc("get_general_expenses_page", { p_page: page, p_size: 25 });
  const { data, error } = pageResult;
  if (error || !data) {
    throw new Error("Không thể tải chi phí.");
  }
  return data as { items: Array<GeneralExpense & { reversed: boolean }>; totalCount: number; totalVnd: string; categories: Array<{ category: string; amountVnd: string }> };
}

export async function getNotificationCenter(page = 1, unreadOnly = false) {
  const supabase = await createClient();
  const filteredQuery = () => {
    let query = supabase.from("notifications").select("id, loan_id, type, notification_date, title, body, read_at, created_at");
    query = query.is("superseded_at", null);
    return unreadOnly ? query.is("read_at", null) : query;
  };
  // PostgREST rejects an out-of-range request before returning its exact count.
  // Read the RLS-filtered count first so the route can redirect to a valid page.
  let countQuery = supabase.from("notifications").select("id", { count: "exact", head: true }).is("superseded_at", null);
  if (unreadOnly) countQuery = countQuery.is("read_at", null);
  const { count, error: countError } = await countQuery;
  if (countError) throw new Error("Không thể tải trung tâm thông báo.");
  const totalCount = count ?? 0;
  if ((page - 1) * 25 >= totalCount) return { items: [] as AppNotification[], totalCount };
  const { data, error } = await filteredQuery().order("notification_date", { ascending: false })
    .order("created_at", { ascending: false }).order("id").range((page-1)*25, page*25-1);
  if (error?.code === "PGRST103") {
    // Another session may mark the last unread row between count and range.
    const fresh = await countQuery;
    if (!fresh.error && (page - 1) * 25 >= (fresh.count ?? 0)) {
      return { items: [] as AppNotification[], totalCount: fresh.count ?? 0 };
    }
  }
  if (error) throw new Error("Không thể tải trung tâm thông báo.");
  return { items: (data ?? []) as unknown as AppNotification[], totalCount };
}

/** Returns null when the count cannot be read; callers must not treat that as "no unread". */
export const getBadgeState = cache(async () => {
  if (await e2eFaultRequested("notifications-count")) return null;
  const supabase = await createClient();
  const { data, error } = await readWithTiming("notifications.count", () => supabase.rpc("get_badge_state"));
  const parsed = badgeSchema.safeParse(data);
  return error || !parsed.success ? null : parsed.data;
});

export async function getUnreadNotificationCount(): Promise<number | null> {
  return (await getBadgeState())?.count ?? null;
}

export async function getManagementDashboardBundle(
  periodStart: string,
  periodEnd: string,
  previousStart: string,
  previousEnd: string,
  balanceStart: string,
  balanceEnd: string,
  reminderStart: string,
  reminderEnd: string,
  reminderAsOf: string,
) {
  const supabase = await createClient();
  const args = {
    p_period_start: periodStart,
    p_period_end: periodEnd,
    p_previous_start: previousStart,
    p_previous_end: previousEnd,
    p_balance_start: balanceStart,
    p_balance_end: balanceEnd,
    p_reminder_start: reminderStart,
    p_reminder_end: reminderEnd,
    p_reminder_as_of: reminderAsOf,
  };
  const result = await readWithTiming("dashboard.bundle", () => readRpcWithGatewayRetry(
    "get_management_dashboard_bundle_v6",
    () => supabase.rpc("get_management_dashboard_bundle_v6", args),
  ));
  if (result.error || !result.data) {
    console.error("dashboard.read_failed", readFailureDiagnostic(result));
    throw new Error("Không thể tải số liệu tổng quan.");
  }
  return result.data as {
    dashboard: DashboardData;
    analytics: ManagementAnalytics;
    previousDashboard: DashboardData;
    previousBalanceDashboard: DashboardData;
  };
}

export async function listCounterparties() {
  const supabase = await createClient();
  const result = await readWithTiming("counterparties.list", () => readRpcWithGatewayRetry(
    "list_counterparties_with_financials",
    () => supabase.rpc("list_counterparties_with_financials", { p_as_of_date: todayInVietnam() }),
  ));
  if (!result.error && result.data) return result.data as Counterparty[];

  throw new Error("Không thể tải danh sách đối tác.");
}

export type LoanListFilters = {
  query?: string;
  direction?: "LENDING" | "BORROWING";
  status?: "ACTIVE" | "OVERDUE" | "BAD_DEBT" | "SETTLED";
  disbursedFrom?: string;
  disbursedTo?: string;
  sort?: "newest" | "oldest" | "outstanding_desc" | "name";
};

export type LoanListCounts = { all: number; lending: number; borrowing: number; active: number; badDebt: number; settled: number };

export async function listLoans(filters: LoanListFilters = {}, page = 1) {
  const supabase = await createClient();
  const asOfDate = todayInVietnam();
  const args = {
    p_as_of_date: asOfDate,
    p_query: filters.query?.trim() || null,
    p_direction: filters.direction ?? null,
    p_status: filters.status ?? null,
    p_disbursed_from: filters.disbursedFrom ?? null,
    p_disbursed_to: filters.disbursedTo ?? null,
    p_sort: filters.sort ?? "newest",
    p_page: page,
    p_size: 25,
  };
  const pageResult = await readWithTiming("loans.page", () => readRpcWithGatewayRetry(
    "list_loan_summaries_page_v2",
    () => supabase.rpc("list_loan_summaries_page_v2", args),
  ));
  const { data } = pageResult;
  if (pageResult.error || !data) {
    console.error("loan.list_read_failed", readFailureDiagnostic(pageResult));
    throw new Error("Không thể tải danh sách khoản vay.");
  }

  return data as {
    items: Array<Loan & { calculation: CalculationSnapshot; schedule: LoanScheduleSummary; interestRecordedVnd: string }>;
    counts: LoanListCounts;
    totalCount: number;
  };
}

export type LoanWorkspaceSection = "overview" | "interest" | "history" | "settings";

function currentInterestPeriods(calculation: CalculationSnapshot, loanId: string): InterestPeriod[] {
  return calculation.periods
    .map((period) => ({
      id: `${loanId}-${period.kind}-${period.startDate}-${period.endDate}`,
      kind: period.kind,
      start_date: period.startDate,
      end_date: period.endDate,
      day_count: period.dayCount,
      opening_principal_vnd: period.openingPrincipalVnd,
      closing_principal_vnd: period.closingPrincipalVnd,
      accrued_interest_vnd: period.accruedInterestVnd,
      interest_payments_vnd: period.interestPaymentsVnd,
      closing_interest_balance_vnd: period.closingInterestBalanceVnd,
    }))
    .reverse();
}

export async function getLoanWorkspace(id: string, section: LoanWorkspaceSection = "overview") {
  const supabase = await createClient();
  const asOfDate = todayInVietnam();
  const loadTransactions = section === "history" || section === "settings";
  const loadEvents = section === "history" || section === "settings";
  // A missing C139 relationship during rollout must not hide the original timeline.
  async function loadLifecycleEvents() {
    const columns = "id, event_type, effective_date, daily_rate_percent::text, note, idempotency_key, created_at, loan_interest_cycle_resets(effective_date)";
    const read = (withReversals: boolean) => fetchAllRows((from, to) => supabase
      .from("loan_lifecycle_events")
      .select(withReversals ? columns + ", loan_lifecycle_event_reversals(reason, created_at)" : columns)
      .eq("loan_id", id).order("effective_date", { ascending: false }).order("id").range(from, to)
      .overrideTypes<LifecycleEvent[], { merge: false }>());
    const result = await read(section === "history");
    const error = result.error as { code?: string; message?: string } | null;
    if (error?.code === "PGRST200" && error.message?.includes("loan_lifecycle_event_reversals")) {
      return read(false);
    }
    return result;
  }
  const [loanResult, transactionsResult, eventsResult, waitEventsResult, settlementReversalsResult, principalRestructuresResult, onboardingResult, calculationResult, termSummaryResult, scheduleResult, managementSummaryResult] = await Promise.all([
    supabase
      .from("loans")
      .select("id, counterparty_id, name, direction, status, original_principal_vnd::text, disbursement_date, term_days, maturity_date, interest_cycle_days, interest_reminder_offset_days, initial_daily_rate_percent::text, settled_on, notes, created_at, counterparties(name)")
      .eq("id", id)
      .maybeSingle(),
    loadTransactions ? fetchAllRows((from, to) => supabase
      .from("transactions")
      .select("id, type, transaction_date, amount_vnd::text, note, reversal_of_id, idempotency_key, created_at, expenses(category)")
      .eq("loan_id", id)
      .order("transaction_date", { ascending: false })
      .order("created_at", { ascending: false }).order("id").range(from, to)) : Promise.resolve({ data: [], error: null }),
    loadEvents ? loadLifecycleEvents() : Promise.resolve({ data: [], error: null }),
    section === "history" ? fetchAllRows((from, to) => supabase
      .from("principal_wait_events")
      .select("id, operation, effective_date, reminder_mode, month_day, once_on, created_at")
      .eq("loan_id", id).order("revision", { ascending: false }).range(from, to)) : Promise.resolve({ data: [], error: null }),
    section === "history" ? fetchAllRows((from, to) => supabase
      .from("loan_settlement_reversals")
      .select("id, settlement_event_id, reversal_date, reason, created_at")
      .eq("loan_id", id)
      .order("reversal_date", { ascending: false }).order("id").range(from, to)) : Promise.resolve({ data: [], error: null }),
    section === "history" ? fetchAllRows((from, to) => supabase
      .from("loan_principal_restructures")
      .select("id, effective_date, principal_before_vnd::text, principal_payment_vnd::text, principal_after_vnd::text, interest_settled_vnd::text, principal_transaction_id, interest_transaction_id, note, idempotency_key, created_at, loan_principal_restructure_reversals(reason, created_at)")
      .eq("loan_id", id)
      .order("effective_date", { ascending: false }).order("id").range(from, to)
      .overrideTypes<PrincipalRestructure[], { merge: false }>()) : Promise.resolve({ data: [], error: null }),
    (section === "history" || section === "settings") ? supabase
      .from("legacy_loan_onboardings")
      .select("id, as_of_date, principal_outstanding_vnd::text, interest_collected_vnd::text, bad_debt_since, note, idempotency_key, created_at")
      .eq("loan_id", id)
      .maybeSingle() : Promise.resolve({ data: null, error: null }),
    readRpcWithGatewayRetry("calculate_loan_v2", () => supabase.rpc("calculate_loan_v2", {
      p_loan_id: id,
      p_as_of_date: asOfDate,
    })),
    section === "settings" ? readRpcWithGatewayRetry("get_loan_term_summary", () => supabase.rpc("get_loan_term_summary", { p_loan_id: id })) : Promise.resolve({ data: null, error: null }),
    section === "overview" ? readRpcWithGatewayRetry("get_loan_schedule_summary", () => supabase.rpc("get_loan_schedule_summary", { p_loan_id: id, p_as_of_date: asOfDate })) : Promise.resolve({ data: null, error: null }),
    section === "overview" ? readRpcWithGatewayRetry("get_loan_management_summary", () => supabase.rpc("get_loan_management_summary", { p_loan_id: id, p_as_of_date: asOfDate })) : Promise.resolve({ data: null, error: null }),
  ]);

  if (loanResult.error) throw new Error("Không thể tải khoản vay. Hãy thử lại.");
  if (!loanResult.data) notFound();
  if (transactionsResult.error || eventsResult.error || waitEventsResult.error || settlementReversalsResult.error || principalRestructuresResult.error || onboardingResult.error) {
    throw new Error("Không thể tải đầy đủ lịch sử khoản vay.");
  }
  if (calculationResult.error || termSummaryResult.error || scheduleResult.error || managementSummaryResult.error) {
    console.error("loan.summary_failed", {
      calculation: calculationResult.error ? readFailureDiagnostic(calculationResult) : undefined,
      terms: termSummaryResult.error ? readFailureDiagnostic(termSummaryResult) : undefined,
      schedule: scheduleResult.error ? readFailureDiagnostic(scheduleResult) : undefined,
      management: managementSummaryResult.error ? readFailureDiagnostic(managementSummaryResult) : undefined,
    });
    throw new Error("Không thể tính trạng thái khoản vay.");
  }

  const calculation = calculationResult.data as CalculationSnapshot;

  return {
    loan: { ...(loanResult.data as unknown as Loan), calculation },
    transactions: (transactionsResult.data ?? []) as unknown as LoanTransaction[],
    events: (eventsResult.data ?? []) as LifecycleEvent[],
    waitEvents: (waitEventsResult.data ?? []) as Array<{
      id: string; operation: "PAUSE" | "RESUME" | "REMINDER" | "UNDO"; effective_date: string;
      reminder_mode: string; month_day: number | null; once_on: string | null; created_at: string;
    }>,
    settlementReversals: (settlementReversalsResult.data ?? []) as SettlementReversal[],
    principalRestructures: (principalRestructuresResult.data ?? []) as PrincipalRestructure[],
    periods: section === "interest" ? currentInterestPeriods(calculation, id) : [],
    onboarding: onboardingResult.data,
    termSummary: termSummaryResult.data as LoanTermSummary | null,
    schedule: scheduleResult.data as LoanScheduleSummary | null,
    managementSummary: managementSummaryResult.data as LoanManagementSummary | null,
  };
}

export async function listAuditLogs(page = 1, pageSize = 25) {
  const supabase = await createClient();
  const safePage = Number.isSafeInteger(page) && page > 0 ? page : 1;
  const safePageSize = Number.isSafeInteger(pageSize) && pageSize > 0 && pageSize <= 100 ? pageSize : 25;
  const from = (safePage - 1) * safePageSize;
  const to = from + safePageSize - 1;
  const [{ data, error, count }, { data: profiles, error: profilesError }] = await Promise.all([
    supabase
      .rpc("get_audit_logs_sanitized", undefined, { count: "exact" })
      .order("changed_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, to),
    supabase.from("profiles").select("user_id, display_name"),
  ]);
  if (error || profilesError) throw new Error("Không thể tải lịch sử chỉnh sửa.");
  const names = new Map((profiles ?? []).map((profile) => [profile.user_id, profile.display_name]));
  const sanitizedLogs = Array.isArray(data) ? data as Array<Omit<AuditLog, "profiles"> & { actor_user_id: string | null }> : [];
  const logs = sanitizedLogs.map((log) => ({
    ...log,
    profiles: log.actor_user_id ? { display_name: names.get(log.actor_user_id) ?? "Người dùng" } : null,
  })) as unknown as AuditLog[];
  const totalCount = count ?? 0;
  return {
    logs,
    page: safePage,
    pageSize: safePageSize,
    totalCount,
    totalPages: Math.max(1, Math.ceil(totalCount / safePageSize)),
  };
}
