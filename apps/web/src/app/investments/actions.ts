"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAuthenticatedProfile } from "@/lib/auth/session";
import { normalizeVnd } from "@/lib/business/vnd.mjs";
import { createClient } from "@/lib/supabase/server";
import { labels } from "./model";

const schema = z.object({
  id: z.uuid(), project: z.uuid().optional(), kind: z.enum(["project", ...Object.keys(labels)]),
  day: z.iso.date(), until: z.iso.date().optional(), target: z.uuid().optional(),
  outcome: z.enum(["gain", "loss", "even"]).optional(),
  amount: z.string().transform(normalizeVnd).pipe(z.string().regex(/^[1-9]\d{0,17}$/)).optional(),
  rate: z.string().trim().transform(v => v.replace(",", ".")).pipe(z.string().regex(/^\d{1,3}(\.\d{1,6})?$/)).optional(),
  note: z.string().trim().max(500),
});
const messages: Record<string,string> = {
  negative_balance: "Giao dịch làm âm vốn hoặc dư nợ. Hãy kiểm tra cả các ngày sau.",
  linked_receipts: "Hãy đảo các lần nhận tiền của kỳ này trước.",
  excess_receipt: "Số tiền vượt phần còn chờ nhận.",
  invalid_target: "Kiểm tra giao dịch gốc và ngày nhận. Ngày nhận phải từ cuối kỳ trở đi.",
  period_overlap: "Khoảng thời gian này trùng với kỳ đã có.",
  duplicate_rate: "Ngày này đã có lãi suất cùng loại. Hãy đảo bản cũ trước.",
  request_conflict: "Yêu cầu trước đã được lưu. Hãy tải lại để kiểm tra.",
  invalid_entry: "Kiểm tra ngày, số tiền, tên dự án và lãi suất từ 0 đến 100%.",
};

export async function saveInvestment(form: FormData) {
  if ((await requireAuthenticatedProfile()).role !== "OWNER") return "Bạn không có quyền ghi đầu tư.";
  const parsed = schema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return "Kiểm tra ngày, số tiền nguyên dương và lãi suất tối đa 6 chữ số thập phân.";
  const v = parsed.data;
  if (v.kind !== "period" && v.outcome) return "Chỉ kỳ chia lợi nhuận được chọn kết quả.";
  if (v.kind === "period" && (v.outcome === "even" ? v.amount !== undefined : !v.amount)) {
    return "Chọn hòa vốn hoặc nhập số tiền lãi, lỗ.";
  }
  const amount = v.outcome === "even" ? "0" : v.outcome === "loss" ? `-${v.amount}` : v.amount;
  const { error } = await (await createClient()).rpc("record_investment", {
    p_id:v.id, p_kind:v.kind, p_day:v.day, p_project:v.project, p_amount:amount,
    p_rate:v.rate, p_until:v.until, p_target:v.target, p_note:v.note,
  });
  if (error) return messages[error.message] ?? "Chưa xác nhận lưu. Kiểm tra dữ liệu và thử lại.";
  revalidatePath("/investments");
  return null;
}
