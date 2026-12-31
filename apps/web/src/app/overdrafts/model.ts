import { formatDate, formatVnd } from "@/lib/business/format";
import type { OverdraftIdentity } from "@/lib/business/types";
import type { Kind } from "./schema";

export const products = { SHOPCASH: "ShopCash", MYCASH: "MyCash" };
export const labels: Record<Kind, string> = {
  OPEN: "Mở hạn mức", DRAW: "Rút tiền", REPAY: "Trả gốc", RATE: "Đổi lãi suất",
  CONFIG: "Cài ngày báo nợ", STATEMENT: "Mở kỳ sao kê", SCHEDULE: "Cập nhật lịch và tổng lãi",
  MONTH_END: "Chốt lãi cuối tháng", REMAINDER: "Chốt lãi còn lại", PAYMENT: "Thanh toán lãi",
  AUTO_PAYMENT: "Trích nợ lãi tự động", CLOSE: "Đóng hạn mức", REVERSE: "Đảo giao dịch", UNDO_LINE: "Đảo dòng sao kê",
};

export function accountName(account: OverdraftIdentity) {
  const suffix = account.number ? " #" + account.number : "";
  return products[account.product] + suffix + (account.nickname ? " · " + account.nickname : "");
}

export type Account = OverdraftIdentity & {
  unpostedAsOfVnd?: string; needsReview?: boolean; inferred?: boolean;
  id: string; counterpartyId: string; openedOn: string;
  closed: boolean; limitVnd: string; outstandingVnd: string; availableVnd: string; annualPercent: string;
  dayBasis: number; graceDays: number; firstDrawOn: string | null; graceThrough: string | null;
  estimatedInterestVnd: string; chargedDays: number;
};
export type Statement = {
  id: string; from: string; through: string; estimatedThrough: string; plannedNotice: string;
  actualNotice: string | null; dueOn: string | null; remindOn: string | null;
  bankTotalVnd: string | null; monthEndVnd: string; remainderVnd: string; estimatedVnd: string;
  postedVnd: string; postedMinusEstimateVnd: string; postedMinusBankVnd: string | null;
  paidVnd: string; unpaidVnd: string; overdue: boolean; bankComparison: "UNKNOWN" | "MATCH" | "MISMATCH";
};
type Row = { id: string; day: string; amountVnd: string | null; reason: string | null; reversalOf: string | null; createdAt: string };
export type Entry = Row & {
  kind: Kind; rate?: string | null; statementId?: string | null; bankRef?: string | null;
  noticeDay?: number | null; bankTotalVnd?: string | null; dueOn?: string | null; remindOn?: string | null;
};
export type Named = { id: string; name: string };
export type Book = {
  namedOpenings?: boolean;
  transfer: { id: string; day: string; source: TransferPreview | null } | null;
  selected: string | null; facilities: Account[]; history: Entry[]; banks: Named[];
  version: string; openVersion: string; from: string; through: string; outstandingVnd: string;
  billing: { noticeDay: number | null; unpaidVnd: string; entries: Entry[]; statements: Statement[] } | null;
  loans: (Named & { bank: string; day: string; amountVnd: string })[];
  comparison: (Named & { outstandingVnd: string; entries: (Row & { kind: string })[] }) | null;
};

export const annual = (rate: string) => rate.replace(/(\.\d*?[1-9])0+$|\.0+$/, "$1").replace(".", ",") + "%/năm";
export const period = (s: Statement) => formatDate(s.from) + " – " + formatDate(s.through);
export function describe(e: Entry) {
  return [labels[e.kind], e.amountVnd && formatVnd(e.amountVnd), e.rate && annual(e.rate),
    e.bankRef, e.noticeDay && "Ngày " + e.noticeDay, e.bankTotalVnd && formatVnd(e.bankTotalVnd),
    e.dueOn && "Hạn " + formatDate(e.dueOn)].filter(Boolean).join(" · ");
}

export type TransferPreview = {
  loan: string; name: string; product: Account["product"]; version: string;
  day: string; originalDay: string; firstCharged: string; amountVnd: string; limitVnd: string;
  rate: string; basis: number; noticeDay: number; oldInterestVnd: string | null; asOf: string;
  history: { id: string; day: string; kind: string; amountVnd: string; reversalOf: string | null }[];
};
