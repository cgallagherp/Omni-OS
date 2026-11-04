import type { Metadata } from "next";
import Link from "next/link";
import { CheckCircle2, XCircle } from "lucide-react";
import { keepParams, loadIntel, str, viewPeriod, withParams, type SearchParams } from "@/lib/data/intelligence";
import { budgetBridge, costBridge, priorMonths, type ValueBridge } from "@/lib/metrics/intelligence";
import { PageHeader } from "@/components/os/page";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ChartOrTable, ParamSelect, PeriodControls } from "@/components/intelligence/controls";
import { Waterfall, type WaterfallStep } from "@/components/intelligence/charts";
import { MetricInfo } from "@/components/intelligence/provenance";
import { prov } from "@/components/intelligence/definitions";
import { cap, fmt } from "@/components/intelligence/format";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Cost bridges" };

export default async function Bridges({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SearchParams> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const i = await loadIntel(slug);
  const { grain, end, period, ends } = viewPeriod(sp, i.costMonths, "quarter", false);
  const base = `${i.base}/cost`;
  const kp = keepParams(sp);
  const basis = str(sp.basis) === "year" || str(sp.basis) === "prior" ? str(sp.basis)! : "budget";
  const by = str(sp.by) === "cost_centre" ? "cost_centre" : "category";
  const baseMonths = basis === "budget" ? [] : priorMonths(period, basis as "prior" | "year");
  const available = basis === "budget" || baseMonths.every((m) => i.costMonths.includes(m));
  const br: ValueBridge | null = !available ? null : basis === "budget" ? budgetBridge(i.b.ledger, i.b.budgets, period.months, by) : costBridge(i.b.ledger, baseMonths, period.months, by);
  const fromLabel = basis === "budget" ? "Budget" : basis === "year" ? "Same period last year" : "Prior period";
  const label = (k: string) => (by === "category" ? cap(k) : k);
  const steps: WaterfallStep[] = br ? [
    { key: "from", label: fromLabel, amount: br.from, kind: "total" },
    ...br.steps.map((s) => ({ key: s.key, label: label(s.key), amount: s.amount, kind: (s.amount >= 0 ? "up" : "down") as WaterfallStep["kind"], href: withParams(`${base}/analysis`, kp, { group: by, key: s.key }) })),
    { key: "to", label: "Actual", amount: br.to, kind: "total" },
  ] : [];
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Cost Intelligence" title="Operating cost bridges" description="What moved operating cost against budget, the prior period or last year. Every ledger line belongs to exactly one step, so nothing is counted twice." />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <PeriodControls grains={["month", "quarter", "year", "ltm"]} grain={grain} end={end} months={ends} />
          <ParamSelect name="basis" label="From" value={basis} options={[{ value: "budget", label: "Budget" }, { value: "prior", label: "Prior period" }, { value: "year", label: "Same period last year" }]} />
          <ParamSelect name="by" label="Steps by" value={by} options={[{ value: "category", label: "Category" }, { value: "cost_centre", label: "Cost centre" }]} />
        </div>
      </div>
      {!br ? (
        <Card><CardContent className="text-sm text-muted-foreground">Not reported: the governed ledger does not cover the comparison months for {period.label}.</CardContent></Card>
      ) : (
        <div className="grid gap-4 xl:grid-cols-[3fr_1fr]">
          <Card>
            <CardHeader><CardTitle className="flex items-center gap-2">{fromLabel} → actual, {period.label} <MetricInfo p={prov("cost_bridge", period.label, i.b.synthetic, br.reconciles ? "reconciled" : "unreconciled")} /></CardTitle><span className="text-xs text-muted-foreground">Increases red, savings green</span></CardHeader>
            <CardContent>
              <ChartOrTable
                chart={<Waterfall steps={steps} height={320} invert />}
                table={<table className="w-full text-[13px] tabular"><tbody className="divide-y">{steps.map((s) => <tr key={s.key} className={cn(s.kind === "total" && "font-semibold")}><td className="py-1.5">{s.href ? <Link href={s.href} className="hover:underline">{s.label}</Link> : s.label}</td><td className="py-1.5 text-right">{fmt(s.amount, "pence", { precise: true, signed: s.kind !== "total" })}</td></tr>)}</tbody></table>}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Reconciliation</CardTitle></CardHeader>
            <CardContent className="space-y-3 text-[13px]">
              <dl className="grid grid-cols-[1fr_auto] gap-y-1 tabular">
                <dt className="text-muted-foreground">{fromLabel}</dt><dd>{fmt(br.from, "pence", { precise: true })}</dd>
                <dt className="text-muted-foreground">Increases</dt><dd>{fmt(br.steps.filter((s) => s.amount > 0).reduce((t, s) => t + s.amount, 0), "pence", { precise: true, signed: true })}</dd>
                <dt className="text-muted-foreground">Decreases</dt><dd>{fmt(br.steps.filter((s) => s.amount < 0).reduce((t, s) => t + s.amount, 0), "pence", { precise: true, signed: true })}</dd>
                <dt className="border-t pt-1 font-medium">Actual</dt><dd className="border-t pt-1">{fmt(br.to, "pence", { precise: true })}</dd>
                <dt className="text-muted-foreground">Difference</dt><dd>{fmt(br.difference, "pence", { precise: true })}</dd>
              </dl>
              <p className={cn("flex items-center gap-1.5 font-medium", br.reconciles ? "text-[var(--status-on-ink)]" : "text-[var(--status-off-ink)]")}>{br.reconciles ? <CheckCircle2 className="size-4" /> : <XCircle className="size-4" />}{br.reconciles ? "Steps reconcile exactly" : "Does not reconcile"}</p>
              <p className="text-xs text-muted-foreground">Monthly EBITDA (recognised revenue from the finance system less these operating costs, against budget) is a KPI on the Blueprint and KPIs pages. No gross-profit bridge, and no price, volume or mix estimates are made.</p>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
