import type { Metadata } from "next";
import Link from "next/link";
import { keepParams, loadRevenueIntel, revenueFilters, revenueGroup, str, viewPeriod, withParams, type SearchParams } from "@/lib/data/intelligence";
import { addMonths, monthsBetween } from "@/lib/metrics/revenue";
import { arrCrossTab, arrMix, bridgeByGroup, customersWithArr, monthLabel, retentionDetail } from "@/lib/metrics/intelligence";
import { PageHeader } from "@/components/os/page";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ExportButton, FilterBar, ParamSelect, PeriodControls } from "@/components/intelligence/controls";
import { TimeSeries } from "@/components/intelligence/charts";
import { fmt } from "@/components/intelligence/format";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Segments" };

const GROUPS = [{ value: "segment", label: "Segment" }, { value: "product", label: "Product" }, { value: "region", label: "Region" }];

export default async function SegmentsPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SearchParams> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const i = await loadRevenueIntel(slug);
  const { grain, end, period, ends } = viewPeriod(sp, i.arrMonths, "ltm");
  const f = revenueFilters(i, sp);
  const base = `${i.base}/revenue`;
  const kp = keepParams(sp);
  const group = GROUPS.some((g) => g.value === str(sp.group)) ? str(sp.group)! : "segment";
  const g = revenueGroup(i, group);
  const segs = bridgeByGroup(f.rows, period.from, period.to, g.key).filter((s) => s.bridge.closing || s.bridge.opening);
  const total = segs.reduce((s, x) => s + x.bridge.closing, 0);
  const ms = monthsBetween(i.arrMonths[Math.max(0, i.arrMonths.indexOf(end) - 23)], end);
  const mix = arrMix(f.rows, ms, g.key).sort((a, b) => b.values[b.values.length - 1] - a.values[a.values.length - 1]).slice(0, 8);
  const mixData = ms.map((m, idx) => Object.fromEntries([["label", monthLabel(m)], ...mix.map((x) => [x.key, x.values[idx]])]));
  const retOk = addMonths(end, -12) >= i.firstMonth;
  const fkey = `f_${group}`;
  const seg = revenueGroup(i, "segment"), prod = revenueGroup(i, "product");
  const xt = arrCrossTab(f.rows, end, seg.key, prod.key);
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Revenue Intelligence" title="Revenue segmentation" description="Compare segments, products and regions to see where growth comes from and where it leaks. Select a row to filter every analysis to it." />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <PeriodControls grains={["month", "quarter", "year", "ltm"]} grain={grain} end={end} months={ends} />
          <ParamSelect name="group" label="Segment by" value={group} options={GROUPS} />
        </div>
        <FilterBar dims={f.dims} active={f.chips} />
      </div>
      <Card>
        <CardHeader><CardTitle>ARR by {group} — {ms.length} months</CardTitle></CardHeader>
        <CardContent><TimeSeries data={mixData} series={mix.map((x) => ({ key: x.key, label: g.label(x.key), type: "area" as const, stack: "s" }))} /></CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>{period.label}</CardTitle><ExportButton href={withParams(`${base}/export`, kp, { dataset: "segments", group })} /></CardHeader>
        <div className="overflow-x-auto">
          <table className="w-full text-[12.5px] whitespace-nowrap tabular">
            <thead className="border-b text-[11px] text-muted-foreground">
              <tr><th className="px-4 py-2 text-left font-medium" /><th className="px-2 text-right font-medium">Closing ARR</th><th className="px-2 text-right font-medium">Share</th><th className="px-2 text-right font-medium">Net change</th><th className="px-2 text-right font-medium">Organic growth</th><th className="px-2 text-right font-medium">New</th><th className="px-2 text-right font-medium">Expansion</th><th className="px-2 text-right font-medium">Contraction</th><th className="px-2 text-right font-medium">Churn</th><th className="px-2 text-right font-medium">Acquired</th><th className="px-2 text-right font-medium">GRR (12m)</th><th className="px-2 text-right font-medium">NRR (12m)</th><th className="px-4 text-right font-medium">Customers</th></tr>
            </thead>
            <tbody className="divide-y">
              {segs.map((s) => {
                const filt = (r: { customer_id: string; product_key: string; month: string; arr_pence: number }) => g.key(r) === s.key;
                const r = retOk ? retentionDetail(f.rows, end, filt) : null;
                const filterHref = (path: string, extra: Record<string, string> = {}) => withParams(`${base}${path}`, kp, { [fkey]: s.key, ...extra });
                return (
                  <tr key={s.key} className="hover:bg-accent/40">
                    <td className="px-4 py-1.5 font-medium"><Link href={filterHref("")} className="hover:underline">{g.label(s.key)}</Link></td>
                    <td className="px-2 text-right">{fmt(s.bridge.closing, "pence")}</td>
                    <td className="px-2 text-right text-muted-foreground">{fmt(total ? (s.bridge.closing / total) * 100 : null, "pct", { decimals: 0 })}</td>
                    <td className={cn("px-2 text-right", s.bridge.closing < s.bridge.opening && "text-[var(--status-off-ink)]")}>{fmt(s.bridge.closing - s.bridge.opening, "pence", { signed: true })}</td>
                    <td className="px-2 text-right">{fmt(s.bridge.organicGrowthPct, "pct", { signed: true })}</td>
                    <td className="px-2 text-right">{fmt(s.bridge.byType.new, "pence")}</td>
                    <td className="px-2 text-right">{fmt(s.bridge.byType.expansion, "pence")}</td>
                    <td className="px-2 text-right"><Link className="hover:underline" href={`${filterHref("/bridge", { drill: "contraction" })}#drill`}>{fmt(s.bridge.byType.contraction, "pence")}</Link></td>
                    <td className="px-2 text-right"><Link className="hover:underline" href={`${filterHref("/bridge", { drill: "churn" })}#drill`}>{fmt(s.bridge.byType.churn, "pence")}</Link></td>
                    <td className="px-2 text-right text-muted-foreground">{s.bridge.inorganic ? fmt(s.bridge.inorganic, "pence", { signed: true }) : "—"}</td>
                    <td className="px-2 text-right">{fmt(r?.grr ?? null, "pct")}</td>
                    <td className="px-2 text-right font-medium">{fmt(r?.nrr ?? null, "pct")}</td>
                    <td className="px-4 text-right"><Link className="hover:underline" href={filterHref("/customers")}>{customersWithArr(f.rows, end, filt).size}</Link></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
      <Card>
        <CardHeader><CardTitle>ARR by segment and product — {monthLabel(end, true)}</CardTitle><span className="text-xs text-muted-foreground">Share of each segment&apos;s ARR</span></CardHeader>
        <div className="overflow-x-auto">
          <table className="w-full text-[12.5px] whitespace-nowrap tabular">
            <thead className="border-b text-[11px] text-muted-foreground"><tr><th className="px-4 py-2 text-left font-medium" />{xt.cols.map((c) => <th key={c} className="px-2 text-right font-medium">{prod.label(c)}</th>)}<th className="px-4 text-right font-medium">Total</th></tr></thead>
            <tbody className="divide-y">
              {xt.rows.map((r) => (
                <tr key={r}>
                  <td className="px-4 py-1.5 font-medium">{seg.label(r)}</td>
                  {xt.cols.map((c) => { const v = xt.at(r, c); const share = xt.rowTotal(r) ? (v / xt.rowTotal(r)) * 100 : 0; return <td key={c} className="px-2 text-right" style={v ? { backgroundColor: `color-mix(in oklab, var(--brand) ${Math.round(share * 0.5)}%, transparent)` } : undefined}>{v ? fmt(v, "pence") : "—"}</td>; })}
                  <td className="px-4 text-right font-medium">{fmt(xt.rowTotal(r), "pence")}</td>
                </tr>
              ))}
              <tr className="font-semibold"><td className="px-4 py-1.5">Total</td>{xt.cols.map((c) => <td key={c} className="px-2 text-right">{fmt(xt.colTotal(c), "pence")}</td>)}<td className="px-4 text-right">{fmt(xt.total, "pence")}</td></tr>
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
