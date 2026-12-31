"use client";

import Link from "next/link";
import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Button, DateInput, Input, Select, VndInput } from "@/components/ui";
import { formatDate, formatVnd } from "@/lib/business/format";
import { postOverdraft } from "./actions";
import { accountName, type Account, annual, describe, labels, period, products, type Entry, type Named, type Statement } from "./model";
import { command, type Kind } from "./schema";

type Props = {
  today: string; version: string; banks: Named[]; facility?: string; title?: string;
  accounts?: Pick<Account, "id" | "product" | "counterpartyId" | "nickname" | "number" | "closed">[];
  targets?: Entry[]; statements?: Statement[]; closed?: boolean; configured?: boolean;
};
const lines = ["MONTH_END","REMAINDER","PAYMENT","AUTO_PAYMENT"];

export function EntryForm(props: Props) {
  const [saved, setSaved] = useState("");
  return <>
    {saved && <p role="status">{saved}</p>}
    <Draft key={props.version} {...props} onSaved={setSaved} />
  </>;
}

function Draft({ onSaved, today, version, banks, accounts = [], facility, title, targets = [], statements = [], closed, configured }: Props & { onSaved: (message: string) => void }) {
  const router = useRouter();
  const [kind, setKind] = useState<Kind>(facility ? closed ? "REVERSE" : "DRAW" : "OPEN");
  const [bank, setBank] = useState("");
  const [product, setProduct] = useState("");
  const siblings = accounts.filter(a => a.counterpartyId === bank && a.product === product);
  const [statement, setStatement] = useState(statements[0]?.id);
  const [targetId, setTargetId] = useState("");
  const [review, setReview] = useState<{ raw: unknown; details: string[] } | null>(null);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const [stale, setStale] = useState(false);
  const busy = useRef(false);
  const request = useRef<string | null>(null);
  const opening = kind === "OPEN";
  const reverse = kind === "REVERSE";
  const target = targets.find(e => e.id === targetId);
  const selected = statements.find(s => s.id === statement);
  const defaults = kind === "SCHEDULE" ? selected : undefined;
  const line = lines.includes(kind);
  const schedule = kind === "STATEMENT" || kind === "SCHEDULE";

  function check(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current || review || stale) return;
    const input = Object.fromEntries(new FormData(event.currentTarget));
    for (const key of ["due", "actual", "reminder", "total"]) if (input[key] === "") delete input[key];
    if (reverse && target) {
      input.day = target.day;
      if ("statementId" in target) input.kind = "UNDO_LINE";
      if (target.statementId) input.statement = target.statementId;
    }
    if (opening && siblings.length) {
      const nickname = String(input.nickname ?? "").trim().replace(/\s+/gu, " ").normalize().toLowerCase();
      if (!nickname || siblings.some(a => a.nickname?.normalize().toLowerCase() === nickname)) {
        setMessage("Hãy đặt biệt danh khác với tài khoản đã có.");
        return;
      }
    }
    request.current ??= crypto.randomUUID();
    const raw = { id: request.current, version, facility: facility ?? null, input };
    const parsed = command.safeParse(raw);
    if (!parsed.success) {
      setMessage("Kiểm tra số tiền nguyên dương, lãi suất 0–100% (tối đa 10 số lẻ), ngày cuối kỳ và ngày nhắc không sau hạn trả.");
      return;
    }
    const v = parsed.data.input;
    const details = [labels[v.kind] + " · " + formatDate(v.day)];
    if (v.kind === "OPEN") {
      if (v.additional) details.push("Mở thêm tài khoản cùng sản phẩm");
      if (v.nickname) details.push("Biệt danh · " + v.nickname);
      details.push(products[v.product] + " · " + banks.find(b => b.id === v.bank)?.name,
        "Cơ sở " + v.basis + " ngày · Miễn " + v.grace + " ngày");
    } else if (title) details.push(title);
    if ("amount" in v) details.push(formatVnd(v.amount));
    if ("rate" in v) details.push(annual(v.rate));
    if ("noticeDay" in v) details.push("Báo nợ ngày " + v.noticeDay + " hằng tháng");
    if (v.kind === "STATEMENT") details.push("Đến " + formatDate(v.through) + " · Tháng báo nợ " + v.month.slice(0,7));
    if (v.kind === "SCHEDULE" || v.kind === "STATEMENT") {
      details.push("Báo thực tế " + formatDate(v.actual) + " · Hạn " + formatDate(v.due) + " · Nhắc " + formatDate(v.reminder),
        "Tổng lãi ngân hàng " + (v.total ? formatVnd(v.total) : "chưa có"));
    }
    if ((line || kind === "SCHEDULE") && selected) details.push("Kỳ " + period(selected));
    if ("reference" in v) details.push("Tham chiếu " + v.reference);
    if (reverse && target) details.push(describe(target), target.reason ?? "");
    if (v.note) details.push(v.note);
    setMessage("");
    setReview({ raw, details });
  }

  async function confirm() {
    if (!review || busy.current || stale) return;
    if (!navigator.onLine) return setMessage("Đang ngoại tuyến. Hãy kết nối mạng rồi thử lại.");
    busy.current = true;
    setPending(true);
    try {
      const result = await postOverdraft(review.raw);
      if (result.error) {
        setMessage(result.error);
        setStale(!!result.stale);
      } else {
        onSaved("Đã ghi sổ · " + labels[kind]);
        if (opening) router.replace("/overdrafts?account=" + request.current);
      }
    } catch {
      setMessage("Chưa xác nhận lưu. Hãy kết nối lại và thử lại cùng nội dung.");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return <form onSubmit={check} onChange={() => { setMessage(""); onSaved(""); }}>
    <fieldset className="od-fields" disabled={!!review || pending} hidden={!!review}>
      {opening ? <>
        <input type="hidden" name="kind" value="OPEN" />
        <p className="od-wide">Mở hạn mức chưa làm tăng dư nợ. Chỉ ghi lần rút khi chưa có khoản vay tương ứng.</p>
        <label>Ngân hàng<Select name="bank" required value={bank} onChange={e => setBank(e.target.value)}>
          <option value="">Chọn đối tác</option>
          {banks.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
        </Select></label>
        <label>Sản phẩm<Select name="product" required value={product} onChange={e => setProduct(e.target.value)}>
          <option value="">Chọn sản phẩm</option>
          {Object.entries(products).map(([id,name]) => <option key={id} value={id}>{name}</option>)}
        </Select></label>
        <label>Biệt danh{!siblings.length && " (tuỳ chọn)"}
          <Input name="nickname" required={!!siblings.length} maxLength={40} placeholder="Ví dụ, Cửa hàng" />
        </label>
        {!!siblings.length && <div className="od-wide od-line" key={bank + product}>
          <strong>Tài khoản đã có</strong>
          {siblings.map(a => <Link key={a.id} href={"/overdrafts?account=" + a.id} prefetch={false}>
            {accountName(a)}{a.closed && " · Đã đóng"}
          </Link>)}
          <label className="od-confirm"><input name="additional" type="checkbox" required value="yes" />
            Tôi đang mở thêm một tài khoản khác
          </label>
        </div>}
        <label>Số ngày trong năm<Select name="basis" required defaultValue="">
          <option value="">Theo hợp đồng</option>
          {[360,365,366].map(n => <option key={n}>{n}</option>)}
        </Select></label>
        <label>Miễn lãi lần đầu (ngày)<Input name="grace" type="number" inputMode="numeric" min={0} max={366} required /></label>
      </> : <label>Nghiệp vụ<Select name="kind" value={kind} onChange={e => {
        setKind(e.target.value as Kind);
        setTargetId("");
      }}>
        {(Object.keys(labels) as Kind[]).filter(k => !["OPEN","UNDO_LINE"].includes(k) &&
          !(closed && ["DRAW","REPAY","RATE","CLOSE"].includes(k))).map(k =>
          <option key={k} value={k} disabled={(!statements.length && (lines.includes(k) || k === "SCHEDULE")) ||
            (k === "STATEMENT" && !configured) || (k === "REVERSE" && !targets.length)}>{labels[k]}</option>)}
      </Select></label>}
      <div className="od-contents" key={kind}>
        {reverse ? <label className="od-wide">Giao dịch gốc<Select name="target" required value={targetId} onChange={e => setTargetId(e.target.value)}>
          <option value="">Chọn giao dịch cần đảo</option>
          {targets.map(e => <option key={e.id} value={e.id}>{formatDate(e.day)} · {describe(e)} {e.reason}</option>)}
        </Select></label> : <label>{opening ? "Ngày mở" : kind === "STATEMENT" ? "Từ ngày" : "Ngày giao dịch"}
          <DateInput name="day" defaultValue={today} max={today} required /></label>}
        {(opening || line || kind === "DRAW" || kind === "REPAY") &&
          <label>{opening ? "Hạn mức" : "Số tiền"} (VND)<VndInput name="amount" required /></label>}
        {(opening || kind === "RATE") && <label>Lãi suất (%/năm)<Input name="rate" required inputMode="decimal" /></label>}
        {kind === "CONFIG" && <label>Ngày báo nợ hằng tháng<Input name="noticeDay" required type="number" min={1} max={31} inputMode="numeric" /></label>}
        {kind === "STATEMENT" && <>
          <label>Đến hết ngày<DateInput name="through" required /></label>
          <label>Tháng báo nợ<Input type="month" name="month" required placeholder="YYYY-MM" /></label>
        </>}
        {(line || kind === "SCHEDULE") && <label>Kỳ sao kê<Select required name="statement" value={statement} onChange={e => setStatement(e.target.value)}>
          {statements.map(s => <option key={s.id} value={s.id}>{period(s)} · Còn {formatVnd(s.unpaidVnd)}</option>)}
        </Select></label>}
        {line && <label>Mã tham chiếu ngân hàng<Input name="reference" required maxLength={120} /></label>}
        {schedule && <div className="od-contents" key={statement}>
          <p className="od-wide">Các ô sau có thể để trống. Chỉ đặt ngày nhắc khi biết hạn trả.{defaults && " Bỏ trống sẽ xóa giá trị cũ của kỳ."}</p>
          <label>Báo nợ thực tế<DateInput name="actual" defaultValue={defaults?.actualNotice ?? ""} max={today} /></label>
          <label>Hạn trả<DateInput name="due" defaultValue={defaults?.dueOn ?? ""} /></label>
          <label>Ngày nhắc<DateInput name="reminder" defaultValue={defaults?.remindOn ?? ""} /></label>
          <label>Tổng lãi ngân hàng (VND)<VndInput name="total" defaultValue={defaults?.bankTotalVnd ?? ""} /></label>
        </div>}
        <label>{reverse ? "Lý do đảo" : "Ghi chú"}<Input name="note" required={reverse} maxLength={500} /></label>
      </div>
      <Button type="submit">Kiểm tra trước khi ghi</Button>
      {opening && <Link href="/counterparties">Quản lý đối tác</Link>}
    </fieldset>
    {review && <div className="od-review" aria-live="polite">
      <h3>Kiểm tra giao dịch</h3>
      {review.details.map((item,i) => <div key={i}>{item}</div>)}
      {stale ? <Button type="button" onClick={() => location.reload()}>Tải lại sổ</Button> :
        <div className="od-row">
          <Button type="button" variant="secondary" disabled={pending} onClick={() => { setReview(null); setMessage(""); }}>Chỉnh sửa</Button>
          <Button type="button" variant={reverse || kind === "CLOSE" ? "danger" : "primary"} disabled={pending} onClick={confirm}>
            {pending ? "Đang ghi…" : "Xác nhận ghi sổ"}
          </Button>
        </div>}
    </div>}
    {message && <p role="alert">{message}</p>}
  </form>;
}
