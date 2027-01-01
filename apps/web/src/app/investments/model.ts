export const labels = {
  fund: "Góp vốn", return: "Thu hồi vốn", period: "Kỳ chia lợi nhuận", receipt: "Nhận lợi nhuận",
  deposit_rate: "Lãi suất tiền gửi", borrow: "Vay ngân hàng", loan_rate: "Lãi suất vay",
  repay: "Trả gốc ngân hàng", interest: "Trả lãi ngân hàng", reverse: "Đảo giao dịch",
};
export type Kind = keyof typeof labels;
export type Entry = {
  id: string; kind: Kind; day: string; until: string | null; amount: string | null;
  rate: string | null; note: string; target: string | null; reversed: boolean;
  remaining: string | null; benchmark: string | null; breakEven: string | null; difference: string | null;
};
export const metrics = {
  capital: "Vốn đang đầu tư", net: "Lãi ròng thực nhận", pending: "Chờ nhận",
  funded: "Tổng đã góp", returned: "Đã thu hồi", allocated: "Lãi/lỗ các kỳ",
  received: "Đã nhận", debt: "Dư nợ ngân hàng", interest: "Lãi vay đã trả",
};
export type Summary = Record<keyof typeof metrics, string>;
export type Performance = { roi: string | null; xirr: string | null };
type Results = { summary: Summary; performance: Performance };
export type Portfolio = Results & { projects: (Results & { id: string; name: string; entries: Entry[] })[] };

export function entryLabel(entry: Entry) {
  if (entry.kind !== "period") return labels[entry.kind];
  if (entry.amount === "0") return "Kỳ hòa vốn";
  return entry.amount?.startsWith("-") ? "Kỳ lỗ" : labels.period;
}
