"use client";

import { PrivacyAmount, usePrivacy } from "@/components/app/privacy-provider";
import { expensePercentage } from "@/lib/business/percentage.mjs";
import { formatVnd } from "@/lib/business/format";

export function ExpenseDistribution({ total, categories }: { total: string; categories: Array<{ category: string; amountVnd: string }> }) {
  const { isPrivacyMode } = usePrivacy();
  return <section className="surface-card expense-distribution" aria-labelledby="expense-budget-title">
    <div className="expense-budget-heading"><h2 id="expense-budget-title">Tổng chi phí chung</h2>
      <strong className="expense-budget-total"><PrivacyAmount value={formatVnd(total)} /></strong>
    </div>
    {isPrivacyMode ? <p className="chart-privacy-notice" role="status">Phân bổ chi phí đang ẩn. Bấm “Hiển thị số tiền” để xem.</p> :
      categories.length > 0 && <details className="expense-category-details" open={categories.length <= 3}><summary>Phân bổ theo nhóm ({categories.length})</summary><div className="expense-category-list">
        {categories.map(item => {
          const percentage = expensePercentage(item.amountVnd, total);
          return <div className="expense-category" key={item.category}>
            <div className="expense-category-heading"><span>{item.category}</span><span className="expense-category-value"><strong>{formatVnd(item.amountVnd)}</strong> <small>({percentage.replace(".", ",")}%)</small></span></div>
            <div className="expense-category-track" aria-hidden="true"><div style={{ width: `${percentage}%` }} /></div>
          </div>;
        })}
      </div></details>}
  </section>;
}
