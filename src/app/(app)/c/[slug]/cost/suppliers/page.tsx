import type { Metadata } from "next";
import Link from "next/link";
import { keepParams, loadIntel, viewPeriod, withParams, type SearchParams } from "@/lib/data/intelligence";
import { addMonths } from "@/lib/metrics/revenue";
import { newSpendLines, supplierChange } from "@/lib/metrics/operating";
import { monthLabel, priorMonths, supplierSpend } from "@/lib/metrics/intelligence";
import { PageHeader } from "@/components/os/page";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ExportButton, PeriodControls } from "@/components/intelligence/controls";
import { CompareBars } from "@/components/intelligence/charts";
import { cap, fmt } from "@/components/intelligence/format";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Suppliers" };

export default async function Suppliers({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SearchParams> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const i = await loadIntel(slug);
  const { grain, end, period, ends } = viewPeriod(sp, i.costMonths, "quarter", false);
  const base = `${i.base}/cost`;
  const kp = keepParams(sp);
  const b = i.b;
  const prior = priorMonths(period, "prior");
  const hasPrior = prior.every((m) => i.costMonths.includes(m));
  const s = supplierSpend(b.ledger, period.months, hasPrior ? prior : []);
  // supplier change and new spend: last 3 months to the period end against the 3 before
  const recent = [0, 1, 2].map((k) => addMonths(end, -k)).filter((m) => i.costMonths.includes(m));
  const baseM = [3, 4, 5].map((k) => addMonths(end, -k)).filter((m) => i.costMonths.includes(m));
  const cats = [...new Set(b.ledger.map((l) => l.category))].sort();
  const changes = baseM.length ? cats.flatMap((c) => supplierChange(b.ledger, c, recent, baseM).filter((x) => x.change !== 0 && x.supplier !== "(none)").map((x) => ({ ...x, category: c }))).sort((a, c) => Math.abs(c.change) - Math.abs(a.change)) : [];
  const fresh = baseM.length ? cats.flatMap((c) => newSpendLines(b.ledger, c, recent, baseM).map((x) => ({ ...x, category: c }))).sort((a, c) => c.total - a.total) : [];
  const byCat = cats.map((c) => ({ key: c, label: cap(c), value: b.ledger.filter((l) => l.category === c && l.supplier && period.months.includes(l.month)).reduce((t, l) => t + l.amount_pence, 0) })).filter((x) => x.value > 0).sort((a, c) => c.value - a.value);
  const window = `${monthLabel(recent[recent.length - 1] ?? end)}–${monthLabel(end)} vs ${baseM.length ? `${monthLabel(baseM[baseM.length - 1])}–${monthLabel(baseM[0])}` : "—"}`;
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Cost Intelligence" title="Supplier analysis" description="Third-party spend by supplier: concentration, changes and new spend lines. Contracts are never changed or cancelled from here." />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <PeriodControls grains={["month", "quarter", "year", "ltm"]} grain={grain} end={end} months={ends} />
        <ExportButton href={withParams(`${base}/export`, kp, { dataset: "suppliers" })} />
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {[["Supplier spend", fmt(s.total, "pence")], ["Suppliers", String(s.rows.length)], ["Largest supplier", fmt(s.top1, "pct", { decimals: 0 })], ["Top five", fmt(s.top5, "pct", { decimals: 0 })], ["Concentration (HHI)", s.hhi?.toLocaleString("en-GB") ?? "—"]].map(([l, v]) => (
          <Card key={l} className="p-3"><p className="text-xs text-muted-foreground">{l}</p><p className="mt-1 text-[19px] font-semibold tabular">{v}</p></Card>
        ))}
      </div>
      <div className="grid gap-4 xl:grid-cols-[1fr_2fr]">
        <Card>
          <CardHeader><CardTitle>Supplier spend by category</CardTitle></CardHeader>
          <CardContent><CompareBars unit="pence" rows={byCat.map((c) => ({ ...c, href: withParams(`${base}/analysis`, kp, { group: "category", key: c.key }) }))} /></CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>{period.label}</CardTitle><span className="text-xs text-muted-foreground">{hasPrior ? "Change vs prior period" : "No prior period in the data"}</span></CardHeader>
          <div className="overflow-x-auto">
            <table className="w-full text-[12.5px] whitespace-nowrap tabular">
              <thead className="border-b text-[11px] text-muted-foreground"><tr><th className="px-4 py-1.5 text-left font-medium">Supplier</th><th className="px-2 text-left font-medium">Category</th><th className="px-2 text-right font-medium">Spend</th><th className="px-2 text-right font-medium">Share</th><th className="px-2 text-right font-medium">Prior</th><th className="px-4 text-right font-medium">Change</th></tr></thead>
              <tbody className="divide-y">
                {s.rows.map((x) => (
                  <tr key={x.supplier} className="hover:bg-accent/40">
                    <td className="px-4 py-1.5 font-medium"><Link href={withParams(`${base}/analysis`, kp, { group: "supplier", key: x.supplier })} className="hover:underline">{x.supplier}</Link></td>
                    <td className="px-2">{x.categories.map(cap).join(", ")}</td>
                    <td className="px-2 text-right">{fmt(x.amount, "pence")}</td>
                    <td className="px-2 text-right text-muted-foreground">{fmt(x.share, "pct")}</td>
                    <td className="px-2 text-right text-muted-foreground">{hasPrior ? fmt(x.prior, "pence") : "—"}</td>
                    <td className={cn("px-4 text-right", (x.changePct ?? 0) > 20 && "text-[var(--status-off-ink)]")}>{hasPrior ? (x.prior ? fmt(x.changePct, "pct", { signed: true }) : "new") : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Supplier changes</CardTitle><span className="text-xs text-muted-foreground">Average monthly spend, {window}</span></CardHeader>
          {changes.length === 0 ? <CardContent className="text-[13px] text-muted-foreground">{baseM.length ? "No changes in monthly supplier spend." : "Not reported: needs six months of ledger history."}</CardContent> : (
            <table className="w-full text-[12.5px] tabular">
              <thead className="border-b text-[11px] text-muted-foreground"><tr><th className="px-4 py-1.5 text-left font-medium">Supplier</th><th className="px-2 text-left font-medium">Category</th><th className="px-2 text-right font-medium">Before / month</th><th className="px-2 text-right font-medium">Now / month</th><th className="px-4 text-right font-medium">Change</th></tr></thead>
              <tbody className="divide-y">
                {changes.slice(0, 15).map((x) => (
                  <tr key={x.supplier + x.category}><td className="px-4 py-1.5 font-medium">{x.supplier}</td><td className="px-2">{cap(x.category)}</td><td className="px-2 text-right">{fmt(x.monthlyBefore, "pence")}</td><td className="px-2 text-right">{fmt(x.monthlyAfter, "pence")}</td><td className={cn("px-4 text-right font-medium", x.change > 0 ? "text-[var(--status-off-ink)]" : "text-[var(--status-on-ink)]")}>{fmt(x.change, "pence", { signed: true })}</td></tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
        <Card>
          <CardHeader><CardTitle>New spend lines</CardTitle><span className="text-xs text-muted-foreground">In {window.split(" vs ")[0]}, absent before</span></CardHeader>
          {fresh.length === 0 ? <CardContent className="text-[13px] text-muted-foreground">{baseM.length ? "No new spend lines." : "Not reported: needs six months of ledger history."}</CardContent> : (
            <table className="w-full text-[12.5px] tabular">
              <thead className="border-b text-[11px] text-muted-foreground"><tr><th className="px-4 py-1.5 text-left font-medium">Line</th><th className="px-2 text-left font-medium">Cost centre</th><th className="px-2 text-right font-medium">Months</th><th className="px-4 text-right font-medium">Total</th></tr></thead>
              <tbody className="divide-y">
                {fresh.slice(0, 15).map((x, n) => (
                  <tr key={n}><td className="px-4 py-1.5"><p className="font-medium">{x.supplier ?? "—"}</p><p className="text-xs text-muted-foreground">{cap(x.category)} · {x.description ?? "—"}</p></td><td className="px-2">{x.cost_centre}</td><td className="px-2 text-right">{x.months}</td><td className="px-4 text-right font-medium">{fmt(x.total, "pence")}</td></tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>
    </div>
  );
}
