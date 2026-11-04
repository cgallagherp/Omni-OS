import Papa from "papaparse";
import { NextResponse } from "next/server";
import { loadIntel, str, viewPeriod } from "@/lib/data/intelligence";
import { costByMonth, departmentView, priorMonths, supplierSpend, varianceLines, type CostKey } from "@/lib/metrics/intelligence";

/** CSV of the current Cost Intelligence view (amounts in pence, as held). */
export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const i = await loadIntel(slug);
  const sp = Object.fromEntries(new URL(req.url).searchParams);
  const b = i.b;
  const { period } = viewPeriod(sp, i.costMonths, "quarter", false);
  const prior = priorMonths(period, "prior");
  const hasPrior = prior.every((m) => i.costMonths.includes(m));
  let rows: Record<string, unknown>[];
  if (sp.dataset === "variance") {
    const group = (["category", "cost_centre", "supplier"].includes(sp.group ?? "") ? sp.group : "category") as CostKey;
    rows = varianceLines(b.ledger, b.budgets, period.months, hasPrior ? prior : [], group).map((l) => ({ period: period.label, [group]: l.key, actual_pence: l.actual, budget_pence: l.budget, variance_pence: l.variance, variance_pct: l.variancePct, prior_pence: hasPrior ? l.prior : "", change_pct: hasPrior ? l.changePct : "" }));
  } else if (sp.dataset === "monthly") {
    const t = costByMonth(b.ledger, b.budgets, i.costMonths, "category");
    rows = t.rows.map((r) => ({ month: r.month, ...Object.fromEntries(t.keys.map((k) => [`${k}_pence`, r[k] ?? 0])), actual_pence: r.actual, budget_pence: r.budget }));
  } else if (sp.dataset === "suppliers") {
    rows = supplierSpend(b.ledger, period.months, hasPrior ? prior : []).rows.map((s) => ({ period: period.label, supplier: s.supplier, categories: s.categories.join(" "), spend_pence: s.amount, share_pct: s.share, prior_pence: hasPrior ? s.prior : "", change_pct: hasPrior ? s.changePct : "" }));
  } else if (sp.dataset === "people") {
    rows = departmentView(b.headcount, period.months, hasPrior ? prior : []).map((d) => ({ period: period.label, department: d.department, fte_end: d.fteEnd, fte_avg: d.avgFte, fte_change: d.fteChange, employment_cost_pence: d.employment, cost_per_fte_pence: d.costPerFte, open_roles: d.openRoles }));
  } else return NextResponse.json({ error: "Unknown dataset" }, { status: 400 });
  return new NextResponse(Papa.unparse(rows.map((r) => ({ ...r, data: b.synthetic ? "synthetic" : "governed" }))), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${slug}-cost-${str(sp.dataset)}-${new Date().toISOString().slice(0, 10)}.csv"`,
      "cache-control": "no-store",
    },
  });
}
