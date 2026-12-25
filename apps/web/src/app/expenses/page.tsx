import { FinanceTabs } from "@/components/app/finance-tabs";
import { EmptyState } from "@/components/ui/empty-state";
import { ExpenseDistribution } from "@/components/business/expense-distribution";
import { redirect } from "next/navigation";
import { clampPage, pageHref } from "@/lib/business/list-page.mjs";
import { RenderRevision } from "@/components/app/render-revision";
import { Pagination, parsePage } from "@/components/business/pagination";
import { randomUUID } from "node:crypto";
import { ReceiptText } from "lucide-react";
import { ExpenseCreateSheet } from "@/components/business/expense-create-sheet";
import { ReversalForm } from "@/components/business/reversal-form";
import { requireAuthenticatedProfile } from "@/lib/auth/session";
import { formatDate, formatVnd } from "@/lib/business/format";
import { listGeneralExpenses } from "@/lib/business/queries";

import { PrivacyAmount, PrivacyRegion, PrivacyForm } from "@/components/app/privacy-provider";
import { Card } from "@/components/ui";

export default async function ExpensesPage({ searchParams }: { searchParams: Promise<{ page?: string; unread?: string }> }) {
  const profile = await requireAuthenticatedProfile();
  const params = await searchParams;
  const page = parsePage(params.page);
  const result = await listGeneralExpenses(page);
  const canonicalPage = clampPage(page, result.totalCount);
  if (page !== canonicalPage) redirect(pageHref("/expenses", canonicalPage));
  const expenses = result.items;
  const canWrite = profile.role !== "VIEWER";

  return (
    <>
      <RenderRevision />
      <FinanceTabs active="expenses" isOwner={profile.role === "OWNER"}>
        {canWrite ? <ExpenseCreateSheet idempotencyKey={randomUUID()} /> : null}
      </FinanceTabs>

      <Pagination page={page} total={result.totalCount} href="/expenses" label="Phân trang đầu danh sách chi phí" className="expense-pagination-top" hideSinglePage />
      <ExpenseDistribution total={result.totalVnd} categories={result.categories} />

      <div>
        <section className="counterparty-list compact-record-list expense-record-list" aria-label="Danh sách chi phí chung">
          <h2>Lịch sử chi phí</h2>
          {expenses.length === 0 ? <EmptyState as="div" className="compact"><ReceiptText size={26} /><h2>Chưa có chi phí chung</h2><p>Các chi phí không gắn khoản vay sẽ xuất hiện tại đây.</p></EmptyState> : expenses.map((expense) => (
            <Card as="article" variant="interactive" className="surface-card counterparty-card expense-card" key={expense.id}>
              <details className="expense-detail" data-reversed={expense.reversed}>
                <summary className="counterparty-card-heading">
                  <div>
                    <h2><PrivacyRegion>{expense.expenses?.category ?? "Chi phí khác"}</PrivacyRegion></h2>
                    <p>{formatDate(expense.transaction_date)}{expense.reversed && " · Đã đảo giao dịch"}</p>
                  </div>
                  <strong className="privacy-amount"><PrivacyAmount value={formatVnd(expense.amount_vnd)} /></strong>
                </summary>
                <p className="notes-copy"><PrivacyRegion>{expense.note || "Không có ghi chú."}</PrivacyRegion></p>
                {!expense.reversed && canWrite && <PrivacyForm><ReversalForm loanId={null} transactionId={expense.id} idempotencyKey={randomUUID()} /></PrivacyForm>}
              </details>
            </Card>
          ))}
        </section>
      </div>
      <Pagination page={page} total={result.totalCount} href="/expenses" />
    </>
  );
}
