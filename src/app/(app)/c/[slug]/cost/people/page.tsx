import type { Metadata } from "next";
import { keepParams, loadIntel, viewPeriod, withParams, type SearchParams } from "@/lib/data/intelligence";
import { departmentView, monthLabel, priorMonths, productivitySeries } from "@/lib/metrics/intelligence";
import { PageHeader } from "@/components/os/page";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ExportButton, PeriodControls } from "@/components/intelligence/controls";
import { TimeSeries } from "@/components/intelligence/charts";
import { KpiTile } from "@/components/intelligence/panels";
import { prov } from "@/components/intelligence/definitions";
import { eprov } from "@/components/intelligence/engine-definitions";
import { incomeProductivity, isClaims } from "@/lib/data/revenue-engine";
import { fmt } from "@/components/intelligence/format";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "People and productivity" };

export default async function People({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SearchParams> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const i = await loadIntel(slug);
  const { grain, end, period, ends } = viewPeriod(sp, i.costMonths, "quarter", false);
  const b = i.b, syn = b.synthetic;
  const prior = priorMonths(period, "prior");
  const hasPrior = prior.every((m) => i.costMonths.includes(m));
  const series = productivitySeries(b.headcount, b.arr, b.ledger, i.costMonths.filter((m) => m <= end));
  const now = series[series.length - 1], before = hasPrior ? series.find((x) => x.month === prior[prior.length - 1]) ?? null : null;
  // claims-services companies have no ARR: fee income (finance system) is the productivity base
  const claims = isClaims(b);
  const incBy = new Map((claims ? incomeProductivity(b, series.map((x) => x.month)) : []).map((x) => [x.month, x]));
  const incNow = now ? incBy.get(now.month) ?? null : null, incBefore = before ? incBy.get(before.month) ?? null : null;
  const deps = departmentView(b.headcount, period.months, hasPrior ? prior : []);
  const at = monthLabel(end, true);
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Cost Intelligence" title="People costs and productivity" description="Aggregated departmental headcount and employment cost. No individual pay, performance, psychometric or succession data is held here." />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <PeriodControls grains={["month", "quarter", "year", "ltm"]} grain={grain} end={end} months={ends} />
        <ExportButton href={withParams(`/c/${slug}/cost/export`, keepParams(sp), { dataset: "people" })} label="Export (departmental)" />
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <KpiTile label="Headcount (FTE)" value={now?.hasHeadcount ? now.fte : null} unit="fte" direction="neutral" compare={{ label: "Prior period", value: before?.fte ?? null }} provenance={prov("fte", at, syn, now?.hasHeadcount ? "complete" : "missing")} />
        <KpiTile label="Open roles" value={now?.openRoles ?? null} unit="count" direction="neutral" compare={{ label: "Prior period", value: before?.openRoles ?? null }} provenance={prov("fte", at, syn)} />
        <KpiTile label="Employment cost (month)" value={now?.employment ?? null} unit="pence" direction="neutral" compare={{ label: "Prior period", value: before?.employment ?? null }} provenance={prov("cost_per_fte", at, syn, "complete")} />
        <KpiTile label="Cost per FTE (annualised)" value={now?.costPerFte ?? null} unit="pence" direction="neutral" compare={{ label: "Prior period", value: before?.costPerFte ?? null }} provenance={prov("cost_per_fte", at, syn, "complete")} />
        {claims ? (
          <>
            <KpiTile label="Fee income per FTE" value={incNow?.incomePerFte ?? null} unit="pence" direction="higher" compare={{ label: "Prior period", value: incBefore?.incomePerFte ?? null }} provenance={eprov("income_per_fte", at, syn, incNow?.incomePerFte == null ? "missing" : "complete")} />
            <KpiTile label="Operating cost to fee income" value={incNow?.costToIncomePct ?? null} unit="pct" direction="lower" compare={{ label: "Prior period", value: incBefore?.costToIncomePct ?? null }} provenance={eprov("opex_to_income", at, syn, incNow?.costToIncomePct == null ? "missing" : "complete")} />
          </>
        ) : (
          <>
            <KpiTile label="ARR per FTE" value={now?.arrPerFte ?? null} unit="pence" direction="higher" compare={{ label: "Prior period", value: before?.arrPerFte ?? null }} provenance={prov("arr_per_fte", at, syn, "complete")} />
            <KpiTile label="Operating cost to ARR" value={now?.opexToArrPct ?? null} unit="pct" direction="lower" compare={{ label: "Prior period", value: before?.opexToArrPct ?? null }} provenance={prov("opex_to_arr", at, syn, "complete")} />
          </>
        )}
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Headcount and open roles</CardTitle></CardHeader>
          <CardContent><TimeSeries unit="fte" height={220} data={series.map((x) => ({ label: monthLabel(x.month), fte: x.hasHeadcount ? x.fte : null, open: x.openRoles }))} series={[{ key: "fte", label: "FTE" }, { key: "open", label: "Open roles", type: "bar", color: "var(--chart-muted)" }]} /></CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>{claims ? "Fee income per FTE and cost per FTE" : "ARR per FTE and cost per FTE"}</CardTitle><span className="text-xs text-muted-foreground">{claims ? "Both annualised" : "Cost per FTE annualised"}</span></CardHeader>
          <CardContent><TimeSeries height={220} data={series.map((x) => ({ label: monthLabel(x.month), arr: claims ? incBy.get(x.month)?.incomePerFte ?? null : x.arrPerFte, cost: x.costPerFte }))} series={[{ key: "arr", label: claims ? "Fee income per FTE" : "ARR per FTE" }, { key: "cost", label: "Employment cost per FTE", color: "var(--chart-2)" }]} /></CardContent>
        </Card>
      </div>
      <Card>
        <CardHeader><CardTitle>By department — {period.label}</CardTitle><span className="text-xs text-muted-foreground">Department aggregates only</span></CardHeader>
        <div className="overflow-x-auto">
          <table className="w-full text-[12.5px] whitespace-nowrap tabular">
            <thead className="border-b text-[11px] text-muted-foreground"><tr><th className="px-4 py-1.5 text-left font-medium">Department</th><th className="px-2 text-right font-medium">FTE ({monthLabel(end)})</th><th className="px-2 text-right font-medium">Change vs prior</th><th className="px-2 text-right font-medium">FTE (avg)</th><th className="px-2 text-right font-medium">Employment cost</th><th className="px-2 text-right font-medium">Cost per FTE</th><th className="px-4 text-right font-medium">Open roles</th></tr></thead>
            <tbody className="divide-y">
              {deps.map((d) => (
                <tr key={d.department}>
                  <td className="px-4 py-1.5 font-medium">{d.department}</td>
                  <td className="px-2 text-right">{fmt(d.fteEnd, "fte")}</td>
                  <td className={cn("px-2 text-right", (d.fteChange ?? 0) > 0 && "text-[var(--status-risk-ink)]")}>{fmt(d.fteChange, "fte", { signed: true })}</td>
                  <td className="px-2 text-right">{fmt(d.avgFte, "fte")}</td>
                  <td className="px-2 text-right">{fmt(d.employment, "pence")}</td>
                  <td className="px-2 text-right">{fmt(d.costPerFte, "pence")}</td>
                  <td className="px-4 text-right">{d.openRoles}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
