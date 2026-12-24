"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, DateInput } from "@/components/ui";
import { formatDate, formatVnd } from "@/lib/business/format";
import { transferOverdraft } from "./actions";
import { annual, products, type Account, type TransferPreview } from "./model";

type Props = {
  loan: string; account: Account; latest: string;
  undo?: { id: string; day: string };
};

export function TransferForm({ loan, account, latest, undo }: Props) {
  const router = useRouter();
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [review, setReview] = useState<{ id: string; data: TransferPreview } | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;
    const form = new FormData(event.currentTarget);
    const id = review?.id ?? crypto.randomUUID();
    const day = review?.data.day ?? undo?.day ?? form.get("drawDay");
    busy.current = true;
    setPending(true);
    setMessage("");
    try {
      const state = await transferOverdraft({
        id, loan, facility: account.id, day, undo: undo?.id ?? null,
        confirmation: review ? { version: review.data.version, checked: form.has("checked") } : undefined,
      });
      if (state.error) setMessage(state.error);
      if (state.preview) setReview({ id, data: state.preview });
      if (state.saved) router.replace("/overdrafts?account=" + account.id);
    } catch {
      setMessage("Chưa nhận được kết quả. Kiểm tra kết nối và thử lại cùng yêu cầu.");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  const item = review?.data;
  return <Card>
    <h2>{undo ? "Hoàn tác chuyển sổ" : "Chuyển gốc sang " + products[account.product]}</h2>
    <form className="od-review" onSubmit={submit}>
      {!item ? <>
        {undo ? <p>Khôi phục khoản đi vay cũ và đảo lần rút tương ứng. Cần kiểm tra giao dịch phát sinh trước.</p> : <>
          <p>Nhập ngày sử dụng tiền đầu tiên theo sao kê. Ngày ghi cũ phải trùng ngày rút hoặc ngày bắt đầu chịu lãi.</p>
          <div className="od-fields"><label>Ngày rút thực tế
            <DateInput name="drawDay" min={account.openedOn} max={latest} required disabled={pending} />
          </label></div>
        </>}
        <div className="od-row"><Button type="submit" disabled={pending}>
          {undo ? "Xem trước hoàn tác" : "Xem trước chuyển gốc"}
        </Button></div>
      </> : <>
        <p>{item.name} · Ghi cũ {formatDate(item.originalDay)} · {products[item.product]} · Hạn mức {formatVnd(item.limitVnd)}</p>
        <dl className="od-metrics">
          <div><dt>Gốc khoản cũ sau thao tác</dt><dd>{formatVnd(undo ? item.amountVnd : "0")}</dd></div>
          <div><dt>Thấu chi sau thao tác</dt><dd>{formatVnd(undo ? "0" : item.amountVnd)}</dd></div>
          <div><dt>Tổng gốc giữ nguyên</dt><dd>{formatVnd(item.amountVnd)}</dd></div>
          <div><dt>Ngày rút thực tế</dt><dd>{formatDate(item.day)}</dd></div>
        </dl>
        {undo ? <p>Sổ cũ sẽ tính lãi lại theo điều khoản ban đầu. Lịch nhắc được xét lại khi hệ thống chạy.</p> : <>
          <p>Miễn {account.graceDays} ngày một lần. Tính lãi từ {formatDate(item.firstCharged)} theo {annual(item.rate)}, cơ sở {item.basis} ngày.</p>
          <p>Báo nợ ngày {item.noticeDay} hằng tháng. Hạn thanh toán theo từng sao kê.</p>
          <p className="od-warning">Lãi theo sổ cũ đến {formatDate(item.asOf)} là {formatVnd(item.oldInterestVnd)}.
            Khoản này sẽ ngừng tính vào tổng. Nhập riêng lãi chốt và tiền đã trả theo chứng từ.</p>
        </>}
        <p>Giữ lịch sử của {item.history.length} giao dịch. Không ghi khoản thanh toán mới.</p>
        <div className="od-line"><label className="od-confirm">
          <input type="checkbox" name="checked" required disabled={pending} />
          Tôi đã đối chiếu hai sổ, ngày rút và chứng từ lãi.
        </label></div>
        <div className="od-row">
          <Button type="button" variant="secondary" disabled={pending} onClick={() => { setReview(null); setMessage(""); }}>Quay lại</Button>
          <Button type="submit" variant={undo ? "danger" : "primary"} disabled={pending}>
            {undo ? "Xác nhận hoàn tác" : "Xác nhận chuyển gốc"}
          </Button>
        </div>
      </>}
      {pending && <p role="status">Đang kiểm tra hai sổ…</p>}
      {message && <p role="alert">{message} <a href={"/overdrafts?account=" + account.id}>Tải lại sổ</a></p>}
    </form>
  </Card>;
}
