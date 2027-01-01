"use client";

import { useRef, useState } from "react";
import { Button, Input, Select, VndInput, DateInput } from "@/components/ui";
import { formatDate, formatVnd } from "@/lib/business/format";
import { saveInvestment } from "./actions";
import { entryLabel, labels, type Entry, type Kind } from "./model";

export function EntryForm({ project, entries = [], today }: { project?: string; entries?: Entry[]; today: string }) {
  const [kind, setKind] = useState<Kind>("fund");
  const [outcome, setOutcome] = useState("gain");
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const request = useRef<string | null>(null);
  const busy = useRef(false);
  const rate = kind === "deposit_rate" || kind === "loan_rate";
  const targets = entries.filter(e => !e.reversed && e.kind !== "reverse" &&
    (kind !== "receipt" || (e.kind === "period" && e.remaining !== "0")));
  const linked = kind === "receipt" || kind === "reverse";
  return <form onSubmit={async event => {
    event.preventDefault();
    if (busy.current) return;
    if (!navigator.onLine) return setMessage("Đang ngoại tuyến. Hãy kết nối mạng rồi lưu lại.");
    const form = event.currentTarget;
    const data = new FormData(form);
    request.current ??= crypto.randomUUID();
    data.set("id", request.current);
    busy.current = true;
    setPending(true);
    setMessage("");
    try {
      const error = await saveInvestment(data);
      if (error) return setMessage(error);
      request.current = null;
      form.reset();
      setOutcome("gain");
      setMessage(project ? "Đã ghi giao dịch." : "Đã tạo dự án.");
    } catch {
      setMessage("Chưa xác nhận lưu. Kết nối lại và thử lại cùng nội dung.");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }}>
    <fieldset disabled={pending} className="inv-fields">
      {project ? <>
        <input type="hidden" name="project" value={project} />
        <label>Nghiệp vụ<Select name="kind" value={kind} onChange={e => { setKind(e.target.value as Kind); setOutcome("gain"); setMessage(""); }}>
          {Object.entries(labels).map(([value,title]) => <option value={value} key={value}>{title}</option>)}
        </Select></label>
        {linked && <label key={kind}>{kind === "receipt" ? "Kỳ chia" : "Giao dịch cần đảo"}
          <Select name="target" required defaultValue="">
            <option value="">{targets.length ? "Chọn giao dịch" : "Chưa có giao dịch phù hợp"}</option>
            {targets.map(e => <option key={e.id} value={e.id}>{formatDate(e.day)} · {entryLabel(e)} · {e.rate ? e.rate+"%" : formatVnd(kind === "receipt" ? e.remaining : e.amount)} {e.note}</option>)}
          </Select></label>}
        <label>{kind === "period" ? "Từ ngày" : rate ? "Ngày hiệu lực" : "Ngày giao dịch"}
          <DateInput name="day" required defaultValue={today} max={today} /></label>
        {kind === "period" && <label>Đến ngày<DateInput name="until" required defaultValue={today} max={today} /></label>}
        {kind === "period" && <label>Kết quả kỳ
          <Select name="outcome" value={outcome} onChange={event => { setOutcome(event.target.value); setMessage(""); }}>
            <option value="gain">Có lãi</option>
            <option value="even">Hòa vốn</option>
            <option value="loss">Lỗ</option>
          </Select>
        </label>}
        {rate ? <label>Lãi suất (%/năm)<Input name="rate" inputMode="decimal" required placeholder="Ví dụ 5,5" /></label>
          : kind !== "reverse" && outcome !== "even" && <label>{outcome === "loss" ? "Số tiền lỗ (VND)" : kind === "period" ? "Phần được chia (VND)" : "Số tiền (VND)"}<VndInput key={kind+outcome} name="amount" required /></label>}
        <label>{kind === "reverse" ? "Lý do đảo" : "Ghi chú"}<Input name="note" maxLength={500} required={kind === "reverse"} /></label>
      </> : <>
        <input type="hidden" name="kind" value="project" /><input type="hidden" name="day" value={today} />
        <label>Tên dự án<Input name="note" maxLength={120} required placeholder="Nhập tên dự án" /></label>
      </>}
      <Button type="submit" variant={project && kind === "reverse" ? "danger" : "primary"} disabled={!!project && linked && !targets.length}>
        {pending ? "Đang lưu…" : project ? kind === "reverse" ? "Đảo giao dịch" : "Ghi giao dịch" : "Tạo dự án"}
      </Button>
    </fieldset>
    {project && <p className="inv-hint">{kind === "period" ? "Kỳ lỗ hoặc hòa vốn không tạo khoản chờ nhận và không tự trừ vốn góp." : rate ? kind === "loan_rate" ? "Lưu mức lãi vay để đối chiếu. Ghi tiền lãi thực trả riêng." : "Lãi đơn theo vốn cuối ngày, tính cả hai ngày đầu và cuối kỳ, chia 365." : "Vay và trả gốc chỉ đổi dư nợ. Ghi góp vốn và tiền lãi thực trả riêng."}</p>}
    <p role="status">{message}</p>
  </form>;
}
