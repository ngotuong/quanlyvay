import { FinanceTabs } from "@/components/app/finance-tabs";
import { redirect } from "next/navigation";
import { PrivacyForm } from "@/components/app/privacy-provider";
import { Card } from "@/components/ui";
import { requireAuthenticatedProfile } from "@/lib/auth/session";
import { formatDate, formatVnd, todayInVietnam } from "@/lib/business/format";
import { createClient } from "@/lib/supabase/server";
import { EntryForm } from "./entry-form";
import { labels, metrics, type Portfolio, type Summary } from "./model";
import "./investments.css";

const highlights: (keyof Summary)[] = ["capital", "net", "pending"];
const keys = Object.keys(metrics) as (keyof Summary)[];
const breakdown = keys.filter(key => !highlights.includes(key));

function Totals({ values, fields = keys, className = "inv-metrics" }: {
  values: Summary; fields?: (keyof Summary)[]; className?: string;
}) {
  return <dl className={className}>
    {fields.map(key => <div key={key}><dt>{metrics[key]}</dt><dd>{formatVnd(values[key])}</dd></div>)}
  </dl>;
}

export default async function InvestmentsPage() {
  if ((await requireAuthenticatedProfile()).role !== "OWNER") redirect("/dashboard");
  const {data,error} = await (await createClient()).rpc("read_investments");
  if (error || !data) throw new Error("Không thể tải danh mục đầu tư.");
  const {summary, projects} = data as Portfolio;
  const today = todayInVietnam();
  return <>
    <FinanceTabs active="investments" isOwner />
    <PrivacyForm><div className="investments">
      <Card>
        <Totals values={summary} fields={highlights} className="finance-balance" />
        <details className="finance-extra">
          <summary>Chi tiết danh mục</summary>
          <Totals values={summary} fields={breakdown} />
          <p className="inv-hint">Lãi ròng thực nhận bằng lợi nhuận đã nhận trừ lãi ngân hàng đã trả.</p>
        </details>
        <details key={projects.length}>
          <summary className="finance-action">Tạo dự án</summary>
          <EntryForm today={today} />
        </details>
      </Card>
      <Card>
        <h2>Dự án ({projects.length})</h2>
        {!projects.length && <p>Tạo dự án đầu tiên để ghi vốn góp và các kỳ chia lợi nhuận.</p>}
        {projects.map(p => <article key={p.id}>
          <details>
            <summary className="inv-project">
              <span>{p.name}<small>Chờ nhận {formatVnd(p.summary.pending)}</small></span>
              <span>{formatVnd(p.summary.capital)}<small>Lãi ròng {formatVnd(p.summary.net)}</small></span>
            </summary>
            <Totals values={p.summary} />
            <details>
              <summary className="finance-action">Ghi giao dịch</summary>
              <EntryForm project={p.id} entries={p.entries} today={today} />
            </details>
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
        </article>)}
      </Card>
    </div></PrivacyForm>
  </>;
}
