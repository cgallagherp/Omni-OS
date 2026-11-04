import type { Metadata } from "next";
import { keepParams, loadIntel, str, viewPeriod, type SearchParams } from "@/lib/data/intelligence";
import { costByMonth, monthLabel, runRate } from "@/lib/metrics/intelligence";
import { PageHeader } from "@/components/os/page";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ChartOrTable, ExportButton, ParamSelect, PeriodControls } from "@/components/intelligence/controls";
import { TimeSeries } from "@/components/intelligence/charts";
import { cap, fmt } from "@/components/intelligence/format";
import { withParams } from "@/lib/data/intelligence";

export const metadata: Metadata = { title: "Cost trends" };

export default async function CostTrends({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SearchParams> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const i = await loadIntel(slug);
  const { end, ends } = viewPeriod(sp, i.costMonths, "month", false);
  const b = i.b;
  const months = i.costMonths.filter((m) => m <= end);
  const all = costByMonth(b.ledger, b.budgets, months, "category");
  const cat = str(sp.category) && all.keys.includes(str(sp.category)!) ? str(sp.category)! : null;
  const series = cat ? costByMonth(b.ledger, b.budgets, months, "category", (r) => r.category === cat) : all;
  const rows = all.keys.map((k) => {
    const vals = all.rows.map((r) => (r[k] as number | undefined) ?? 0);
    const tot = vals.reduce((s, v) => s + v, 0);
    return { k, tot, avg: Math.round(tot / Math.max(1, vals.length)), last: vals[vals.length - 1], rr: runRate(vals) };
  }).sort((a, c) => c.tot - a.tot);
  const grand = rows.reduce((s, r) => s + r.tot, 0);
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Cost Intelligence" title="Monthly cost trends" description="Actual against budget by month, and run-rates by category." />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <PeriodControls grains={["month"]} grain="month" end={end} months={ends} />
          <ParamSelect name="category" label="Category" value={cat ?? ""} options={[{ value: "", label: "All operating cost" }, ...all.keys.map((k) => ({ value: k, label: cap(k) }))]} />
        </div>
        <ExportButton href={withParams(`/c/${slug}/cost/export`, keepParams(sp), { dataset: "monthly" })} />
      </div>
      <Card>
        <CardHeader><CardTitle>{cat ? cap(cat) : "Total operating cost"}: actual and budget</CardTitle></CardHeader>
        <CardContent>
          <ChartOrTable
            chart={<TimeSeries data={series.rows.map((r) => ({ label: monthLabel(r.month), actual: r.actual, budget: r.budget }))} series={[{ key: "actual", label: "Actual", type: "bar" }, { key: "budget", label: "Budget", dashed: true, color: "var(--chart-muted)" }]} />}
            table={
              <table className="w-full text-[13px] tabular">
                <thead className="border-b text-xs text-muted-foreground"><tr><th className="py-1.5 text-left font-medium">Month</th><th className="text-right font-medium">Actual</th><th className="text-right font-medium">Budget</th><th className="text-right font-medium">Variance</th></tr></thead>
                <tbody className="divide-y">{series.rows.map((r) => <tr key={r.month}><td className="py-1">{monthLabel(r.month, true)}</td><td className="text-right">{fmt(r.actual, "pence", { precise: true })}</td><td className="text-right">{fmt(r.budget, "pence", { precise: true })}</td><td className="text-right">{r.budget ? fmt(r.actual - r.budget, "pence", { signed: true, precise: true }) : "—"}</td></tr>)}</tbody>
              </table>
            }
          />
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>By category — {monthLabel(months[0], true)} to {monthLabel(end, true)}</CardTitle></CardHeader>
        <div className="overflow-x-auto">
          <table className="w-full text-[13px] whitespace-nowrap tabular">
            <thead className="border-b text-[11px] text-muted-foreground"><tr><th className="px-4 py-1.5 text-left font-medium" /><th className="px-2 text-right font-medium">Total</th><th className="px-2 text-right font-medium">Monthly average</th><th className="px-2 text-right font-medium">{monthLabel(end)}</th><th className="px-2 text-right font-medium">Run-rate (3-month, annualised)</th><th className="px-4 text-right font-medium">Share</th></tr></thead>
            <tbody className="divide-y">
              {rows.map((r) => <tr key={r.k}><td className="px-4 py-1.5 font-medium">{cap(r.k)}</td><td className="px-2 text-right">{fmt(r.tot, "pence")}</td><td className="px-2 text-right">{fmt(r.avg, "pence")}</td><td className="px-2 text-right">{fmt(r.last, "pence")}</td><td className="px-2 text-right">{fmt(r.rr, "pence")}</td><td className="px-4 text-right text-muted-foreground">{fmt(grand ? (r.tot / grand) * 100 : null, "pct")}</td></tr>)}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
