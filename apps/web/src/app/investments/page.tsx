import { ChartNoAxesCombined } from "lucide-react";
import { redirect } from "next/navigation";
import { PrivacyForm } from "@/components/app/privacy-provider";
import { Card } from "@/components/ui";
import { requireAuthenticatedProfile } from "@/lib/auth/session";
import { formatDate, formatVnd, todayInVietnam } from "@/lib/business/format";
import { createClient } from "@/lib/supabase/server";
import { EntryForm } from "./entry-form";
import { labels, metrics, type Portfolio, type Summary } from "./model";
import "./investments.css";

function Totals({ values }: { values: Summary }) {
  return <dl className="inv-metrics">{Object.entries(metrics).map(([key,label]) =>
    <div key={key}><dt>{label}</dt><dd>{formatVnd(values[key as keyof Summary])}</dd></div>)}</dl>;
}

export default async function InvestmentsPage() {
  if ((await requireAuthenticatedProfile()).role !== "OWNER") redirect("/dashboard");
  const {data,error} = await (await createClient()).rpc("read_investments");
  if (error || !data) throw new Error("Không thể tải danh mục đầu tư.");
  const {summary, projects} = data as Portfolio;
  const today = todayInVietnam();
  return <>
    <div className="page-heading-row"><div className="page-title-lockup">
      <span className="page-title-icon"><ChartNoAxesCombined /></span><h1>Đầu tư</h1>
    </div></div>
    <PrivacyForm><div className="investments">
      <Card>
        <h2>Danh mục · {projects.length} dự án</h2>
        <Totals values={summary} />
        <p className="inv-hint">Lãi ròng thực nhận bằng lợi nhuận đã nhận trừ lãi ngân hàng đã trả.</p>
      </Card>
      <Card><EntryForm today={today} /></Card>
      {!projects.length && <p>Tạo dự án đầu tiên để ghi vốn góp và các kỳ chia lợi nhuận.</p>}
      {projects.map(p => <Card key={p.id} as="article">
        <details>
          <summary>{p.name} <span>{formatVnd(p.summary.capital)}</span></summary>
          <Totals values={p.summary} />
          <EntryForm project={p.id} entries={p.entries} today={today} />
          <h3>Lịch sử giao dịch</h3>
          {!p.entries.length && <p>Chưa ghi giao dịch nào.</p>}
          {p.entries.map(e => {
            const linked = p.entries.find(item => item.id === e.target);
            return <div className="inv-entry" key={e.id}>
              <div><strong>{labels[e.kind]} {e.reversed && "· Đã đảo"}</strong>
                <strong>{e.rate !== null ? e.rate.replace(".",",")+"%/năm" : e.amount && formatVnd(e.amount)}</strong></div>
              <p>{formatDate(e.day)}{e.until && " – "+formatDate(e.until)}{e.note && " · "+e.note}</p>
              {linked && <p>{labels[linked.kind]} ngày {formatDate(linked.day)} · {linked.rate !== null ? linked.rate+"%" : formatVnd(linked.amount)}</p>}
              {e.kind === "period" && !e.reversed && <>
                <p>Chờ nhận <strong>{formatVnd(e.remaining)}</strong></p>
                {e.benchmark === null ? <p>Thiếu lãi suất tiền gửi trong kỳ.</p> :
                  <p>Lãi gửi giả định {formatVnd(e.benchmark)} · Chênh lệch trước chi phí vay <strong>{formatVnd(e.difference)}</strong></p>}
              </>}
            </div>;
          })}
        </details>
      </Card>)}
    </div></PrivacyForm>
  </>;
}
