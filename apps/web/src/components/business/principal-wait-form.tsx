"use client";

import { useState } from "react";
import { changePrincipalWaitAction } from "@/app/actions/business";
import { initialBusinessActionState } from "@/lib/business/action-state";
import { formatDate, formatVnd, todayInVietnam } from "@/lib/business/format";
import type { PrincipalWait } from "@/lib/business/types";
import { DateInput } from "@/components/ui";
import { ActionMessage, BusinessForm, FormSubmit } from "./form-parts";
import { useBusinessAction } from "./use-business-action";

const labels = { PAUSE: "Dừng tính lãi", RESUME: "Bật lại tính lãi", REMINDER: "Đổi lịch nhắc gốc" };

export function PrincipalWaitForm({ loanId, current, requestKey, start }: {
  loanId: string; current?: PrincipalWait; requestKey: string; start: string;
}) {
  const [state, submit, pending, reset] = useBusinessAction(changePrincipalWaitAction, initialBusinessActionState);
  const [operation, setOperation] = useState(current?.waiting ? "REMINDER" : "PAUSE");
  const [mode, setMode] = useState<string>(current?.waiting ? current.mode : "MONTHLY");
  const [key] = useState(requestKey);
  const today = todayInVietnam();
  const preview = state.waitPreview;
  return <details className="action-drawer">
    <summary><span>{current?.waiting ? "Chờ trả gốc" : "Dừng lãi để chờ trả gốc"}
      <small>{current?.waiting ? `Tính lãi đến hết ${formatDate(current.lastInterestDay)} · ${current.nextReminder ? "Nhắc gốc " + formatDate(current.nextReminder) : "Chưa có lượt nhắc tiếp theo"}`
        : "Giữ dư gốc và lãi còn nợ. Không chuyển sang nợ xấu."}</small></span></summary>
    <BusinessForm state={state} action={submit} className="compact-form" onChange={e => {
      if (!pending && e.target.getAttribute("name") !== "confirmation") reset();
    }}>
      <input type="hidden" name="loanId" value={loanId} />
      <input type="hidden" name="idempotencyKey" value={key} />
      <div className="field-group"><label htmlFor="wait-action">Điều chỉnh tính lãi</label>
        <select id="wait-action" name="operation" value={operation} onChange={e => setOperation(e.target.value)}>
          {current?.waiting ? <><option value="REMINDER">Đổi lịch nhắc gốc</option><option value="RESUME">Bật lại tính lãi</option></> :
            <option value="PAUSE">Dừng tính lãi</option>}
          {current && <option value="UNDO">Hoàn tác lần gần nhất ({labels[current.operation]})</option>}
        </select>
      </div>
      {(operation === "PAUSE" || operation === "RESUME") && <div className="field-group" key={operation}>
        <label htmlFor="wait-date">{operation === "PAUSE" ? "Tính lãi đến hết ngày" : "Bắt đầu tính lại từ ngày"}</label>
        <DateInput id="wait-date" name="effective" min={start} max={today} required aria-describedby="wait-hint" />
        <p className="field-hint" id="wait-hint">{operation === "PAUSE" ? "Dừng từ ngày kế tiếp. Chọn ngày chốt kỳ nếu thu đủ lãi cả kỳ." :
          "Áp dụng lại lãi suất từ đầu ngày chọn, giữ nguyên chu kỳ cũ."}</p>
      </div>}
      {(operation === "PAUSE" || operation === "REMINDER") && <>
        <div className="field-group"><label htmlFor="wait-mode">Nhắc gốc</label>
          <select id="wait-mode" name="mode" value={mode} onChange={e => setMode(e.target.value)}>
            <option value="MONTHLY">Hằng tháng</option><option value="ONCE">Một lần</option><option value="OFF">Tắt nhắc</option>
          </select>
          <p className="field-hint">Có thể chưa hẹn ngày trả. Ngày nhắc không thay đổi ngày đáo hạn.</p>
        </div>
        {mode === "MONTHLY" && <div className="field-group"><label htmlFor="wait-day">Ngày nhắc trong tháng</label>
          <input id="wait-day" name="monthDay" type="number" inputMode="numeric" min={1} max={31} required defaultValue={current?.monthDay ?? 21} />
          <p className="field-hint">Nếu tháng thiếu ngày đã chọn, nhắc vào cuối tháng.</p></div>}
        {mode === "ONCE" && <div className="field-group"><label htmlFor="wait-once">Ngày nhắc một lần</label>
          <DateInput id="wait-once" name="onceOn" min={today} required defaultValue={current?.onceOn ?? ""} /></div>}
      </>}
      {preview && <fieldset className="settlement-preview" aria-live="polite"><legend>Đối chiếu đến {formatDate(preview.asOf)}</legend>
        <dl>
          <div><dt>{operation === "PAUSE" ? "Dừng lãi từ" : operation === "RESUME" ? "Tính lại từ" : "Mốc điều chỉnh"}</dt><dd>{formatDate(preview.effective)}</dd></div>
          <div><dt>Dư gốc giữ nguyên</dt><dd>{formatVnd(preview.principal)}</dd></div>
          <div><dt>Lãi trước điều chỉnh</dt><dd>{formatVnd(preview.before)}</dd></div>
          <div><dt>Lãi sau điều chỉnh</dt><dd>{formatVnd(preview.after)}</dd></div>
          <div><dt>Chênh lệch lãi</dt><dd>{formatVnd(preview.delta)}</dd></div>
          <div><dt>Nhắc gốc tiếp theo</dt><dd>{preview.next ? formatDate(preview.next) : "Không có"}</dd></div>
        </dl>
        <input type="hidden" name="expected" value={preview.token} />
        <label className="confirmation-field"><input type="checkbox" required name="confirmation" value="confirmed" />
          <span>Tôi đã đối chiếu và đồng ý điều chỉnh. Các giao dịch đã ghi được giữ nguyên.</span></label>
      </fieldset>}
      <ActionMessage state={state} />
      <FormSubmit disabled={state.ok}>{preview ? "Xác nhận điều chỉnh" : "Xem chênh lệch"}</FormSubmit>
    </BusinessForm>
  </details>;
}
