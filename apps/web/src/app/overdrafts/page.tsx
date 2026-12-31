import { FinanceTabs } from "@/components/app/finance-tabs";
import { Landmark, Settings2 } from "lucide-react";
import Link from "next/link";
import { z } from "zod";
import { PrivacyForm } from "@/components/app/privacy-provider";
import { Card } from "@/components/ui";
import { requireAuthenticatedProfile } from "@/lib/auth/session";
import { formatDate, formatVnd } from "@/lib/business/format";
import { barPercentage } from "@/lib/business/percentage.mjs";
import { createClient } from "@/lib/supabase/server";
import { EntryForm } from "./entry-form";
import { annual, describe, period, accountName, type Account, type Book, type Entry, type Statement } from "./model";
import { TransferForm } from "./transfer-form";
import { Preview } from "./preview";
import "./overdrafts.css";

function Metrics({ values }: { values: Record<string, string | null> }) {
  return <dl className="od-metrics">{Object.entries(values).map(([label, value]) =>
    <div key={label}><dt>{label}</dt><dd>{value === null ? "—" : formatVnd(value)}</dd></div>)}</dl>;
}

function Bill({ item: s }: { item: Statement }) {
  const comparison = { UNKNOWN: "Chưa có tổng ngân hàng", MATCH: "Khớp sao kê", MISMATCH: "Lệch sao kê" };
  return <details className="od-line">
    <summary>
      <span>{period(s)}</span>
      <span className={s.overdue ? "od-warning" : ""}>
        {s.unpaidVnd !== "0" ? (s.overdue ? "Quá hạn " : "Còn ") + formatVnd(s.unpaidVnd)
          : s.postedVnd !== "0" ? "Đã trả " + formatVnd(s.paidVnd) : "Chưa chốt"}
      </span>
      {s.bankComparison === "MISMATCH" && <span className="od-warning">Lệch sao kê</span>}
    </summary>
    <p>{s.actualNotice ? "Báo nợ " + formatDate(s.actualNotice) : "Dự kiến báo nợ " + formatDate(s.plannedNotice)}
      {s.dueOn && " · Hạn trả " + formatDate(s.dueOn)}{s.remindOn && " · Nhắc " + formatDate(s.remindOn)}</p>
    <Metrics values={{
      "Chốt cuối tháng": s.monthEndVnd, "Chốt còn lại": s.remainderVnd,
      "Tổng đã chốt": s.postedVnd, "Đã trả": s.paidVnd,
      ["Ước đến " + formatDate(s.estimatedThrough)]: s.estimatedVnd,
      "Chốt trừ ước tính": s.postedMinusEstimateVnd, "Tổng ngân hàng": s.bankTotalVnd,
      "Chốt trừ ngân hàng": s.postedMinusBankVnd,
    }} />
    <strong className={s.bankComparison === "MISMATCH" ? "od-warning" : ""}>{comparison[s.bankComparison]}</strong>
  </details>;
}

function journal(entries: Entry[]) {
  const byId = new Map(entries.map(e => [e.id,e]));
  const reversed = new Set(entries.map(e => e.reversalOf));
  return entries.map(entry => ({
    entry, original: entry.reversalOf ? byId.get(entry.reversalOf) : null, reversed: reversed.has(entry.id),
  }));
}

function Workspace({ book, writer, owner, manage }: { manage: boolean; owner: boolean; book: Book; writer: boolean }) {
  const account = book.facilities.find(a => a.id === book.selected);
  const bank = (a: Account) => book.banks.find(b => b.id === a.counterpartyId)?.name;
  const title = account ? accountName(account) + " · " + bank(account) : "";
  const { billing } = book;
  const preview = writer && <Preview owner={owner} book={book} account={account} title={title} />;
  if (book.comparison) return preview;
  const back = account ? "/overdrafts?account=" + account.id : "/overdrafts";
  const settings = back + (account ? "&" : "?") + "manage=1";
  const openingForm = book.namedOpenings ? <details key={book.openVersion}>
    <summary className={account ? undefined : "finance-action"}>{account ? "Mở hạn mức mới" : "Mở hạn mức"}</summary>
    <EntryForm accounts={book.facilities.map(({ id, product, counterpartyId, nickname, number, closed }) =>
      ({ id, product, counterpartyId, nickname, number, closed }))} banks={book.banks} today={book.through} version={book.openVersion} />
  </details> : <p>Chức năng mở hạn mức đang được cập nhật.</p>;
  if (manage && writer) return <>
    <Link href={back}>← Quay lại sổ thấu chi</Link>
    {account && <Card><h2>{title}</h2>
      {openingForm}
    </Card>}
    {owner && account && book.transfer?.source && <TransferForm key={book.transfer.id + book.version}
      account={account} latest={book.through} loan={book.transfer.source.loan} undo={book.transfer} />}
    {preview}
  </>;
  if (!account || !billing) return <Card>
    <h2>Chưa có tài khoản thấu chi</h2>
    {writer && <>
      {openingForm}
      <Link href={settings} prefetch={false}>Quản lý hạn mức</Link>
    </>}
  </Card>;
  const rows = [...journal(book.history), ...journal(billing?.entries ?? [])]
    .sort((a,b) => b.entry.createdAt.localeCompare(a.entry.createdAt));
  const targets = rows.filter(({entry:e,reversed}) => !reversed && !e.reversalOf && e.id !== book.transfer?.id && e.kind !== "OPEN" &&
    (!account?.closed || "statementId" in e || e.kind === "CLOSE")).map(row => row.entry);
  return <>
    {book.facilities.length > 1 && <Card>
      <div className="od-row"><h2>Tổng dư nợ thấu chi</h2><strong className="od-total">{formatVnd(book.outstandingVnd)}</strong></div>
      <div className="od-accounts">
        {book.facilities.map(a => <Link key={a.id} href={"/overdrafts?account=" + a.id} prefetch={false}
          aria-current={a.id === book.selected ? "page" : undefined}>
          <strong>{accountName(a)} · {bank(a)}</strong>
          <div>{a.closed ? "Đã đóng" : "Đã dùng " + formatVnd(a.outstandingVnd)}</div>
        </Link>)}
      </div>
    </Card>}
    <Card key={"account-" + account.id}>
      <div className="od-row">
        <div className="od-product">
          <span className="page-title-icon"><Landmark aria-hidden size={22} /></span>
          <div><h2>{accountName(account)}{account.closed && " · Đã đóng"}</h2>
            <span>{annual(account.annualPercent)}</span></div>
        </div>
        {writer && <Link href={settings} className="od-settings" prefetch={false} aria-label="Quản lý hạn mức" title="Quản lý hạn mức">
          <Settings2 aria-hidden size={20} />
        </Link>}
      </div>
      <dl className="finance-balance">
        <div>
          <dt>Dư nợ gốc</dt><dd>{formatVnd(account.outstandingVnd)}
            <span className="od-usage" aria-hidden><span style={{width:barPercentage(account.outstandingVnd, account.limitVnd)}} /></span>
          </dd>
        </div>
        <div><dt>Hạn mức</dt><dd>{formatVnd(account.limitVnd)}</dd></div>
        <div><dt>Khả dụng</dt><dd>{formatVnd(account.availableVnd)}</dd></div>
        {account.unpostedAsOfVnd != null && <div className="od-unpaid"><dt>Tạm tính chưa chốt</dt><dd>{formatVnd(account.unpostedAsOfVnd)}</dd></div>}
        <div className="od-unpaid"><dt>Lãi chốt chưa trả</dt><dd>{formatVnd(billing.unpaidVnd)}</dd></div>
      </dl>
      {account.needsReview && <p className="od-warning">Cần đối chiếu sao kê với tổng lãi và lịch sử rút, trả.</p>}
      {account.inferred && <p>Đã tạm coi dòng chốt còn lại là chốt đủ khi thiếu tổng sao kê.</p>}
      {!billing.noticeDay && <p className="od-warning">Cài ngày báo nợ trước khi mở kỳ sao kê.</p>}
      <details className="finance-extra">
        <summary>Điều khoản &amp; lịch báo nợ</summary>
        <p>Đối tác {bank(account)} · Mở {formatDate(account.openedOn)} · {account.dayBasis} ngày/năm</p>
        <p>{account.firstDrawOn ? "Rút lần đầu " + formatDate(account.firstDrawOn) : "Chưa rút tiền"}
          {!!account.graceDays && " · Miễn một lần " + account.graceDays + " ngày"}
          {account.graceThrough && " đến hết " + formatDate(account.graceThrough)}</p>
        {!!billing.noticeDay && <p>Báo nợ ngày {billing.noticeDay} hằng tháng. Hạn trả theo từng kỳ.</p>}
        <p>Lãi tạm tính {formatVnd(account.estimatedInterestVnd)} · {account.chargedDays} ngày tính lãi từ {formatDate(book.from)}</p>
      </details>
      {writer && <details>
        <summary className="finance-action">Ghi giao dịch</summary>
        <EntryForm banks={[]} today={book.through} version={book.version}
          facility={account.id} title={title} targets={targets} statements={billing.statements}
          closed={account.closed} configured={!!billing.noticeDay} />
      </details>}
    </Card>
    <Card key={"bills-" + account.id}>
      <h2>Sao kê</h2>
      {!billing.statements.length && <p>Chưa có kỳ sao kê. Lãi tạm tính chưa được ghi vào sổ.</p>}
      {billing.statements.map(s => <Bill key={s.id} item={s} />)}
    </Card>
    <Card key={"history-" + account.id}>
      <details>
        <summary>Lịch sử giao dịch</summary>
        {rows.map(({entry: e, original, reversed}) => <div className="od-line" key={("statementId" in e ? "s" : "g") + e.id}>
          <div className="od-row"><strong>{describe(e)}{reversed && " · Đã đảo"}</strong><time dateTime={e.day}>{formatDate(e.day)}</time></div>
          {original && <p>Giao dịch gốc · {describe(original)}</p>}
          {e.reason && e.id !== book.transfer?.id && <p>{e.reason}</p>}
        </div>)}
      </details>
    </Card>
  </>;
}

const query = z.object({ account: z.uuid().optional(), loan: z.uuid().optional(), manage: z.literal("1").optional() });
export default async function OverdraftPage({ searchParams }: { searchParams: Promise<Record<string,string | string[] | undefined>> }) {
  const { role } = await requireAuthenticatedProfile();
  const writer = role !== "VIEWER";
  const params = query.safeParse(await searchParams);
  async function readBook(params: z.infer<typeof query>) {
    const client = await createClient();
    const args = { p_facility: params.account ?? null, p_loan: params.loan ?? null };
    const result = await client.rpc("overdraft_workspace_c158", args);
    if (result.error?.code === "PGRST202") return client.rpc("overdraft_workspace", args);
    return result;
  }
  const result = params.success && (writer || (!params.data.loan && !params.data.manage)) ? await readBook(params.data) : null;
  return <>
    <FinanceTabs active="overdrafts" isOwner={role === "OWNER"} />
    <PrivacyForm><div className="od-book">
      {result?.data && !result.error ? <Workspace manage={params.data?.manage === "1"} owner={role === "OWNER"} book={result.data} writer={writer} /> :
        <p role="alert">Không thể mở sổ hoặc bản đối chiếu. <Link href="/overdrafts">Tải lại danh sách</Link></p>}
    </div></PrivacyForm>
  </>;
}
