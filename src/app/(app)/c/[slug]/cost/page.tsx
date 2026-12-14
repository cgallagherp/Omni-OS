import type { Metadata } from "next";
import Link from "next/link";
import { keepParams, loadIntel, openInvestigations, viewPeriod, withParams, type SearchParams } from "@/lib/data/intelligence";
import { budgetBridge, costByMonth, monthLabel, priorMonths, productivitySeries, varianceLines } from "@/lib/metrics/intelligence";
import { PageHeader } from "@/components/os/page";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PeriodControls } from "@/components/intelligence/controls";
import { TimeSeries, Waterfall, type WaterfallStep } from "@/components/intelligence/charts";
import { InvestigationsPanel, KpiTile } from "@/components/intelligence/panels";
import { prov } from "@/components/intelligence/definitions";
import { eprov } from "@/components/intelligence/engine-definitions";
import { incomeProductivity, isClaims } from "@/lib/data/revenue-engine";
import { cap, fmt } from "@/components/intelligence/format";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Cost Intelligence" };

export default async function CostOverview({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SearchParams> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const i = await loadIntel(slug);
  const { grain, end, period, ends } = viewPeriod(sp, i.costMonths, "quarter", false);
  const base = `${i.base}/cost`;
  const kp = keepParams(sp);
  const b = i.b, syn = b.synthetic;
  const prior = priorMonths(period, "prior");
  const hasPrior = prior.every((m) => i.costMonths.includes(m));
  const lines = varianceLines(b.ledger, b.budgets, period.months, hasPrior ? prior : [], "category");
  const actual = lines.reduce((s, l) => s + l.actual, 0), budget = lines.reduce((s, l) => s + l.budget, 0), priorTotal = hasPrior ? lines.reduce((s, l) => s + l.prior, 0) : null;
  const trend = costByMonth(b.ledger, b.budgets, i.costMonths, "category");
  const prod = productivitySeries(b.headcount, b.arr, b.ledger, [end, ...(hasPrior ? [prior[prior.length - 1]] : [])]);
  const now = prod[0], before = prod[1] ?? null;
  // claims-services companies have no ARR: fee income (finance system) is the productivity base
  const claims = isClaims(b);
  const inc = claims ? incomeProductivity(b, [end, ...(hasPrior ? [prior[prior.length - 1]] : [])]) : [];
  const bb = budgetBridge(b.ledger, b.budgets, period.months, "category");
  const steps: WaterfallStep[] = [
    { key: "budget", label: "Budget", amount: bb.from, kind: "total" },
    ...bb.steps.map((s) => ({ key: s.key, label: cap(s.key), amount: s.amount, kind: (s.amount >= 0 ? "up" : "down") as WaterfallStep["kind"], href: withParams(`${base}/analysis`, kp, { group: "category", key: s.key }) })),
    { key: "actual", label: "Actual", amount: bb.to, kind: "total" },
  ];
  const invs = await openInvestigations(["cost"]);
  const varPct = budget ? Math.round(((actual - budget) / budget) * 1000) / 10 : null;
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Intelligence" title="Cost Intelligence" description="Where money is spent, how it compares with budget and what is changing — from the governed cost ledger, budgets and departmental headcount. Accounting stays in the finance system." />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <PeriodControls grains={["month", "quarter", "year", "ltm"]} grain={grain} end={end} months={ends} />
      </div>
      <p className="-mt-2 text-xs text-muted-foreground">{period.label}{hasPrior ? "" : " · no prior period in the governed data"}</p>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <KpiTile label="Operating cost" value={actual} unit="pence" direction="lower" compare={{ label: "Prior period", value: priorTotal }} target={{ label: "Budget", value: budget || null }} provenance={prov("opex", period.label, syn, "complete")} href={withParams(`${base}/analysis`, kp)} />
        <KpiTile label="Variance to budget" value={varPct} unit="pct" direction="lower" provenance={prov("variance", period.label, syn, budget ? "complete" : "missing")} href={withParams(`${base}/analysis`, kp)} />
        <KpiTile label="Employment cost" value={lines.find((l) => l.key === "people")?.actual ?? null} unit="pence" direction="neutral" compare={{ label: "Prior period", value: hasPrior ? lines.find((l) => l.key === "people")?.prior ?? null : null }} provenance={prov("opex", period.label, syn, "complete")} href={withParams(`${base}/people`, kp)} />
        <KpiTile label="Headcount (FTE)" value={now?.hasHeadcount ? now.fte : null} unit="fte" direction="neutral" compare={{ label: "Prior period", value: before?.hasHeadcount ? before.fte : null }} provenance={prov("fte", monthLabel(end, true), syn, now?.hasHeadcount ? "complete" : "missing")} href={withParams(`${base}/people`, kp)} />
        {claims ? (
          <>
            <KpiTile label="Fee income per FTE" value={inc[0]?.incomePerFte ?? null} unit="pence" direction="higher" compare={{ label: "Prior period", value: inc[1]?.incomePerFte ?? null }} provenance={eprov("income_per_fte", monthLabel(end, true), syn, inc[0]?.incomePerFte == null ? "missing" : "complete")} href={withParams(`${base}/people`, kp)} />
            <KpiTile label="Operating cost to fee income" value={inc[0]?.costToIncomePct ?? null} unit="pct" direction="lower" compare={{ label: "Prior period", value: inc[1]?.costToIncomePct ?? null }} provenance={eprov("opex_to_income", monthLabel(end, true), syn, inc[0]?.costToIncomePct == null ? "missing" : "complete")} href={withParams(`${base}/people`, kp)} />
          </>
        ) : (
          <>
            <KpiTile label="ARR per FTE" value={now?.arrPerFte ?? null} unit="pence" direction="higher" compare={{ label: "Prior period", value: before?.arrPerFte ?? null }} provenance={prov("arr_per_fte", monthLabel(end, true), syn, "complete")} href={withParams(`${base}/people`, kp)} />
            <KpiTile label="Operating cost to ARR" value={now?.opexToArrPct ?? null} unit="pct" direction="lower" compare={{ label: "Prior period", value: before?.opexToArrPct ?? null }} provenance={prov("opex_to_arr", monthLabel(end, true), syn, "complete")} href={withParams(`${base}/people`, kp)} />
          </>
        )}
      </div>

      <div className="grid gap-4 xl:grid-cols-[1.4fr_1fr]">
        <Card>
          <CardHeader><CardTitle>Budget to actual — {period.short}</CardTitle><span className="text-xs text-muted-foreground">Over budget red · {bb.reconciles ? "reconciles" : "does not reconcile"}</span></CardHeader>
          <CardContent><Waterfall steps={steps} height={280} invert /></CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>By category — {period.short}</CardTitle><Link href={withParams(`${base}/analysis`, kp)} className="text-xs text-brand-ink hover:underline">Variance analysis →</Link></CardHeader>
          <div className="overflow-x-auto">
            <table className="w-full text-[12.5px] whitespace-nowrap tabular">
              <thead className="border-b text-[11px] text-muted-foreground"><tr><th className="px-4 py-1.5 text-left font-medium" /><th className="px-2 text-right font-medium">Actual</th><th className="px-2 text-right font-medium">Budget</th><th className="px-2 text-right font-medium">Variance</th><th className="px-4 text-right font-medium">vs prior</th></tr></thead>
              <tbody className="divide-y">
                {lines.map((l) => (
                  <tr key={l.key} className="hover:bg-accent/40">
                    <td className="px-4 py-1.5 font-medium"><Link href={withParams(`${base}/analysis`, kp, { group: "category", key: l.key })} className="hover:underline">{cap(l.key)}</Link></td>
                    <td className="px-2 text-right">{fmt(l.actual, "pence")}</td>
                    <td className="px-2 text-right text-muted-foreground">{fmt(l.budget, "pence")}</td>
                    <td className={cn("px-2 text-right", l.favourable === false && "text-[var(--status-off-ink)]", l.favourable && "text-[var(--status-on-ink)]")}>{fmt(l.variance, "pence", { signed: true })} <span className="text-[11px]">({fmt(l.variancePct, "pct", { signed: true })})</span></td>
                    <td className="px-4 text-right text-muted-foreground">{hasPrior ? fmt(l.changePct, "pct", { signed: true }) : "—"}</td>
                  </tr>
                ))}
                <tr className="font-semibold"><td className="px-4 py-1.5">Total</td><td className="px-2 text-right">{fmt(actual, "pence")}</td><td className="px-2 text-right">{fmt(budget, "pence")}</td><td className={cn("px-2 text-right", actual > budget ? "text-[var(--status-off-ink)]" : "text-[var(--status-on-ink)]")}>{fmt(actual - budget, "pence", { signed: true })}</td><td className="px-4 text-right">{priorTotal ? fmt(((actual - priorTotal) / priorTotal) * 100, "pct", { signed: true }) : "—"}</td></tr>
              </tbody>
            </table>
          </div>
        </Card>
      </div>

      <Card>
        <CardHeader><CardTitle>Monthly operating cost by category</CardTitle><Link href={withParams(`${base}/trends`, kp)} className="text-xs text-brand-ink hover:underline">Trends →</Link></CardHeader>
        <CardContent>
          <TimeSeries data={trend.rows.map((r) => ({ ...r, label: monthLabel(r.month) }))} series={[...trend.keys.map((k) => ({ key: k, label: cap(k), type: "bar" as const, stack: "c" })), { key: "budget", label: "Budget (total)", dashed: true, color: "var(--foreground)" }]} />
        </CardContent>
      </Card>

      <InvestigationsPanel slug={slug} items={invs} agents="Cost Intelligence agent" />
    </div>
  );
}
