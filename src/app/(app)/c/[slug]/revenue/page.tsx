import type { Metadata } from "next";
import Link from "next/link";
import { keepParams, loadRevenueIntel, openInvestigations, revenueFilters, viewPeriod, withParams, type SearchParams } from "@/lib/data/intelligence";
import { addMonths, bridge, monthsBetween } from "@/lib/metrics/revenue";
import { arrSeries, bridgeView, monthLabel, movementsByMonth, retentionDetail, retentionSeries } from "@/lib/metrics/intelligence";
import { riskScores } from "@/lib/metrics/kpis";
import { PageHeader } from "@/components/os/page";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FilterBar, PeriodControls } from "@/components/intelligence/controls";
import { TimeSeries } from "@/components/intelligence/charts";
import { InvestigationsPanel, KpiTile } from "@/components/intelligence/panels";
import { prov } from "@/components/intelligence/definitions";
import { fmt } from "@/components/intelligence/format";

export const metadata: Metadata = { title: "Revenue Intelligence" };

export default async function RevenueOverview({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SearchParams> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const i = await loadRevenueIntel(slug);
  const { grain, end, period, ends } = viewPeriod(sp, i.arrMonths, "quarter");
  const f = revenueFilters(i, sp);
  const base = `${i.base}/revenue`;
  const kp = keepParams(sp);
  const syn = i.b.synthetic;

  const cur = bridgeView(bridge(f.rows, period.from, period.to));
  const priorTo = addMonths(period.from, -1), priorFrom = addMonths(priorTo, -(period.months.length - 1));
  const prior = priorFrom > i.firstMonth ? bridgeView(bridge(f.rows, priorFrom, priorTo)) : null;
  const ret = addMonths(end, -12) >= i.firstMonth ? retentionDetail(f.rows, end) : null;
  const retPrev = addMonths(end, -24) >= i.firstMonth ? retentionDetail(f.rows, addMonths(end, -12)) : null;
  const trendMonths = monthsBetween(i.arrMonths[Math.max(0, i.arrMonths.indexOf(end) - 23)], end);
  const series = arrSeries(f.rows, trendMonths);
  const moves = movementsByMonth(f.rows, trendMonths[1] ?? end, end);
  const retTrend = retentionSeries(f.rows, trendMonths, i.firstMonth);
  const risk = riskScores(i.b).filter((r) => r.daysToRenewal !== null && r.daysToRenewal >= 0 && r.daysToRenewal <= i.b.thresholds.renewalWindowDays && r.score >= i.b.thresholds.renewalRiskScore);
  const atRisk = risk.reduce((s, r) => s + r.arrPence, 0);
  const invs = await openInvestigations(["revenue", "retention"]);
  const status = cur.reconciles ? (cur.unclassified ? "incomplete" : "reconciled") : "unreconciled";
  const tiles = [
    { label: "Closing ARR", value: cur.closing, unit: "pence" as const, compare: { label: "Opening", value: cur.opening }, direction: "higher" as const, p: prov("arr", monthLabel(end, true), syn, status, withParams(`${base}/bridge`, kp)), href: withParams(`${base}/bridge`, kp) },
    { label: "Organic growth", value: cur.organicGrowthPct, unit: "pct" as const, compare: { label: "Prior period", value: prior?.organicGrowthPct ?? null }, direction: "higher" as const, p: prov("organic_growth", period.label, syn, status), href: withParams(`${base}/bridge`, kp) },
    { label: "New ARR", value: cur.byType.new, unit: "pence" as const, compare: { label: "Prior period", value: prior?.byType.new ?? null }, direction: "higher" as const, p: prov("new", period.label, syn, status), href: withParams(`${base}/bridge`, kp, { drill: "new" }) },
    { label: "Churned ARR", value: cur.byType.churn, unit: "pence" as const, compare: { label: "Prior period", value: prior?.byType.churn ?? null }, direction: "higher" as const, p: prov("churn", period.label, syn, status), href: withParams(`${base}/bridge`, kp, { drill: "churn" }) },
    { label: "NRR (12 months)", value: ret?.nrr ?? null, unit: "pct" as const, compare: { label: "A year earlier", value: retPrev?.nrr ?? null }, direction: "higher" as const, p: prov("nrr", ret ? `12 months to ${monthLabel(end, true)}` : "not enough history", syn, ret ? "reconciled" : "missing"), href: withParams(`${base}/retention`, kp) },
    { label: "GRR (12 months)", value: ret?.grr ?? null, unit: "pct" as const, compare: { label: "A year earlier", value: retPrev?.grr ?? null }, direction: "higher" as const, p: prov("grr", ret ? `12 months to ${monthLabel(end, true)}` : "not enough history", syn, ret ? "reconciled" : "missing"), href: withParams(`${base}/retention`, kp) },
  ];
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Intelligence" title="Revenue Intelligence" description="Where recurring revenue comes from, how it behaves and why customers expand, contract or leave — calculated from the governed ARR, customer, usage and support data." />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <PeriodControls grains={["month", "quarter", "year", "ltm"]} grain={grain} end={end} months={ends} />
        <FilterBar dims={f.dims} active={f.chips} />
      </div>
      <p className="-mt-2 text-xs text-muted-foreground">{period.label} · movements for the period; retention over the 12 months to {monthLabel(end, true)}</p>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {tiles.map((k) => <KpiTile key={k.label} label={k.label} value={k.value} unit={k.unit} compare={k.compare} direction={k.direction} provenance={k.p} href={k.href} />)}
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>ARR — organic and acquired</CardTitle><span className="text-xs text-muted-foreground">Month end, {trendMonths.length} months</span></CardHeader>
          <CardContent>
            <TimeSeries data={series.map((t) => ({ label: monthLabel(t.month), organic: t.organic, acquired: t.acquired }))} series={[{ key: "organic", label: "Organic ARR", type: "area", stack: "a" }, { key: "acquired", label: "Acquired ARR", type: "area", stack: "a", color: "var(--chart-2)" }]} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Monthly ARR movements</CardTitle><Link href={withParams(`${base}/bridge`, kp, { g: "month" })} className="text-xs text-brand-ink hover:underline">ARR bridge →</Link></CardHeader>
          <CardContent>
            <TimeSeries
              data={moves.map((t) => ({ label: monthLabel(t.month), new: t.new, expansion: t.expansion, reactivation: t.reactivation, acquired: t.acquired + t.disposed, contraction: t.contraction, churn: t.churn, unclassified: t.unclassified }))}
              hrefs={Object.fromEntries(moves.map((t) => [monthLabel(t.month), withParams(`${base}/bridge`, kp, { g: "month", end: t.month.slice(0, 7) })]))}
              series={[
                { key: "new", label: "New", type: "bar", stack: "m", color: "var(--chart-1)" },
                { key: "expansion", label: "Expansion", type: "bar", stack: "m", color: "var(--status-on)" },
                { key: "reactivation", label: "Reactivation", type: "bar", stack: "m", color: "var(--chart-3)" },
                { key: "acquired", label: "Acquired / disposed", type: "bar", stack: "m", color: "var(--chart-2)" },
                { key: "contraction", label: "Contraction", type: "bar", stack: "m", color: "var(--status-risk)" },
                { key: "churn", label: "Churn", type: "bar", stack: "m", color: "var(--status-off)" },
                ...(moves.some((m) => m.unclassified) ? [{ key: "unclassified", label: "Unclassified", type: "bar" as const, stack: "m", color: "var(--chart-muted)" }] : []),
              ]}
            />
          </CardContent>
        </Card>
        <Card className="xl:col-span-2">
          <CardHeader><CardTitle>Retention — trailing 12 months</CardTitle><Link href={withParams(`${base}/retention`, kp)} className="text-xs text-brand-ink hover:underline">Retention analysis →</Link></CardHeader>
          <CardContent>
            {retTrend.length ? (
              <TimeSeries unit="pct" height={220} reference={{ value: 100, label: "100%" }} data={retTrend.map((r) => ({ label: monthLabel(r.month), nrr: r.nrr, grr: r.grr, logo: r.logo }))} series={[{ key: "nrr", label: "NRR" }, { key: "grr", label: "GRR", color: "var(--chart-2)" }, { key: "logo", label: "Logo retention", color: "var(--chart-muted)", dashed: true }]} />
            ) : <p className="text-sm text-muted-foreground">Not reported: retention needs 12 months of history before the period end.</p>}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-[1fr_1fr]">
        <Card>
          <CardHeader><CardTitle>Renewals at risk</CardTitle><span className="text-xs text-muted-foreground">Score ≥ {i.b.thresholds.renewalRiskScore}, renewing within {i.b.thresholds.renewalWindowDays} days · {fmt(atRisk, "pence")} ARR</span></CardHeader>
          {risk.length === 0 ? <CardContent className="text-[13px] text-muted-foreground">No renewals meet the risk threshold.</CardContent> : (
            <table className="w-full text-[13px] tabular">
              <thead className="border-b text-[11px] text-muted-foreground"><tr><th className="px-4 py-1.5 text-left font-medium">Customer</th><th className="px-2 text-right font-medium">ARR</th><th className="px-2 text-right font-medium">Renews in</th><th className="px-4 text-right font-medium">Risk score</th></tr></thead>
              <tbody className="divide-y">
                {risk.sort((a, b) => b.score - a.score).slice(0, 8).map((r) => (
                  <tr key={r.customerId} className="hover:bg-accent/40">
                    <td className="px-4 py-1.5"><Link href={withParams(`${base}/customers/${r.customerId}`, kp)} className="font-medium hover:underline">{i.customerName(r.customerId)}</Link></td>
                    <td className="px-2 text-right">{fmt(r.arrPence, "pence")}</td>
                    <td className="px-2 text-right">{r.daysToRenewal} days</td>
                    <td className="px-4 text-right font-medium text-[var(--status-off-ink)]">{r.score}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
        <InvestigationsPanel slug={slug} items={invs} agents="Revenue Intelligence · Retention agents" />
      </div>
    </div>
  );
}
