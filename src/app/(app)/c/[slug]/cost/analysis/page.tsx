import type { Metadata } from "next";
import Link from "next/link";
import { keepParams, loadIntel, str, viewPeriod, withParams, type SearchParams } from "@/lib/data/intelligence";
import { costByMonth, costKeyFn, monthLabel, priorMonths, varianceLines, type CostKey, type VarianceLine } from "@/lib/metrics/intelligence";
import { PageHeader } from "@/components/os/page";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ExportButton, ParamSelect, PeriodControls } from "@/components/intelligence/controls";
import { TimeSeries } from "@/components/intelligence/charts";
import { cap, fmt } from "@/components/intelligence/format";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Budget vs actual" };

const GROUPS = [{ value: "category", label: "Category" }, { value: "cost_centre", label: "Cost centre" }, { value: "supplier", label: "Supplier" }];
const NEXT: Record<CostKey, CostKey> = { category: "cost_centre", cost_centre: "category", supplier: "cost_centre" };

export default async function CostAnalysis({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SearchParams> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const i = await loadIntel(slug);
  const { grain, end, period, ends } = viewPeriod(sp, i.costMonths, "quarter", false);
  const base = `${i.base}/cost`;
  const kp = keepParams(sp);
  const b = i.b;
  const group = (GROUPS.some((g) => g.value === str(sp.group)) ? str(sp.group) : "category") as CostKey;
  const key = str(sp.key)?.slice(0, 120) ?? null;
  const prior = priorMonths(period, "prior");
  const hasPrior = prior.every((m) => i.costMonths.includes(m));
  const lines = varianceLines(b.ledger, b.budgets, period.months, hasPrior ? prior : [], group);
  const total = lines.reduce((s, l) => s + l.actual, 0);
  const fn = costKeyFn(group);
  const sel = key ? lines.find((l) => l.key === key) ?? null : null;
  const by = NEXT[group];
  const inKey = <T extends { cost_centre: string; category: string; supplier?: string | null }>(r: T) => fn(r) === key;
  const drill = sel ? varianceLines(b.ledger.filter(inKey), group === "supplier" ? [] : b.budgets.filter(inKey), period.months, hasPrior ? prior : [], by) : null;
  const series = sel ? costByMonth(group === "supplier" ? b.ledger.filter(inKey) : b.ledger, group === "supplier" ? [] : b.budgets, i.costMonths, "category", group === "supplier" ? undefined : (r) => fn(r) === key) : null;
  const ledger = sel ? b.ledger.filter((l) => period.months.includes(l.month) && fn(l) === key).sort((a, c) => c.month.localeCompare(a.month) || c.amount_pence - a.amount_pence) : [];
  const link = (extra: Record<string, string | null>) => withParams(`${base}/analysis`, kp, { group, ...extra });
  const label = (k: string) => (group === "category" ? cap(k) : k);
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Cost Intelligence" title="Budget vs actual" description="Operating cost by category, cost centre or supplier against budget and the prior period. Select a row to see its trend, its breakdown and the ledger lines behind it." />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <PeriodControls grains={["month", "quarter", "year", "ltm"]} grain={grain} end={end} months={ends} />
          <ParamSelect name="group" label="By" value={group} options={GROUPS} />
        </div>
        <ExportButton href={withParams(`${base}/export`, kp, { dataset: "variance", group })} />
      </div>
      <Card>
        <CardHeader><CardTitle>{period.label} — total operating cost {fmt(total, "pence")}</CardTitle>{group === "supplier" && <span className="text-xs text-muted-foreground">Budgets are held by cost centre × category, not supplier</span>}</CardHeader>
        <VarianceTable lines={lines} label={label} hasPrior={hasPrior} rowHref={(k) => link({ key: k })} selected={key} />
      </Card>

      {sel && series && (
        <div className="grid gap-4 xl:grid-cols-[1.3fr_1fr]">
          <Card>
            <CardHeader><CardTitle>{label(sel.key)}: monthly actual vs budget</CardTitle><Link href={link({ key: null })} className="text-xs text-muted-foreground hover:text-foreground">Close</Link></CardHeader>
            <CardContent>
              <TimeSeries height={220} data={series.rows.map((r) => ({ label: monthLabel(r.month), actual: r.actual, budget: group === "supplier" ? null : r.budget }))} series={[{ key: "actual", label: "Actual", type: "bar" }, ...(group === "supplier" ? [] : [{ key: "budget", label: "Budget", dashed: true, color: "var(--chart-muted)" }])]} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Variance</CardTitle></CardHeader>
            <CardContent className="space-y-2 text-[13px]">
              <p>Actual {fmt(sel.actual, "pence", { precise: true })} against budget {fmt(sel.budget, "pence", { precise: true })}: <span className={cn("font-medium", sel.favourable === false && "text-[var(--status-off-ink)]", sel.favourable && "text-[var(--status-on-ink)]")}>{sel.budget ? `${fmt(sel.variance, "pence", { signed: true, precise: true })} (${fmt(sel.variancePct, "pct", { signed: true })})` : "no budget"}</span></p>
              <p className="text-muted-foreground">{hasPrior ? `Prior period ${fmt(sel.prior, "pence")} (${fmt(sel.changePct, "pct", { signed: true })}).` : "No prior period in the governed data."} Share of operating cost {fmt(sel.share, "pct")}.</p>
              <p className="text-xs text-muted-foreground">Whether a variance is temporary or structural is judged from its persistence across months and the ledger lines below; the Cost Intelligence agent applies the same test when it investigates.</p>
            </CardContent>
          </Card>
          {drill && (
            <Card className="xl:col-span-2">
              <CardHeader><CardTitle>{label(sel.key)} by {by.replace("_", " ")}</CardTitle></CardHeader>
              <VarianceTable lines={drill} label={(k) => (by === "category" ? cap(k) : k)} hasPrior={hasPrior} rowHref={(k) => withParams(`${base}/analysis`, kp, { group: by, key: k })} />
            </Card>
          )}
          <Card className="xl:col-span-2">
            <CardHeader><CardTitle>Ledger lines — {period.label}: {ledger.length}</CardTitle><span className="text-xs text-muted-foreground">Read only; processing stays in the finance system</span></CardHeader>
            <div className="max-h-[420px] overflow-auto">
              <table className="w-full text-[12.5px] whitespace-nowrap tabular">
                <thead className="sticky top-0 border-b bg-card text-[11px] text-muted-foreground"><tr><th className="px-4 py-1.5 text-left font-medium">Month</th><th className="px-2 text-left font-medium">Cost centre</th><th className="px-2 text-left font-medium">Category</th><th className="px-2 text-left font-medium">Supplier</th><th className="px-2 text-left font-medium">Description</th><th className="px-4 text-right font-medium">Amount</th></tr></thead>
                <tbody className="divide-y">
                  {ledger.map((l, n) => (
                    <tr key={n}><td className="px-4 py-1">{monthLabel(l.month, true)}</td><td className="px-2">{l.cost_centre}</td><td className="px-2">{cap(l.category)}</td><td className="px-2">{l.supplier ?? <span className="text-muted-foreground">—</span>}</td><td className="max-w-[360px] truncate px-2" title={l.description ?? ""}>{l.description ?? "—"}</td><td className={cn("px-4 text-right", l.amount_pence < 0 && "text-[var(--status-on-ink)]")}>{fmt(l.amount_pence, "pence", { precise: true })}</td></tr>
                  ))}
                  {!ledger.length && <tr><td colSpan={6} className="px-4 py-3 text-muted-foreground">No ledger lines in this period.</td></tr>}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}

function VarianceTable({ lines, label, hasPrior, rowHref, selected }: { lines: VarianceLine[]; label: (k: string) => string; hasPrior: boolean; rowHref: (key: string) => string; selected?: string | null }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[12.5px] whitespace-nowrap tabular">
        <thead className="border-b text-[11px] text-muted-foreground">
          <tr><th className="px-4 py-1.5 text-left font-medium" /><th className="px-2 text-right font-medium">Actual</th><th className="px-2 text-right font-medium">Budget</th><th className="px-2 text-right font-medium">Variance</th><th className="px-2 text-right font-medium">%</th><th className="px-2 text-right font-medium">Prior period</th><th className="px-2 text-right font-medium">Change</th><th className="px-4 text-right font-medium">Share</th></tr>
        </thead>
        <tbody className="divide-y">
          {lines.map((l) => (
            <tr key={l.key} className={cn("hover:bg-accent/40", selected === l.key && "bg-brand-subtle")}>
              <td className="max-w-[320px] truncate px-4 py-1.5 font-medium"><Link href={rowHref(l.key)} className="hover:underline">{label(l.key)}</Link></td>
              <td className="px-2 text-right">{fmt(l.actual, "pence")}</td>
              <td className="px-2 text-right text-muted-foreground">{l.budget ? fmt(l.budget, "pence") : "—"}</td>
              <td className={cn("px-2 text-right", l.favourable === false && "text-[var(--status-off-ink)]", l.favourable && "text-[var(--status-on-ink)]")}>{l.budget ? fmt(l.variance, "pence", { signed: true }) : "—"}</td>
              <td className={cn("px-2 text-right", l.favourable === false && "text-[var(--status-off-ink)]")}>{fmt(l.variancePct, "pct", { signed: true })}</td>
              <td className="px-2 text-right text-muted-foreground">{hasPrior ? fmt(l.prior, "pence") : "—"}</td>
              <td className="px-2 text-right">{hasPrior ? fmt(l.changePct, "pct", { signed: true }) : "—"}</td>
              <td className="px-4 text-right text-muted-foreground">{fmt(l.share, "pct", { decimals: 0 })}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
