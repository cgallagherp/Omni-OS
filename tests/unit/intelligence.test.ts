import { describe, expect, it } from "vitest";
import type { ArrRow } from "@/lib/metrics/revenue";
import type { BudgetRow, LedgerRow } from "@/lib/metrics/operating";
import {
  arrCrossTab, arrSeries, bridgeByGroup, bridgeView, budgetBridge, clampPeriod, cohortMatrix, costBridge, costChecks, customerArr,
  movementCustomers, movementsByMonth, periodFor, periodsBack, productivitySeries, retentionDetail, revenueChecks, runRate, supplierSpend, varianceLines,
} from "@/lib/metrics/intelligence";
import { bridge, retention12m } from "@/lib/metrics/revenue";

const M = (i: number) => { const d = new Date(Date.UTC(2024, i, 1)); return d.toISOString().slice(0, 10); }; // M(0) = 2024-01
function rows(spec: Record<string, Record<string, (number | null)[]>>, reasons: Record<string, string> = {}): ArrRow[] {
  const out: ArrRow[] = [];
  for (const [cid, prods] of Object.entries(spec))
    for (const [p, vals] of Object.entries(prods))
      vals.forEach((v, i) => { if (v !== null) out.push({ month: M(i), customer_id: cid, product_key: p, arr_pence: v, change_reason: reasons[`${cid}|${p}|${i}`] ?? null }); });
  return out;
}

// 15 months: A steady then expands, B churns at 6, C new at 3, D acquired at 10, E present from start with 2 products
const arr = rows({
  A: { x: Array(15).fill(10_000).map((v, i) => (i >= 8 ? 12_000 : v)) },
  B: { x: [5_000, 5_000, 5_000, 5_000, 5_000, 5_000, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  C: { x: [null, null, null, 3_000, 3_000, 4_000, 4_000, 4_000, 4_000, 4_000, 4_000, 4_000, 4_000, 4_000, 2_000] },
  D: { y: [null, null, null, null, null, null, null, null, null, null, 7_000, 7_000, 7_000, 7_000, 7_000] },
  E: { x: Array(15).fill(2_000), y: [1_000, 1_000, 1_000, 1_000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
}, { "D|y|10": "acquisition" });

describe("periods", () => {
  it("builds calendar quarter, year to date and LTM periods", () => {
    const q = periodFor("quarter", "2026-11-01");
    expect(q.from).toBe("2026-10-01"); expect(q.months).toHaveLength(2); expect(q.partial).toBe(true);
    expect(periodFor("quarter", "2026-09-01").partial).toBe(false);
    expect(periodFor("year", "2026-03-01").months).toEqual(["2026-01-01", "2026-02-01", "2026-03-01"]);
    expect(periodFor("ltm", "2026-10-01").from).toBe("2025-11-01");
  });
  it("clamps to the first month with an opening balance and walks back", () => {
    const p = clampPeriod(periodFor("ltm", M(5)), M(0))!;
    expect(p.from).toBe(M(1)); expect(p.partial).toBe(true);
    expect(clampPeriod(periodFor("month", M(0)), M(0))).toBeNull();
    const h = periodsBack("quarter", "2026-09-01", 3);
    expect(h.map((x) => x.from)).toEqual(["2026-01-01", "2026-04-01", "2026-07-01"]);
  });
});

describe("ARR analyses", () => {
  it("bridgeView splits organic and inorganic and reconciles", () => {
    const b = bridgeView(bridge(arr, M(1), M(14)));
    expect(b.reconciles).toBe(true);
    expect(b.inorganic).toBe(7_000);
    expect(b.opening + b.organic + b.inorganic + b.unclassified).toBe(b.closing);
    expect(b.organicGrowthPct).toBe(Math.round((b.organic / b.opening) * 1000) / 10);
  });
  it("group bridges each reconcile and cover the total", () => {
    const g = bridgeByGroup(arr, M(1), M(14), (r) => r.product_key);
    expect(g.every((x) => x.bridge.reconciles)).toBe(true);
    expect(g.reduce((s, x) => s + x.bridge.closing, 0)).toBe(bridge(arr, M(1), M(14)).closing);
  });
  it("monthly movements sum to the period bridge", () => {
    const mv = movementsByMonth(arr, M(1), M(14));
    const b = bridge(arr, M(1), M(14));
    expect(mv.reduce((s, m) => s + m.churn, 0)).toBe(b.byType.churn);
    expect(mv.find((m) => m.month === M(6))!.churn).toBe(-5_000);
  });
  it("lists the customers behind a movement", () => {
    expect(movementCustomers(arr, M(1), M(14), "churn")).toEqual([{ customer_id: "B", amount: -5_000, months: 1, products: ["x"] }]);
    expect(movementCustomers(arr, M(1), M(14), "new").map((x) => x.customer_id)).toEqual(["C"]);
  });
  it("splits organic and acquired ARR by origin", () => {
    const s = arrSeries(arr, [M(14)])[0];
    expect(s.acquired).toBe(7_000); expect(s.organic + s.acquired).toBe(s.total);
  });
  it("retention components reconcile to retention12m", () => {
    const r = retentionDetail(arr, M(14));
    const ref = retention12m(arr, M(14));
    expect(r.nrr).toBe(ref.nrr); expect(r.grr).toBe(ref.grr);
    // cohort at M(2): A 10000, B 5000, E 3000 → end A 12000, B 0, E 2000
    expect(r.basePence).toBe(18_000);
    expect(r.expansion).toBe(2_000); expect(r.contraction).toBe(1_000); expect(r.churn).toBe(5_000);
    expect(r.basePence + r.expansion - r.contraction - r.churn).toBe(14_000);
    expect(r.logo).toBe(66.7);
  });
  it("cross-tabulates ARR", () => {
    const x = arrCrossTab(arr, M(14), (r) => r.customer_id, (r) => r.product_key);
    expect(x.total).toBe(12_000 + 2_000 + 7_000 + 2_000);
    expect(x.at("E", "x")).toBe(2_000);
  });
  it("customer ARR comparison", () => {
    const c = customerArr(arr, M(14), M(2));
    expect(c.find((r) => r.customer_id === "B")).toMatchObject({ arr: 0, compare: 5_000, change: -5_000 });
    expect(c.find((r) => r.customer_id === "C")!.since).toBe(M(3));
  });
});

describe("cohorts", () => {
  it("excludes pre-history and acquired customers and measures age from each customer's start", () => {
    const m = cohortMatrix(arr, { firstMonth: M(0), end: M(14), grain: "quarter", ageStep: 1 });
    expect(m.excluded).toEqual({ preHistory: 3, acquired: 1 });
    expect(m.rows).toHaveLength(1);
    const c = m.rows[0];
    expect(c.key).toBe("2024-Q2"); expect(c.members).toEqual(["C"]); expect(c.initial).toBe(3_000);
    expect(c.cells[0].revenuePct).toBe(100);
    expect(c.cells[2].revenuePct).toBe(133.3);
    expect(c.cells[11].revenuePct).toBe(66.7);
    expect(c.cells).toHaveLength(12);
  });
  it("marks partial cells when not every member has reached the age", () => {
    const r2 = rows({ P: { x: [null, 100, 100, 100] }, Q: { x: [null, null, 200, 0] } });
    const m = cohortMatrix(r2, { firstMonth: M(0), end: M(3), grain: "quarter", ageStep: 1 });
    const cells = m.rows[0].cells;
    expect(cells[1]).toMatchObject({ reached: 2, arr: 100, initial: 300, active: 1, partial: false });
    expect(cells[2]).toMatchObject({ reached: 1, partial: true, revenuePct: 100 });
  });
});

const ledger: LedgerRow[] = [
  { month: M(0), cost_centre: "Eng", category: "hosting", supplier: "Cloud", amount_pence: 1_000, description: "h" },
  { month: M(1), cost_centre: "Eng", category: "hosting", supplier: "Cloud", amount_pence: 1_500, description: "h" },
  { month: M(1), cost_centre: "Eng", category: "hosting", supplier: "Cloud2", amount_pence: 300, description: "dup" },
  { month: M(0), cost_centre: "Sales", category: "travel", supplier: "Air", amount_pence: 400, description: "t" },
  { month: M(1), cost_centre: "Sales", category: "travel", supplier: "Air", amount_pence: 200, description: "t" },
  { month: M(1), cost_centre: "Sales", category: "people", supplier: null, amount_pence: 5_000, description: "pay" },
];
const budgets: BudgetRow[] = [
  { month: M(1), cost_centre: "Eng", category: "hosting", amount_pence: 1_200 },
  { month: M(1), cost_centre: "Sales", category: "travel", amount_pence: 300 },
  { month: M(1), cost_centre: "Ops", category: "premises", amount_pence: 100 },
];

describe("cost analyses", () => {
  it("variance lines add prior and share", () => {
    const v = varianceLines(ledger, budgets, [M(1)], [M(0)], "category");
    const h = v.find((x) => x.key === "hosting")!;
    expect(h).toMatchObject({ actual: 1_800, budget: 1_200, variance: 600, variancePct: 50, prior: 1_000, changePct: 80, favourable: false });
    expect(v.find((x) => x.key === "premises")).toMatchObject({ actual: 0, budget: 100, favourable: true });
  });
  it("cost and budget bridges reconcile", () => {
    const c = costBridge(ledger, [M(0)], [M(1)], "category");
    expect(c).toMatchObject({ from: 1_400, to: 7_000, reconciles: true, difference: 0 });
    expect(c.steps[0]).toEqual({ key: "people", amount: 5_000 });
    const b = budgetBridge(ledger, budgets, [M(1)], "category");
    expect(b.from).toBe(1_600); expect(b.to).toBe(7_000); expect(b.reconciles).toBe(true);
  });
  it("supplier spend and concentration", () => {
    const s = supplierSpend(ledger, [M(1)], [M(0)]);
    expect(s.total).toBe(2_000);
    expect(s.rows[0]).toMatchObject({ supplier: "Cloud", amount: 1_500, prior: 1_000, changePct: 50 });
    expect(s.rows.find((r) => r.supplier === "Cloud2")!.prior).toBe(0);
    expect(s.hhi).toBe(75 ** 2 + 15 ** 2 + 10 ** 2);
  });
  it("productivity per month (department aggregates)", () => {
    const hc = [{ month: M(1), department: "Eng", fte: 4, employment_cost_pence: 4_000, open_roles: 1 }, { month: M(1), department: "Sales", fte: 1, employment_cost_pence: 1_000, open_roles: 0 }];
    const p = productivitySeries(hc, arr.filter((r) => r.month === M(1)), ledger, [M(0), M(1)]);
    expect(p[0].hasHeadcount).toBe(false); expect(p[0].arrPerFte).toBeNull();
    expect(p[1]).toMatchObject({ fte: 5, employment: 5_000, openRoles: 1, arrPerFte: Math.round(18_000 / 5), costPerFte: 12_000, opex: 7_000 });
  });
  it("run-rate annualises the last three months", () => {
    expect(runRate([1, 2])).toBeNull();
    expect(runRate([100, 200, 300, 400])).toBe(3_600);
  });
});

describe("data quality", () => {
  it("flags unclassified movements without reallocating them and passes reconciliation", () => {
    const bad = [...arr, { month: M(14), customer_id: "A", product_key: "z", arr_pence: 500, change_reason: "migration" }];
    const checks = revenueChecks({ arr: bad, customers: ["A", "B", "C", "D", "E"].map((id) => ({ id, name: id, renewal_date: id === "A" ? null : "2030-01-01", account_owner_id: "p", synthetic: true })), products: [{ key: "x" }, { key: "y" }], usage: [], firstMonth: M(0), lastMonth: M(14), today: "2025-03-10" });
    const by = Object.fromEntries(checks.map((c) => [c.key, c]));
    expect(by.bridge_reconciles.status).toBe("pass");
    expect(by.unclassified).toMatchObject({ status: "warn", affected: 1, amount: 500 });
    expect(by.orphan_product.status).toBe("fail");
    expect(by.no_renewal.affected).toBe(1);
    expect(by.synthetic.status).toBe("warn");
    expect(bridge(bad, M(14), M(14)).byType.unclassified).toBe(500);
  });
  it("cost checks find unbudgeted and unused lines", () => {
    const c = Object.fromEntries(costChecks({ ledger, budgets, headcount: [], months: [M(1)], synthetic: false }).map((x) => [x.key, x]));
    expect(c.unbudgeted).toMatchObject({ affected: 1, amount: 5_000 });
    expect(c.unused_budget.affected).toBe(1);
    expect(c.no_headcount.affected).toBe(1);
    expect(c.synthetic.status).toBe("pass");
  });
});

describe("cohorts by attribute", () => {
  it("includes left-censored customers aged from the first data month and still excludes acquired", () => {
    const m = cohortMatrix(arr, { firstMonth: M(0), end: M(14), grain: "quarter", ageStep: 1, groupBy: (c) => (c === "C" ? "late" : "early") });
    expect(m.rows.map((r) => r.key).sort()).toEqual(["early", "late"]);
    const early = m.rows.find((r) => r.key === "early")!;
    expect(early.members).toEqual(["A", "B", "E"]);
    expect(early.initial).toBe(18_000);
    expect(early.cells[14]).toMatchObject({ arr: 14_000, active: 2, revenuePct: 77.8 });
    expect(m.excluded).toEqual({ preHistory: 3, acquired: 1 });
  });
});
