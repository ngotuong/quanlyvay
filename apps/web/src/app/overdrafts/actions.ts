"use server";

import { revalidatePath } from "next/cache";
import { requireWriterProfile } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { command } from "./schema";

const explanations: Record<string, string> = {
  "Possible duplicate loan": "Đã có khoản đi vay cùng đối tác, ngày và số tiền. Hãy xem trước chuyển đổi để tránh ghi trùng.",
  "Facility already open": "Đang có hạn mức này tại cùng ngân hàng. Hãy chọn tài khoản đã mở.",
  "Bank reference already posted": "Mã tham chiếu này đã được ghi. Hãy đối chiếu lịch sử.",
  "Overdraft balance outside bounds": "Dư nợ vượt hạn mức hoặc âm tại một thời điểm. Chỉ đóng khi đã hết gốc.",
  "Overlapping statement periods": "Kỳ trùng với kỳ đã có. Hãy kiểm tra cả ngày đầu và ngày cuối.",
  "Missing or invalid notice calendar": "Kiểm tra tháng báo nợ và ngày hiệu lực của lịch báo nợ.",
  "Payment exceeds posted interest": "Thanh toán vượt lãi đã chốt tại ngày giao dịch. Hãy kiểm tra thứ tự ghi sổ.",
  "No draw for interest charge": "Chưa có lần rút tương ứng với kỳ tính lãi.",
  "Invalid statement reversal": "Hãy đảo các giao dịch liên quan đến kỳ trước.",
  "Reverse dependent charges first": "Hãy đảo các khoản lãi liên quan trước khi đảo lần rút.",
};

export async function postOverdraft(raw: unknown) {
  await requireWriterProfile();
  const result = command.safeParse(raw);
  if (!result.success) return { error: "Dữ liệu chưa hợp lệ. Kiểm tra lại thông tin." };
  const { id, facility, version, input } = result.data;
  const { error } = await (await createClient()).rpc("post_overdraft_ui", {
    p_id: id, p_facility: facility, p_version: version, p_input: input,
  });
  if (error?.code === "PT409") return { stale: true, error: "Sổ đã thay đổi. Tải lại, kiểm tra và xác nhận lại giao dịch." };
  if (error) return { error: explanations[error.message] ?? (
    error.code === "23505" ? "Yêu cầu đã tồn tại. Tải lại để kiểm tra lịch sử." :
    error.code.startsWith("22") || error.code === "23514" ? "Kiểm tra ngày hiệu lực, kỳ sao kê và giao dịch liên quan." :
    "Chưa xác nhận lưu. Hãy kiểm tra lịch sử trước khi thử lại.") };
  revalidatePath("/", "layout");
  return { saved: true };
}
