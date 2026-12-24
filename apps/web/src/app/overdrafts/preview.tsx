import Link from "next/link";
import { ReviewLines } from "./review-lines";
import { Card } from "@/components/ui";
import { formatDate, formatVnd } from "@/lib/business/format";
import { describe, type Account, type Book } from "./model";
import { TransferForm } from "./transfer-form";

const transactions: Record<string, string> = {
  PRINCIPAL_PAYMENT: "Trả gốc", INTEREST_PAYMENT: "Trả lãi", DISBURSEMENT: "Giải ngân",
  EXPENSE: "Chi phí", REVERSAL: "Giao dịch đảo",
};

export function Preview({ book, account, title, owner }: { owner: boolean; book: Book; account?: Account; title: string }) {
  const loan = book.comparison;
  const back = account ? "/overdrafts?account=" + account.id : "/overdrafts";
  if (!loan) return <Card>
    <h2>Xem trước chuyển đổi</h2>
    <p>Chọn khoản đi vay đang theo dõi để đối chiếu với {title || "hạn mức dự kiến"}. Không ghi sổ.</p>
    {!book.loans.length && <p>Chưa có khoản đi vay phù hợp.</p>}
    {book.loans.map(l => <Link className="od-row od-link" key={l.id} prefetch={false}
      href={back + (account ? "&" : "?") + "loan=" + l.id}>
      <strong>{l.name}</strong><span>{formatDate(l.day)} · {formatVnd(l.amountVnd)}</span>
    </Link>)}
  </Card>;

  const original = book.loans.find(l => l.id === loan.id);
  const sameBank = original?.bank === account?.counterpartyId;
  const reversed = new Set(loan.entries.map(e => e.reversalOf));
  const keep = loan.entries.filter(e => e.kind === "DISBURSEMENT" || e.reversalOf || reversed.has(e.id));
  const check = loan.entries.filter(e => e.kind !== "DISBURSEMENT" && !e.reversalOf && !reversed.has(e.id));
  const ledger = [...book.history, ...(book.billing?.entries ?? [])];
  const cancelled = new Set(ledger.map(e => e.reversalOf));
  const active = ledger.filter(e => !e.reversalOf && !cancelled.has(e.id) && e.amountVnd && e.kind !== "OPEN");
  const draw = sameBank && original && account && active.some(e => {
    if (e.kind !== "DRAW" || e.amountVnd !== original.amountVnd) return false;
    const days = (Date.parse(original.day) - Date.parse(e.day)) / 86400000;
    return days >= 0 && days <= account.graceDays;
  });
  const eligible = owner && sameBank && account && original && !account.closed &&
    !check.length && !!book.billing?.noticeDay &&
    !ledger.some(e => !e.reversalOf && !cancelled.has(e.id) && e.kind !== "OPEN" && e.kind !== "CONFIG");
  function show(e: typeof keep[number]) {
    return <div className="od-line" key={e.id}>
      <strong>{transactions[e.kind] ?? e.kind} · {formatDate(e.day)} · {formatVnd(e.amountVnd)}</strong>
      {reversed.has(e.id) && " · Đã đảo"}
      {e.reason && <p>{e.reason}</p>}
    </div>;
  }
  return <>
    <Card>
      <Link href={back}>← Quay lại sổ thấu chi</Link>
      <h2>Xem trước chuyển đổi{!eligible && " · Chỉ đọc"}</h2>
      <dl className="od-metrics">
        <div><dt>Gốc còn lại · {loan.name}</dt><dd>{formatVnd(loan.outstandingVnd)}</dd></div>
        <div><dt>Đã dùng · {title || "Chưa mở hạn mức"}</dt><dd>{account ? formatVnd(account.outstandingVnd) : "—"}</dd></div>
      </dl>
      <p className="od-warning">{account && !sameBank ? "Khác đối tác. Kiểm tra lại tài khoản. " :
        draw ? "Đã có lần rút cùng số tiền trong khoảng ngày có thể trùng. " : ""}
        Không nhập lại tiền đã vay. Phải xử lý phần gốc cũ khi chuyển để tránh cộng hai lần.</p>
    </Card>
    <Card>
      <h2>Giữ</h2>
      <p>Giữ lịch sử giải ngân và các cặp đã đảo làm căn cứ đối chiếu.</p>
      {keep.map(show)}
      <ReviewLines key={loan.id + account?.id} entries={check} />
      {!!check.length && <p className="od-warning">Chưa thể chuyển gốc khi còn giao dịch ngoài giải ngân chưa được xử lý. Giữ nguyên khoản đã trả đúng chứng từ.</p>}
      <h2>Bổ sung</h2>
      {!account && <p>Điều khoản hạn mức, ngày mở và ưu đãi lần đầu.</p>}
      {!draw && <p>Xác minh ngày rút đầu và số tiền sử dụng trước khi chuyển gốc.</p>}
      {!book.billing?.noticeDay && <p>Ngày ngân hàng thông báo nợ hằng tháng.</p>}
      <p>Kiểm tra các kỳ, dòng chốt lãi, ngày đến hạn và mã thanh toán còn thiếu theo sao kê.</p>
      {!!active.length && <>
        <h2>Đã ghi tại {title}</h2>
        {active.map(e => <div className="od-line" key={e.id}>{formatDate(e.day)} · {describe(e)}</div>)}
      </>}
    </Card>
    {eligible && <TransferForm key={loan.id + account.id + book.version} loan={loan.id} account={account} latest={original.day} />}
  </>;
}
