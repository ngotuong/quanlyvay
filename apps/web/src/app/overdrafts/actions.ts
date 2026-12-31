"use server";

import { revalidatePath } from "next/cache";
import { requireOwnerProfile, requireWriterProfile } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { command, transferCommand } from "./schema";

const explanations: Record<string, string> = {
  "Check competing draw": "Một hạn mức khác cùng ngân hàng có lần rút tương tự. Kiểm tra sổ trước khi chuyển.",
  "Invalid source loan": "Chỉ chuyển khoản đi vay đang hoạt động, chưa quá hạn.",
  "Earlier draw changes transfer": "Ngày rút sớm hơn lần rút đã chuyển sổ. Hãy kiểm tra lại ưu đãi.",
  "Undo transfer first": "Dùng chức năng hoàn tác chuyển sổ để khôi phục khoản vay gốc.",
  "Unresolved loan history": "Khoản cũ có giao dịch hoặc điều chỉnh cần đối chiếu. Chưa thể chuyển.",
  "Invalid transfer terms": "Kiểm tra đối tác, hạn mức, ngày mở và khoảng miễn lãi so với ngày ghi sổ cũ.",
  "Check destination journal": "Cần lịch báo nợ và hạn mức không có giao dịch khác còn hiệu lực.",
  "Possible duplicate loan": "Đã có khoản đi vay cùng đối tác và số tiền trong khoảng ngày rút đến ngày bắt đầu chịu lãi. Hãy xem trước chuyển đổi để tránh ghi trùng.",
  "Nickname already used": "Biệt danh đã được dùng. Hãy chọn tên khác để phân biệt hai hạn mức.",
  "Check additional facility": "Kiểm tra lại tài khoản đã mở và xác nhận nếu muốn mở thêm.",
  "Invalid opening name or confirmation": "Kiểm tra biệt danh và xác nhận mở thêm hạn mức.",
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
  const client = await createClient();
  const args = { p_id: id, p_version: version, p_input: input };
  const { error } = input.kind === "OPEN"
    ? await client.rpc("open_overdraft_c158", args)
    : await client.rpc("post_overdraft_ui", { ...args, p_facility: facility });
  if (error?.code === "PGRST202") return { error: "Chưa hỗ trợ ghi phiên bản này. Vui lòng thử lại sau." };
  if (error?.code === "PT409") return { stale: true, error: "Sổ đã thay đổi. Tải lại, kiểm tra và xác nhận lại giao dịch." };
  if (error) return { error: explanations[error.message] ?? (
    error.code === "23505" ? "Yêu cầu đã tồn tại. Tải lại để kiểm tra lịch sử." :
    error.code.startsWith("22") || error.code === "23514" ? "Kiểm tra ngày hiệu lực, kỳ sao kê và giao dịch liên quan." :
    "Chưa xác nhận lưu. Hãy kiểm tra lịch sử trước khi thử lại.") };
  revalidatePath("/", "layout");
  return { saved: true };
}

export async function transferOverdraft(raw: unknown) {
  await requireOwnerProfile();
  const parsed = transferCommand.safeParse(raw);
  if (!parsed.success) return { error: "Kiểm tra ngày rút và xác nhận đã đối chiếu." };
  const { id, loan, facility, day, undo, confirmation } = parsed.data;
  const { data, error } = await (await createClient()).rpc("transfer_overdraft", {
    p_id: id, p_loan: loan, p_facility: facility, p_day: day, p_undo: undo,
    p_version: confirmation?.version ?? null,
  });
  if (error?.code === "PT409") return { error: "Sổ đã thay đổi. Tải lại và xem trước lần nữa." };
  if (error) return { error: explanations[error.message] ?? "Chưa xác nhận chuyển sổ. Tải lại để kiểm tra hai sổ." };
  if (!confirmation) return { preview: data as import("./model").TransferPreview };
  if (!data?.saved) return { error: "Chưa xác nhận lưu. Kiểm tra lịch sử trước khi thử lại." };
  revalidatePath("/", "layout");
  return { saved: true };
}
