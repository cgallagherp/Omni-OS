import type { Metadata } from "next";
import { CheckCircle2, XCircle } from "lucide-react";
import { loadRevenueIntel } from "@/lib/data/intelligence";
import { addMonths, bridge, monthsBetween } from "@/lib/metrics/revenue";
import { bridgeView, monthLabel, revenueChecks } from "@/lib/metrics/intelligence";
import { PageHeader } from "@/components/os/page";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { DataStatusBadge } from "@/components/intelligence/status";
import { DqChecks } from "@/components/intelligence/panels";
import { fmt } from "@/components/intelligence/format";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Revenue data quality" };

export default async function RevenueQuality({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const i = await loadRevenueIntel(slug);
  const b = i.b;
  const checks = revenueChecks({ arr: b.arr, customers: b.customers, products: b.products, usage: b.usage, firstMonth: i.firstMonth, lastMonth: b.lastMonth, today: b.today });
  const months = monthsBetween(addMonths(i.firstMonth, 1), b.lastMonth).reverse();
  const recon = months.map((m) => ({ m, br: bridgeView(bridge(b.arr, m, m)) }));
  const datasets = [
    { label: "ARR snapshots", table: "arr_monthly", rows: b.arr.length, from: i.firstMonth, to: b.lastMonth },
    { label: "Customers", table: "customers", rows: b.customers.length },
    { label: "Product usage", table: "usage_monthly", rows: b.usage.length, from: b.usage.map((u) => u.month).sort()[0], to: b.usage.map((u) => u.month).sort().at(-1) },
    { label: "Support tickets", table: "support_tickets", rows: b.tickets.length },
  ];
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Revenue Intelligence" title="Reconciliation and data quality" description="Whether each month's bridge reconciles, what is unclassified, and what needs correcting in which source. Numbers are never adjusted to make a bridge reconcile." />
      <div className="grid gap-3 md:grid-cols-4">
        {datasets.map((d) => (
          <Card key={d.table} className="p-3 text-xs">
            <p className="text-[13px] font-medium">{d.label}</p>
            <p className="font-mono text-muted-foreground">os.{d.table}</p>
            <p className="mt-1 text-muted-foreground">{d.rows.toLocaleString("en-GB")} rows{d.from && d.to ? ` · ${monthLabel(d.from)}–${monthLabel(d.to)}` : ""}</p>
            {b.synthetic && <p className="mt-1 font-medium text-[var(--status-risk-ink)]">Synthetic — not validated</p>}
          </Card>
        ))}
      </div>
      <DqChecks rows={checks} />
      <Card>
        <CardHeader><CardTitle>Monthly ARR reconciliation</CardTitle><span className="text-xs text-muted-foreground">Opening + classified movements = closing snapshot</span></CardHeader>
        <div className="max-h-[460px] overflow-auto">
          <table className="w-full text-[12.5px] whitespace-nowrap tabular">
            <thead className="sticky top-0 border-b bg-card text-[11px] text-muted-foreground"><tr><th className="px-4 py-1.5 text-left font-medium">Month</th><th className="px-2 text-right font-medium">Opening</th><th className="px-2 text-right font-medium">Organic</th><th className="px-2 text-right font-medium">Acquired / disposed</th><th className="px-2 text-right font-medium">Unclassified</th><th className="px-2 text-right font-medium">Closing</th><th className="px-2 text-right font-medium">Difference</th><th className="px-4 text-right font-medium">Status</th></tr></thead>
            <tbody className="divide-y">
              {recon.map(({ m, br }) => (
                <tr key={m}>
                  <td className="px-4 py-1">{monthLabel(m, true)}</td>
                  <td className="px-2 text-right">{fmt(br.opening, "pence", { precise: true })}</td>
                  <td className="px-2 text-right">{fmt(br.organic, "pence", { precise: true, signed: true })}</td>
                  <td className="px-2 text-right">{br.inorganic ? fmt(br.inorganic, "pence", { precise: true, signed: true }) : "—"}</td>
                  <td className={cn("px-2 text-right", br.unclassified && "text-[var(--status-risk-ink)]")}>{br.unclassified ? fmt(br.unclassified, "pence", { precise: true, signed: true }) : "—"}</td>
                  <td className="px-2 text-right">{fmt(br.closing, "pence", { precise: true })}</td>
                  <td className="px-2 text-right"><span className="inline-flex items-center gap-1">{br.reconciles ? <CheckCircle2 className="size-3.5 text-[var(--status-on)]" /> : <XCircle className="size-3.5 text-[var(--status-off)]" />}{fmt(br.difference, "pence", { precise: true })}</span></td>
                  <td className="px-4 text-right"><DataStatusBadge status={!br.reconciles ? "unreconciled" : br.unclassified ? "incomplete" : "reconciled"} synthetic={b.synthetic} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <p className="text-xs text-muted-foreground">ARR is contractual and annualised; it is not recognised revenue. Recognised revenue comes separately from the finance system and is never derived from ARR here.</p>
    </div>
  );
}
