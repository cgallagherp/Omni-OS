import type { Metadata } from "next";
import Link from "next/link";
import { keepParams, loadRevenueIntel, revenueFilters, str, viewPeriod, withParams, type SearchParams } from "@/lib/data/intelligence";
import { addMonths } from "@/lib/metrics/revenue";
import { customerArr, monthLabel } from "@/lib/metrics/intelligence";
import { riskScores } from "@/lib/metrics/kpis";
import { PageHeader } from "@/components/os/page";
import { Card } from "@/components/ui/card";
import { ExportButton, FilterBar, ParamSelect, PeriodControls, SearchBox } from "@/components/intelligence/controls";
import { fmt } from "@/components/intelligence/format";
import { date } from "@/lib/format";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Customers" };

const PAGE = 50;

export default async function CustomersPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SearchParams> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const i = await loadRevenueIntel(slug);
  const { end, ends } = viewPeriod(sp, i.arrMonths, "month", false);
  const f = revenueFilters(i, sp);
  const base = `${i.base}/revenue`;
  const kp = keepParams(sp);
  const sort = str(sp.sort) === "change" || str(sp.sort) === "name" || str(sp.sort) === "risk" ? str(sp.sort)! : "arr";
  const search = str(sp.q)?.slice(0, 80).toLowerCase() ?? null;
  const page = Math.max(0, Number(str(sp.page) ?? 0) || 0);
  const compare = addMonths(end, -12) >= i.firstMonth ? addMonths(end, -12) : i.firstMonth;
  const cust = new Map(i.b.customers.map((c) => [c.id, c]));
  const risk = new Map(riskScores(i.b).map((r) => [r.customerId, r]));
  const all = customerArr(f.rows, end, compare)
    .map((r) => ({ ...r, c: cust.get(r.customer_id), risk: end === i.b.lastMonth ? risk.get(r.customer_id) ?? null : null }))
    .filter((r) => !search || (r.c?.name ?? r.customer_id).toLowerCase().includes(search));
  all.sort((a, b) => sort === "change" ? a.change - b.change : sort === "name" ? (a.c?.name ?? "").localeCompare(b.c?.name ?? "") : sort === "risk" ? (b.risk?.score ?? -1) - (a.risk?.score ?? -1) : b.arr - a.arr);
  const rows = all.slice(page * PAGE, (page + 1) * PAGE);
  const nav = (pg: number) => withParams(`${base}/customers`, kp, { q: search, sort, page: String(pg) });
  return (
    <div className="space-y-4">
      <PageHeader eyebrow="Revenue Intelligence" title="Customers" description={`${all.length} customers with ARR at ${monthLabel(end, true)} or ${monthLabel(compare, true)}. An analytical view of the governed customer data — not a replacement for the CRM.`} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <PeriodControls grains={["month"]} grain="month" end={end} months={ends} />
          <SearchBox placeholder="Search customers" />
          <ParamSelect name="sort" label="Sort" value={sort} options={[{ value: "arr", label: "Largest ARR" }, { value: "change", label: "Largest decrease" }, { value: "risk", label: "Renewal risk" }, { value: "name", label: "Name" }]} />
        </div>
        <div className="flex items-center gap-2">
          <FilterBar dims={f.dims} active={f.chips} />
          <ExportButton href={withParams(`${base}/export`, kp, { dataset: "customers", q: search })} />
        </div>
      </div>
      <Card>
        <div className="overflow-x-auto">
          <table className="w-full text-[13px] whitespace-nowrap tabular">
            <thead className="border-b text-xs text-muted-foreground">
              <tr><th className="px-4 py-2 text-left font-medium">Customer</th><th className="px-2 text-left font-medium">Segment</th><th className="px-2 text-left font-medium">Region</th><th className="px-2 text-left font-medium">Account owner</th><th className="px-2 text-left font-medium">Renewal</th><th className="px-2 text-right font-medium">ARR {monthLabel(end)}</th><th className="px-2 text-right font-medium">ARR {monthLabel(compare)}</th><th className="px-2 text-right font-medium">Change</th><th className="px-4 text-right font-medium">Risk</th></tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((r) => (
                <tr key={r.customer_id} className="hover:bg-accent/40">
                  <td className="px-4 py-1.5"><Link href={withParams(`${base}/customers/${r.customer_id}`, kp)} className="font-medium hover:underline">{r.c?.name ?? r.customer_id}</Link></td>
                  <td className="px-2">{i.segmentName(r.c?.segment ?? "")}</td>
                  <td className="px-2">{r.c?.region ?? "—"}</td>
                  <td className="px-2">{i.personName(r.c?.account_owner_id)}</td>
                  <td className="px-2">{r.c?.renewal_date ? date(r.c.renewal_date) : <span className="text-[var(--status-risk-ink)]">Not recorded</span>}</td>
                  <td className="px-2 text-right">{fmt(r.arr, "pence", { precise: true })}</td>
                  <td className="px-2 text-right text-muted-foreground">{fmt(r.compare, "pence", { precise: true })}</td>
                  <td className={cn("px-2 text-right", r.change < 0 && "text-[var(--status-off-ink)]")}>{r.compare ? fmt(r.changePct, "pct", { signed: true }) : r.arr ? "new" : "—"}</td>
                  <td className={cn("px-4 text-right", r.risk && r.risk.score >= i.b.thresholds.renewalRiskScore && "font-medium text-[var(--status-off-ink)]")}>{r.risk ? r.risk.score : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex justify-between border-t px-4 py-2 text-xs">
          {page > 0 ? <Link href={nav(page - 1)} className="text-brand-ink">← Previous</Link> : <span />}
          <span className="text-muted-foreground">{all.length ? `${page * PAGE + 1}–${Math.min((page + 1) * PAGE, all.length)} of ${all.length}` : "No customers"}{end !== i.b.lastMonth ? " · risk scores are shown for the latest month only" : ""}</span>
          {(page + 1) * PAGE < all.length ? <Link href={nav(page + 1)} className="text-brand-ink">Next →</Link> : <span />}
        </div>
      </Card>
    </div>
  );
}
