import Papa from "papaparse";
import { NextResponse } from "next/server";
import { loadIntel, revenueFilters, revenueGroup, str, viewPeriod } from "@/lib/data/intelligence";
import { addMonths, bridge, classifyMovements, MOVEMENT_TYPES, type MovementType } from "@/lib/metrics/revenue";
import { bridgeByGroup, clampPeriod, cohortMatrix, customerArr, movementCustomers, periodsBack, retentionSeries } from "@/lib/metrics/intelligence";

/** CSV of the current Revenue Intelligence view (amounts in pence, as held). */
export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const i = await loadIntel(slug);
  if (i.b.kind === "claims_services") return NextResponse.json({ error: "Revenue Intelligence applies to recurring-revenue companies; see the Revenue Engine." }, { status: 404 });
  const sp = Object.fromEntries(new URL(req.url).searchParams);
  const f = revenueFilters(i, sp);
  const dataset = sp.dataset ?? "";
  let rows: Record<string, unknown>[];
  const name = (id: string) => i.customerName(id);
  if (dataset === "movements") {
    const { period } = viewPeriod(sp, i.arrMonths, "quarter");
    rows = classifyMovements(f.rows, period.from, period.to).map((m) => ({ month: m.month, customer_id: m.customer_id, customer: name(m.customer_id), product: m.product_key, movement: m.type, rule: m.rule, amount_pence: m.amount }));
  } else if (dataset === "movement_customers") {
    const { period } = viewPeriod(sp, i.arrMonths, "quarter");
    const type = (MOVEMENT_TYPES as readonly string[]).includes(sp.type ?? "") ? (sp.type as MovementType) : "churn";
    rows = movementCustomers(f.rows, period.from, period.to, type).map((r) => ({ customer_id: r.customer_id, customer: name(r.customer_id), movement: type, months: r.months, products: r.products.join(" "), amount_pence: r.amount }));
  } else if (dataset === "bridge_history") {
    const { grain, end } = viewPeriod(sp, i.arrMonths, "quarter");
    const hg = grain === "ltm" ? "month" : grain;
    rows = periodsBack(hg, end, hg === "year" ? 3 : 12).map((p) => clampPeriod(p, i.firstMonth)).filter((p) => !!p).map((p) => {
      const b = bridge(f.rows, p!.from, p!.to);
      return { period: p!.short, from: p!.from, to: p!.to, opening_pence: b.opening, ...Object.fromEntries(MOVEMENT_TYPES.map((t) => [`${t}_pence`, b.byType[t]])), closing_pence: b.closing, difference_pence: b.difference, reconciles: b.reconciles };
    });
  } else if (dataset === "segments") {
    const { period } = viewPeriod(sp, i.arrMonths, "ltm");
    const g = revenueGroup(i, str(sp.group) ?? "segment");
    rows = bridgeByGroup(f.rows, period.from, period.to, g.key).map((s) => ({ group: g.label(s.key), opening_pence: s.bridge.opening, ...Object.fromEntries(MOVEMENT_TYPES.map((t) => [`${t}_pence`, s.bridge.byType[t]])), closing_pence: s.bridge.closing, reconciles: s.bridge.reconciles }));
  } else if (dataset === "retention") {
    const { end } = viewPeriod(sp, i.arrMonths, "month", false);
    rows = retentionSeries(f.rows, i.arrMonths.filter((m) => m <= end), i.firstMonth).map((r) => ({ window_start: r.start, window_end: r.month, opening_pence: r.basePence, customers: r.customers, retained: r.retained, expansion_pence: r.expansion, contraction_pence: r.contraction, churn_pence: r.churn, grr_pct: r.grr, nrr_pct: r.nrr, logo_pct: r.logo }));
  } else if (dataset === "cohorts") {
    const { end } = viewPeriod(sp, i.arrMonths, "month");
    const grain = sp.cohort === "month" ? "month" : sp.cohort === "year" ? "year" : "quarter";
    const step = sp.age === "quarter" ? 3 : 1;
    const opts = { firstMonth: i.firstMonth, end, grain, ageStep: step } as const;
    // same default as the page: attribute cohorts when no customer started inside the history
    const dim = sp.dim === "segment" || sp.dim === "region" ? sp.dim : sp.dim === "start" || cohortMatrix(f.rows, opts).rows.length ? null : "segment";
    const cust = new Map(i.b.customers.map((c) => [c.id, c]));
    rows = cohortMatrix(f.rows, { ...opts, groupBy: dim ? (cid) => (dim === "segment" ? cust.get(cid)?.segment : cust.get(cid)?.region) ?? "(none)" : undefined }).rows.flatMap((r) => r.cells.map((c) => ({ cohort: r.label, members: r.members.length, age: c.age, age_unit: step === 3 ? "quarter" : "month", reached: c.reached, initial_pence: c.initial, arr_pence: c.arr, active: c.active, revenue_retention_pct: c.revenuePct, logo_retention_pct: c.logoPct, partial: c.partial })));
  } else if (dataset === "customers") {
    const { end } = viewPeriod(sp, i.arrMonths, "month", false);
    const compare = addMonths(end, -12) >= i.firstMonth ? addMonths(end, -12) : i.firstMonth;
    const q = (sp.q ?? "").toLowerCase();
    rows = customerArr(f.rows, end, compare).filter((r) => !q || name(r.customer_id).toLowerCase().includes(q)).map((r) => {
      const c = i.b.customers.find((x) => x.id === r.customer_id);
      return { customer_id: r.customer_id, customer: name(r.customer_id), segment: c?.segment, region: c?.region, renewal_date: c?.renewal_date ?? "", [`arr_${end.slice(0, 7)}_pence`]: r.arr, [`arr_${compare.slice(0, 7)}_pence`]: r.compare, change_pence: r.change, synthetic: c?.synthetic };
    });
  } else return NextResponse.json({ error: "Unknown dataset" }, { status: 400 });
  return new NextResponse(Papa.unparse(rows.map((r) => ({ ...r, data: i.b.synthetic ? "synthetic" : "governed" }))), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${slug}-revenue-${dataset}-${new Date().toISOString().slice(0, 10)}.csv"`,
      "cache-control": "no-store",
    },
  });
}
