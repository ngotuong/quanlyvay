"use client";

import { useState } from "react";
import { Select } from "@/components/ui";
import { formatDate, formatVnd } from "@/lib/business/format";
import type { Book } from "./model";

const kinds: Record<string, string> = {
  PRINCIPAL_PAYMENT: "Trả gốc", INTEREST_PAYMENT: "Trả lãi", EXPENSE: "Chi phí",
};

export function ReviewLines({ entries }: { entries: NonNullable<Book["comparison"]>["entries"] }) {
  const [choices, setChoices] = useState<Record<string,string>>({});
  const retained = entries.filter(e => choices[e.id] === "keep").length;
  const undo = entries.filter(e => choices[e.id] === "undo").length;
  return <>
    <h2>Phân loại giao dịch cũ</h2>
    <p>Đối chiếu từng dòng với chứng từ. Phân biệt lãi ngân hàng chốt với tiền thực trả.
      Lựa chọn chỉ để xem trước, sẽ mất khi rời trang hoặc bật ẩn tiền.</p>
    {entries.map(e => <div className="od-line" key={e.id}>
      <label>{kinds[e.kind] ?? e.kind} · {formatDate(e.day)} · {formatVnd(e.amountVnd)}
        <Select value={choices[e.id] ?? "check"} onChange={event => setChoices({...choices,[e.id]:event.target.value})}>
          <option value="check">Chờ xác minh</option>
          <option value="keep">Giữ theo chứng từ</option>
          <option value="undo">Đề xuất đảo do sai hoặc trùng</option>
        </Select>
      </label>
      {e.reason && <p>{e.reason}</p>}
    </div>)}
    <p role="status">Giữ {retained} · Đề xuất đảo {undo} · Chờ xác minh {entries.length - retained - undo}</p>
    <p>Chưa đảo giao dịch nào. Chỉ đảo khi đã xác nhận sai hoặc trùng, kèm lý do.</p>
  </>;
}
