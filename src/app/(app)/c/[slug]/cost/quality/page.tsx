import type { Metadata } from "next";
import { loadIntel } from "@/lib/data/intelligence";
import { costChecks, monthLabel } from "@/lib/metrics/intelligence";
import { PageHeader } from "@/components/os/page";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { DqChecks } from "@/components/intelligence/panels";
import { DataStatusBadge } from "@/components/intelligence/status";
import { fmt } from "@/components/intelligence/format";

export const metadata: Metadata = { title: "Cost data quality" };

export default async function CostQuality({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const i = await loadIntel(slug);
  const b = i.b;
  const checks = costChecks({ ledger: b.ledger, budgets: b.budgets, headcount: b.headcount, months: i.costMonths, synthetic: b.synthetic });
  const months = [...i.costMonths].reverse();
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Cost Intelligence" title="Data quality and period status" description="What the deterministic checks found in the cost ledger, budgets and headcount — with the source that must fix each issue. Figures are shown as posted, never adjusted." />
      <DqChecks rows={checks} />
      <Card>
        <CardHeader><CardTitle>Period status</CardTitle><span className="text-xs text-muted-foreground">Per month in the governed data</span></CardHeader>
        <table className="w-full text-[13px] tabular">
          <thead className="border-b text-[11px] text-muted-foreground"><tr><th className="px-4 py-1.5 text-left font-medium">Month</th><th className="px-2 text-right font-medium">Ledger lines</th><th className="px-2 text-right font-medium">Actual</th><th className="px-2 text-right font-medium">Budget</th><th className="px-2 text-right font-medium">Headcount rows</th><th className="px-4 text-left font-medium">Status</th></tr></thead>
          <tbody className="divide-y">
            {months.map((m) => {
              const l = b.ledger.filter((x) => x.month === m), bu = b.budgets.filter((x) => x.month === m), hc = b.headcount.filter((x) => x.month === m);
              return (
                <tr key={m}>
                  <td className="px-4 py-1">{monthLabel(m, true)}</td>
                  <td className="px-2 text-right">{l.length}</td>
                  <td className="px-2 text-right">{fmt(l.reduce((s, x) => s + x.amount_pence, 0), "pence", { precise: true })}</td>
                  <td className="px-2 text-right">{bu.length ? fmt(bu.reduce((s, x) => s + x.amount_pence, 0), "pence", { precise: true }) : "—"}</td>
                  <td className="px-2 text-right">{hc.length}</td>
                  <td className="px-4"><DataStatusBadge status={l.length && bu.length && hc.length ? "complete" : "incomplete"} synthetic={b.synthetic} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
