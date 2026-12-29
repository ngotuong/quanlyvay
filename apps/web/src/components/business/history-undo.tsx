"use client";

import { useEffect, useId, useRef, useState } from "react";
import { undoLoanHistoryAction } from "@/app/actions/business";
import { BottomSheet, Button } from "@/components/ui";
import { initialBusinessActionState } from "@/lib/business/action-state";
import { formatDate, formatVnd } from "@/lib/business/format";
import { ActionMessage, BusinessForm, FieldError, FormSubmit } from "./form-parts";
import { useBusinessAction } from "./use-business-action";

const statuses = { ACTIVE: "Đang hoạt động", OVERDUE: "Quá hạn", BAD_DEBT: "Nợ xấu" };

type Props = {
  loanId: string;
  target: string;
  kind: "event" | "restructure";
  label: string;
  date: string;
};

export function HistoryUndo(props: Props) {
  const [open, setOpen] = useState(false);
  return <>
    <Button variant="ghost" aria-haspopup="dialog"
      aria-label={`Hoàn tác ${props.label} ngày ${formatDate(props.date)}`}
      onClick={() => setOpen(true)}>Hoàn tác</Button>
    {open && <UndoDialog {...props} close={() => setOpen(false)} />}
  </>;
}

function UndoDialog({ loanId, target, kind, label, date, close }: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const reasonId = useId();
  const [key] = useState(() => crypto.randomUUID());
  const [state, submit, pending, reset] = useBusinessAction(undoLoanHistoryAction, initialBusinessActionState);
  const preview = state.undoPreview;
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return <BottomSheet ref={dialog} title={`Hoàn tác ${label.toLocaleLowerCase("vi")}`}
    eyebrow={formatDate(date)} closeDisabled={pending} onRequestClose={close}>
    <BusinessForm action={submit} state={state} className="compact-form"
      onChange={e => { if (e.target.getAttribute("name") === "reason" && preview) reset(); }}>
      <input type="hidden" name="loanId" value={loanId} />
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="target" value={target} />
      <input type="hidden" name="idempotencyKey" value={key} />
      <div className="field-group">
        <label htmlFor={reasonId}>Lý do hoàn tác</label>
        <input name="reason" id={reasonId} required maxLength={500} />
        <FieldError state={state} name="reason" />
      </div>
      {preview && <>
        <input type="hidden" name="expected" value={preview.token} />
        <fieldset className="settlement-preview" aria-live="polite">
          <legend>Số dư đến {formatDate(preview.asOf)}</legend>
          <dl>
            <div><dt>Gốc trước</dt><dd>{formatVnd(preview.principalBefore)}</dd></div>
            <div><dt>Gốc sau</dt><dd>{formatVnd(preview.principalAfter)}</dd></div>
            <div><dt>Lãi trước</dt><dd>{formatVnd(preview.interestBefore)}</dd></div>
            <div><dt>Lãi sau</dt><dd>{formatVnd(preview.interestAfter)}</dd></div>
            <div><dt>Trạng thái sau</dt><dd>{statuses[preview.statusAfter]}</dd></div>
          </dl>
          {kind === "restructure" && <p>Đảo cả gốc đã trả và lãi chốt kèm theo. Khôi phục chu kỳ trước.</p>}
          {preview.reset && <p>Mốc mở kỳ lãi đi kèm cũng sẽ được hoàn tác.</p>}
          {BigInt(preview.interestAfter) < BigInt(0) && <p>Lãi âm là tiền lãi đã đóng dư.</p>}
        </fieldset>
        <label className="checkbox-row"><input type="checkbox" required name="confirmation" value="confirmed" />
          Tôi đã kiểm tra số dư sau hoàn tác</label>
      </>}
      <ActionMessage state={state} />
      <FormSubmit danger={Boolean(preview)}>{preview ? "Xác nhận hoàn tác" : "Xem trước số dư"}</FormSubmit>
      <Button variant="secondary" onClick={close}>Hủy</Button>
    </BusinessForm>
  </BottomSheet>;
}
