export const financeRoutes = {
  loans: "Tín dụng",
  overdrafts: "Thấu chi",
  investments: "Đầu tư",
  expenses: "Chi phí",
};

export type FinanceRoute = keyof typeof financeRoutes;

export function isFinancePath(pathname: string) {
  return Object.hasOwn(financeRoutes, pathname.split("/")[1]);
}
