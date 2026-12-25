import Link from "next/link";
import { ArrowLeftRight, ChartNoAxesCombined, Landmark, WalletCards } from "lucide-react";
import { financeRoutes, type FinanceRoute } from "./finance-routes";

const icons = { loans: ArrowLeftRight, overdrafts: Landmark, investments: ChartNoAxesCombined, expenses: WalletCards };

export function FinanceTabs({ active, isOwner, children }: {
  active: FinanceRoute;
  isOwner: boolean;
  children?: React.ReactNode;
}) {
  return <header className="finance-header">
    <div className={active === "loans" ? "page-heading-row loans-heading" : "page-heading-row"}>
      <div className="page-title-lockup">
        <span className="page-title-icon"><WalletCards aria-hidden size={24} strokeWidth={1.8} /></span>
        <h1>Tài chính</h1>
      </div>
      {children}
    </div>
    <nav className="finance-tabs" aria-label="Phân mục tài chính">
      {(Object.keys(financeRoutes) as FinanceRoute[]).map(route => {
        if (route === "investments" && !isOwner) return null;
        const Icon = icons[route];
        return <Link key={route} href={`/${route}`} prefetch={false} aria-current={route === active ? "page" : undefined}>
          <Icon aria-hidden size={18} strokeWidth={1.8} />{financeRoutes[route]}
        </Link>;
      })}
    </nav>
  </header>;
}
