import Link from "next/link";
import { PrivacyAmount, PrivacyRegion } from "@/components/app/privacy-provider";
import { formatDate, formatVnd } from "@/lib/business/format";
import type { ProfitBridge } from "@/lib/business/types";
import { accountName } from "../overdrafts/model";
import "./profit-details.css";

function Amounts({ values }: { values: Record<string, string> }) {
  return <dl>{Object.entries(values).map(([label, amount]) =>
    <div key={label}><dt>{label}</dt><dd>{formatVnd(amount)}</dd></div>)}</dl>;
}

export function ProfitDetails({ bridge, period }: { bridge: ProfitBridge; period: string }) {
  return <details className="profit-details">
    <summary>Chênh lệch lãi ròng <span className="privacy-amount"><PrivacyAmount value={formatVnd(bridge.gapVnd)} /></span></summary>
    <PrivacyRegion>
      <div className="profit-breakdown">
        <h2>Phát sinh trừ thực thu</h2>
        <p>{period} · Chi phí khác được trừ như nhau ở cả hai chỉ số.</p>
        <Amounts values={{
          "Cho vay · phát sinh − đã thu": bridge.lendingVnd,
          "Vay thông thường · đã trả − phát sinh": bridge.borrowingVnd,
          "Thấu chi · đã trả − phát sinh": bridge.overdraftVnd,
        }} />
        <p>Cuối tháng vẫn có thể chênh lệch nếu ngày thu hoặc trả lãi khác kỳ phát sinh.</p>
        {bridge.facilities.length > 0 && <>
          <h2>Thấu chi theo hạn mức</h2>
          <p>Lãi phát sinh tính theo dư cuối ngày đến tối đa {formatDate(bridge.asOf)}. Khi có sao kê, phần điều chỉnh được phân bổ về kỳ sử dụng.</p>
          <div className="profit-accounts">
            {bridge.facilities.map(a => <section key={a.id}>
              <h3><Link href={"/overdrafts?account=" + a.id} prefetch={false}>{accountName(a)} · {a.bank} →</Link></h3>
              <Amounts values={{
                "Tạm tính trong kỳ": a.estimatedVnd,
                "Điều chỉnh": a.adjustmentVnd,
                "Phát sinh": a.accruedVnd,
                "Đã chốt trong kỳ": a.postedVnd,
                "Đã trả trong kỳ": a.paidVnd,
              }} />
              <h4>Số dư ngày {formatDate(bridge.asOf)}</h4>
              <Amounts values={{
                "Tạm tính chưa chốt": a.unpostedAsOfVnd,
                "Đã chốt chưa trả": a.postedUnpaidAsOfVnd,
              }} />
              {a.needsReview && <p className="profit-warning">Cần đối chiếu tổng sao kê và lịch sử rút, trả.</p>}
              {a.inferred && <p>Thiếu tổng sao kê. Tạm coi dòng chốt còn lại là chốt đủ.</p>}
            </section>)}
          </div>
        </>}
      </div>
    </PrivacyRegion>
  </details>;
}
