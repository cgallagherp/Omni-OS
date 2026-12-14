import type { Metadata } from "next";
import { engineMonth, feeIncome, lineLabel, feeIncomeSeries, financeLines, loadEngine, sourceLabel } from "@/lib/data/revenue-engine";
import type { SearchParams } from "@/lib/data/intelligence";
import { addMonthsIso, orderIntake } from "@/lib/metrics/claims";
import { monthLabel } from "@/lib/metrics/intelligence";
import { monthsBetween } from "@/lib/metrics/revenue";
import { PageHeader } from "@/components/os/page";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PeriodControls } from "@/components/intelligence/controls";
import { TimeSeries } from "@/components/intelligence/charts";
import { KpiTile } from "@/components/intelligence/panels";
import { PALETTE, Signed, SourceChip, th, thL, td, tdL } from "@/components/intelligence/engine";
import { eprov } from "@/components/intelligence/engine-definitions";
import { MetricInfo } from "@/components/intelligence/provenance";
import { fmt } from "@/components/intelligence/format";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Fee income" };

export default async function FeeIncome({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SearchParams> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const e = await loadEngine(slug);
  const { m, prior, choices, snap, label, priorLabel } = engineMonth(e, sp);
  const syn = e.synthetic;
  const fin = sourceLabel(e.sources, "finance", "Finance system"), crm = sourceLabel(e.sources, "zoho_crm", "CRM");
  const fy = feeIncome(snap, m, e.fiscalStartMonth);
  const lines = financeLines(snap);
  const months12 = monthsBetween(addMonthsIso(m, -11), m);
  const series = feeIncomeSeries(snap, months12);
  const sold = e.stages.filter((s) => s.sold_at <= snap.today);
  const intake = orderIntake(sold, [...prior, m]);
  const intake12 = orderIntake(sold, months12);
  const cur = intake[3], priorAvg = Math.round(intake.slice(0, 3).reduce((a, r) => a + r.totalPence, 0) / 3);
  const priorIncome = Math.round(feeIncomeSeries(snap, prior).reduce((a, r) => a + (Number(r.total) || 0), 0) / 3) || null;
  const finStatus = fy.total.actual === null ? "missing" : "complete";

  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Revenue Engine" title="Fee income" description="Revenue recognised by the finance system for each fee line, against budget, and the order intake (fees on stages sold) that feeds it. Recognised income is never derived from orders." />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <PeriodControls grains={["month"]} grain="month" end={m} months={choices} />
        <div className="flex flex-wrap gap-1.5"><SourceChip {...fin} /><SourceChip {...crm} /></div>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <KpiTile label={`Fee income · ${monthLabel(m)}`} value={fy.total.actual} unit="pence" direction="higher" compare={{ label: "Prior 3-mo avg", value: priorIncome }} target={{ label: "Budget", value: fy.total.budget }} provenance={eprov("fee_income", label, syn, finStatus)} />
        <KpiTile label={`Fee income · ${fy.ytdLabel}`} value={fy.total.ytdActual} unit="pence" direction="higher" target={{ label: "Budget", value: fy.total.ytdBudget }} provenance={eprov("fee_income", fy.ytdLabel, syn, finStatus)} />
        <KpiTile label={`Order intake · ${monthLabel(m)}`} value={cur.count ? cur.totalPence : null} unit="pence" direction="higher" compare={{ label: "Prior 3-mo avg", value: priorAvg || null }} provenance={eprov("order_intake", label, syn)} />
        <KpiTile label={`Stages sold · ${monthLabel(m)}`} value={cur.count} unit="count" direction="higher" compare={{ label: "Prior 3-mo avg", value: Math.round(intake.slice(0, 3).reduce((a, r) => a + r.count, 0) / 3) }} provenance={eprov("order_intake", label, syn)} />
      </div>

      <Card>
        <CardHeader><CardTitle className="flex items-center gap-1.5">By fee line — actual vs budget <MetricInfo p={eprov("fee_income", `${label}; ${fy.ytdLabel}`, syn, finStatus)} /></CardTitle><SourceChip {...fin} /></CardHeader>
        <div className="overflow-x-auto">
          <table className="w-full text-[12.5px] whitespace-nowrap tabular">
            <thead className="border-b text-[11px] text-muted-foreground">
              <tr><th className={thL}>Line</th><th className={th}>{monthLabel(m)} actual</th><th className={th}>Budget</th><th className={th}>Variance</th><th className={th}>%</th><th className={cn(th, "border-l")}>{fy.ytdLabel} actual</th><th className={th}>Budget</th><th className={th}>Variance</th><th className="px-4 py-1.5 text-right font-medium">%</th></tr>
            </thead>
            <tbody className="divide-y">
              {[...fy.lines, { line: "__total", actual: fy.total.actual, budget: fy.total.budget, variance: fy.total.actual !== null && fy.total.budget !== null ? fy.total.actual - fy.total.budget : null, variancePct: fy.total.actual !== null && fy.total.budget ? Math.round((1000 * (fy.total.actual - fy.total.budget)) / fy.total.budget) / 10 : null, ytdActual: fy.total.ytdActual, ytdBudget: fy.total.ytdBudget, ytdVariance: fy.total.ytdActual !== null && fy.total.ytdBudget !== null ? fy.total.ytdActual - fy.total.ytdBudget : null, ytdVariancePct: fy.total.ytdActual !== null && fy.total.ytdBudget ? Math.round((1000 * (fy.total.ytdActual - fy.total.ytdBudget)) / fy.total.ytdBudget) / 10 : null }].map((l) => (
                <tr key={l.line} className={cn(l.line === "__total" && "border-t-2 bg-muted/40 font-medium")}>
                  <td className={cn(tdL, "font-medium")}>{l.line === "__total" ? "Total" : lineLabel(l.line)}<span className="ml-1 font-mono text-[10.5px] font-normal text-muted-foreground">{l.line === "__total" ? "" : l.line}</span></td>
                  <td className={td}>{l.actual === null ? <span className="text-muted-foreground">not reported</span> : fmt(l.actual, "pence", { precise: true })}</td>
                  <td className={cn(td, "text-muted-foreground")}>{fmt(l.budget, "pence", { precise: true })}</td>
                  <td className={td}><Signed v={l.variance} unit="pence" /></td>
                  <td className={td}><Signed v={l.variancePct} unit="pct" suffix="%" /></td>
                  <td className={cn(td, "border-l")}>{fmt(l.ytdActual, "pence", { precise: true })}</td>
                  <td className={cn(td, "text-muted-foreground")}>{fmt(l.ytdBudget, "pence", { precise: true })}</td>
                  <td className={td}><Signed v={l.ytdVariance} unit="pence" /></td>
                  <td className="px-4 py-1.5 text-right"><Signed v={l.ytdVariancePct} unit="pct" suffix="%" /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="border-t px-4 py-2 text-xs text-muted-foreground">Missing actuals are &ldquo;not reported&rdquo;, never zero. Budgets are the finance system&apos;s plan for each line.</p>
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Fee income by line vs budget</CardTitle><span className="text-xs text-muted-foreground">12 months to {label}</span></CardHeader>
          <CardContent>
            <TimeSeries height={260} data={series.map((r) => ({ ...r, label: monthLabel(String(r.month)) }))} series={[...lines.map((l, ix) => ({ key: l, label: lineLabel(l), type: "bar" as const, stack: "f", color: PALETTE[ix % PALETTE.length] })), { key: "budget", label: "Budget", color: "var(--foreground)", dashed: true }]} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-1.5">Order intake by stage <MetricInfo p={eprov("order_intake", `12 months to ${label}`, syn)} /></CardTitle><span className="text-xs text-muted-foreground">Fees on stages sold</span></CardHeader>
          <CardContent>
            <TimeSeries height={260} data={intake12.map((r) => ({ label: monthLabel(r.month), ...Object.fromEntries(e.stageDefs.map((d) => [d.key, r.byStage[d.key] ?? 0])) }))} series={e.stageDefs.map((d, ix) => ({ key: d.key, label: d.name, type: "bar" as const, stack: "o", color: PALETTE[ix % PALETTE.length] }))} />
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader><CardTitle>Order intake — {label} vs {priorLabel}</CardTitle><SourceChip {...crm} /></CardHeader>
        <div className="overflow-x-auto">
          <table className="w-full text-[12.5px] whitespace-nowrap tabular">
            <thead className="border-b text-[11px] text-muted-foreground"><tr><th className={thL}>Stage</th><th className={th}>List fee</th><th className={th}>Sold</th><th className={th}>Fees</th><th className={th}>Prior 3-mo avg sold</th><th className={th}>Prior 3-mo avg fees</th><th className="px-4 py-1.5 text-right font-medium">Change</th></tr></thead>
            <tbody className="divide-y">
              {e.stageDefs.map((d) => {
                const n = sold.filter((s) => s.stage === d.key && s.sold_at.slice(0, 7) === m.slice(0, 7)).length;
                const fees = cur.byStage[d.key] ?? 0;
                const pn = Math.round(sold.filter((s) => s.stage === d.key && prior.includes(s.sold_at.slice(0, 7) + "-01")).length / 3);
                const pf = Math.round(intake.slice(0, 3).reduce((a, r) => a + (r.byStage[d.key] ?? 0), 0) / 3);
                return (
                  <tr key={d.key}>
                    <td className={cn(tdL, "font-medium")}>{d.name}</td>
                    <td className={cn(td, "text-muted-foreground")}>{fmt(d.feePence, "pence", { precise: true })}</td>
                    <td className={td}>{n}</td>
                    <td className={td}>{fmt(fees, "pence", { precise: true })}</td>
                    <td className={cn(td, "text-muted-foreground")}>{pn}</td>
                    <td className={cn(td, "text-muted-foreground")}>{fmt(pf, "pence", { precise: true })}</td>
                    <td className="px-4 py-1.5 text-right"><Signed v={pf ? Math.round((1000 * (fees - pf)) / pf) / 10 : null} unit="pct" suffix="%" /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
