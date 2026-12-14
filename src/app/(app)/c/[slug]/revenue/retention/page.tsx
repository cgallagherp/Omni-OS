import type { Metadata } from "next";
import Link from "next/link";
import { keepParams, loadRevenueIntel, revenueFilters, revenueGroup, str, viewPeriod, withParams, type SearchParams } from "@/lib/data/intelligence";
import { addMonths } from "@/lib/metrics/revenue";
import { monthLabel, retentionDetail, retentionSeries } from "@/lib/metrics/intelligence";
import { PageHeader, EmptyState } from "@/components/os/page";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ChartOrTable, ExportButton, FilterBar, ParamSelect, PeriodControls } from "@/components/intelligence/controls";
import { CompareBars, TimeSeries } from "@/components/intelligence/charts";
import { KpiTile } from "@/components/intelligence/panels";
import { prov } from "@/components/intelligence/definitions";
import { fmt } from "@/components/intelligence/format";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Retention" };

const GROUPS = [{ value: "segment", label: "Segment" }, { value: "product", label: "Product" }, { value: "region", label: "Region" }];

export default async function RetentionPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SearchParams> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const i = await loadRevenueIntel(slug);
  const eligible = i.arrMonths.filter((m) => addMonths(m, -12) >= i.firstMonth);
  const base = `${i.base}/revenue`;
  if (!eligible.length) return <EmptyState title="Not reported" description="Retention needs 12 months of ARR history; the governed data does not cover that yet." />;
  const { end } = viewPeriod(sp, eligible, "month", false);
  const f = revenueFilters(i, sp);
  const kp = keepParams(sp);
  const group = GROUPS.some((g) => g.value === str(sp.group)) ? str(sp.group)! : "segment";
  const g = revenueGroup(i, group);
  const r = retentionDetail(f.rows, end);
  const ry = addMonths(end, -24) >= i.firstMonth ? retentionDetail(f.rows, addMonths(end, -12)) : null;
  const trend = retentionSeries(f.rows, eligible.filter((m) => m <= end), i.firstMonth);
  const keys = [...new Set(f.rows.filter((x) => x.month === r.start && x.arr_pence > 0).map(g.key))];
  const rows = keys.map((k) => ({ key: k, r: retentionDetail(f.rows, end, (x) => g.key(x) === k) })).filter((x) => x.r.basePence > 0).sort((a, b) => b.r.basePence - a.r.basePence);
  const total = rows.reduce((s, x) => s + x.r.basePence, 0);
  const win = `12 months to ${monthLabel(end, true)}`;
  const syn = i.b.synthetic;
  const weak = (v: number | null) => v !== null && r.nrr !== null && v < r.nrr - 3;
  const fkey = `f_${group}`;
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Revenue Intelligence" title="Gross and net revenue retention" description="Retention of the opening cohort's ARR over 12 months. New customers in the window are excluded so they cannot inflate NRR; acquired ARR is excluded from both measures." />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <PeriodControls grains={["month"]} grain="month" end={end} months={[...eligible].reverse()} />
          <ParamSelect name="group" label="Compare by" value={group} options={GROUPS} />
        </div>
        <FilterBar dims={f.dims} active={f.chips} />
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <KpiTile label="Net revenue retention" value={r.nrr} unit="pct" direction="higher" compare={{ label: "A year earlier", value: ry?.nrr ?? null }} provenance={prov("nrr", win, syn)} />
        <KpiTile label="Gross revenue retention" value={r.grr} unit="pct" direction="higher" compare={{ label: "A year earlier", value: ry?.grr ?? null }} provenance={prov("grr", win, syn)} />
        <KpiTile label="Logo retention" value={r.logo} unit="pct" direction="higher" compare={{ label: "A year earlier", value: ry?.logo ?? null }} provenance={prov("logo_retention", win, syn)} />
        <KpiTile label="Opening cohort ARR" value={r.basePence} unit="pence" direction="neutral" provenance={prov("arr", monthLabel(r.start, true), syn)} />
      </div>

      <Card>
        <CardHeader><CardTitle>Rolling 12-month retention trend</CardTitle><ExportButton href={withParams(`${base}/export`, kp, { dataset: "retention" })} /></CardHeader>
        <CardContent>
          <ChartOrTable
            chart={<TimeSeries unit="pct" data={trend.map((t) => ({ label: monthLabel(t.month), nrr: t.nrr, grr: t.grr, logo: t.logo }))} series={[{ key: "nrr", label: "NRR" }, { key: "grr", label: "GRR", color: "var(--chart-2)" }, { key: "logo", label: "Logo retention", color: "var(--chart-muted)", dashed: true }]} reference={{ value: 100, label: "100%" }} />}
            table={
              <table className="w-full text-[13px] tabular">
                <thead className="border-b text-xs text-muted-foreground"><tr><th className="py-1.5 text-left font-medium">Window ending</th><th className="text-right font-medium">Opening ARR</th><th className="text-right font-medium">Customers</th><th className="text-right font-medium">GRR</th><th className="text-right font-medium">NRR</th><th className="text-right font-medium">Logo</th></tr></thead>
                <tbody className="divide-y">{trend.map((t) => <tr key={t.month}><td className="py-1">{monthLabel(t.month, true)}</td><td className="text-right">{fmt(t.basePence, "pence")}</td><td className="text-right">{t.customers}</td><td className="text-right">{fmt(t.grr, "pct")}</td><td className="text-right">{fmt(t.nrr, "pct")}</td><td className="text-right">{fmt(t.logo, "pct")}</td></tr>)}</tbody>
              </table>
            }
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>By {GROUPS.find((x) => x.value === group)!.label.toLowerCase()} — {win}</CardTitle><span className="text-xs text-muted-foreground">Red: NRR more than 3 points below the company</span></CardHeader>
        <div className="grid gap-4 p-4 2xl:grid-cols-[1fr_1.8fr]">
          <CompareBars unit="pct" reference={r.nrr !== null ? { value: r.nrr, label: "Company NRR" } : undefined} rows={rows.map((s) => ({ key: s.key, label: g.label(s.key), value: s.r.nrr, tone: weak(s.r.nrr) ? "down" : "neutral", href: withParams(`${base}/retention`, kp, { [fkey]: s.key, group: group === "product" ? "segment" : "product" }) }))} />
          <div className="overflow-x-auto">
            <table className="w-full text-[12.5px] whitespace-nowrap tabular">
              <thead className="border-b text-[11px] text-muted-foreground">
                <tr><th className="py-1.5 text-left font-medium" /><th className="px-2 text-right font-medium">Opening ARR</th><th className="px-2 text-right font-medium">Share</th><th className="px-2 text-right font-medium">Customers</th><th className="px-2 text-right font-medium">GRR</th><th className="px-2 text-right font-medium">NRR</th><th className="px-2 text-right font-medium">Logo</th><th className="px-2 text-right font-medium">Expansion</th><th className="px-2 text-right font-medium">Contraction</th><th className="px-2 text-right font-medium">Churn</th></tr>
              </thead>
              <tbody className="divide-y">
                {rows.map((s) => {
                  const drill = (t: string) => `${withParams(`${base}/bridge`, kp, { g: "ltm", end: end.slice(0, 7), [fkey]: s.key, drill: t })}#drill`;
                  return (
                    <tr key={s.key} className="hover:bg-accent/40">
                      <td className="py-1.5 pr-2 font-medium">{g.label(s.key)}</td>
                      <td className="px-2 text-right">{fmt(s.r.basePence, "pence")}</td>
                      <td className="px-2 text-right text-muted-foreground">{fmt(total ? (s.r.basePence / total) * 100 : null, "pct", { decimals: 0 })}</td>
                      <td className="px-2 text-right">{s.r.customers}</td>
                      <td className="px-2 text-right">{fmt(s.r.grr, "pct")}</td>
                      <td className={cn("px-2 text-right font-medium", weak(s.r.nrr) && "text-[var(--status-off-ink)]")}>{fmt(s.r.nrr, "pct")}</td>
                      <td className="px-2 text-right">{fmt(s.r.logo, "pct")}</td>
                      <td className="px-2 text-right"><Link className="hover:underline" href={drill("expansion")}>{fmt(s.r.expansion, "pence")}</Link></td>
                      <td className="px-2 text-right"><Link className="hover:underline" href={drill("contraction")}>{fmt(-s.r.contraction, "pence")}</Link></td>
                      <td className="px-2 text-right"><Link className="hover:underline" href={drill("churn")}>{fmt(-s.r.churn, "pence")}</Link></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="mt-2 text-xs text-muted-foreground">Expansion, contraction and churn are the cohort&apos;s components (base + expansion − contraction − churn = cohort ARR at the end); links open the period&apos;s movements in the ARR bridge. Segment rows use customers&apos; current attributes.</p>
          </div>
        </div>
      </Card>

      <Card>
        <CardHeader><CardTitle>How retention is measured here</CardTitle><Link href={withParams(`${base}/definitions`, kp)} className="text-xs text-brand-ink hover:underline">Definitions →</Link></CardHeader>
        <CardContent className="grid gap-x-8 gap-y-1 text-[13px] md:grid-cols-2">
          <p><span className="text-muted-foreground">Cohort:</span> customers holding ARR at the start of the window ({monthLabel(r.start, true)})</p>
          <p><span className="text-muted-foreground">New customers in the window:</span> excluded</p>
          <p><span className="text-muted-foreground">Acquired ARR:</span> excluded from the end value (reason code)</p>
          <p><span className="text-muted-foreground">Grain:</span> customer; GRR caps each customer at its starting ARR</p>
          <p className="md:col-span-2"><span className="text-muted-foreground">Reconciliation:</span> {fmt(r.basePence, "pence", { precise: true })} + {fmt(r.expansion, "pence", { precise: true })} − {fmt(r.contraction, "pence", { precise: true })} − {fmt(r.churn, "pence", { precise: true })} = {fmt(r.basePence + r.expansion - r.contraction - r.churn, "pence", { precise: true })} cohort ARR at {monthLabel(end, true)} (NRR {fmt(r.nrr, "pct")}).</p>
        </CardContent>
      </Card>
    </div>
  );
}
