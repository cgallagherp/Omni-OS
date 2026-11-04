import { describe, expect, it } from "vitest";
import { bridge, classifyMovements, retention12m, type ArrRow } from "../../src/lib/metrics/revenue";
import { costVariance, kpiStatus, milestoneHealth, newSpendLines, renewalRisk } from "../../src/lib/metrics/operating";
import { verdict } from "../../src/lib/agents/measures";

const row = (month: string, customer_id: string, product_key: string, arr_pence: number, change_reason: string | null = null): ArrRow => ({ month, customer_id, product_key, arr_pence, change_reason });

describe("revenue calculations (pence)", () => {
  const rows = [
    row("2026-01-01", "A", "x", 100_00), row("2026-01-01", "B", "x", 50_00), row("2026-01-01", "C", "y", 30_00),
    row("2026-02-01", "A", "x", 120_00), row("2026-02-01", "B", "x", 20_00), row("2026-02-01", "D", "y", 40_00),
    row("2026-02-01", "E", "z", 70_00, "acquisition"),
  ];
  it("classifies expansion, contraction, churn, new and acquired movements", () => {
    const m = classifyMovements(rows, "2026-02-01", "2026-02-01");
    const by = (c: string) => m.find((x) => x.customer_id === c)!.type;
    expect(by("A")).toBe("expansion");
    expect(by("B")).toBe("contraction");
    expect(by("C")).toBe("churn");
    expect(by("D")).toBe("new");
    expect(by("E")).toBe("acquired");
  });
  it("bridge reconciles exactly", () => {
    const b = bridge(rows, "2026-02-01", "2026-02-01");
    expect(b.opening).toBe(180_00);
    expect(b.closing).toBe(250_00);
    expect(b.reconciles).toBe(true);
    expect(b.byType.churn).toBe(-30_00);
  });
  it("unknown reason codes are unclassified, never guessed", () => {
    const m = classifyMovements([row("2026-01-01", "A", "x", 10_00), row("2026-02-01", "A", "x", 5_00, "mystery")], "2026-02-01", "2026-02-01");
    expect(m[0].type).toBe("unclassified");
  });
  it("NRR and GRR over the opening cohort exclude new and acquired ARR", () => {
    const r = [row("2025-01-01", "A", "x", 100_00), row("2025-01-01", "B", "x", 100_00), row("2026-01-01", "A", "x", 130_00), row("2026-01-01", "B", "x", 60_00), row("2026-01-01", "N", "x", 999_00)];
    const ret = retention12m(r, "2026-01-01");
    expect(ret.nrr).toBe(95);
    expect(ret.grr).toBe(80);
  });
});

describe("operating calculations", () => {
  it("renewal risk is an additive, explainable score", () => {
    const usage = ["2026-05-01", "2026-06-01", "2026-07-01", "2026-10-01"].map((m) => ({ month: m, customer_id: "A", product_key: "x", licensed_users: 100, active_users: m === "2026-10-01" ? 40 : 80, sessions: 0 }));
    const tickets = [1, 2, 3].map((i) => ({ id: `t${i}`, customer_id: "A", opened_at: `2026-10-0${i}T00:00:00Z`, closed_at: null, priority: "p1", csat: null, escalated: i === 1 }));
    const r = renewalRisk({ customerId: "A", renewalDate: "2026-12-01", arrPence: 1, usage, tickets, today: "2026-11-03", lastMonth: "2026-10-01" });
    expect(r.components.usageDecline).toBe(40);
    expect(r.components.ticketTrend).toBe(18);
    expect(r.components.renewalProximity).toBe(15);
    expect(r.score).toBe(r.components.usageDecline + r.components.ticketTrend + r.components.serviceQuality + r.components.renewalProximity);
  });
  it("cost variance and new spend lines", () => {
    const ledger = [
      { month: "2026-01-01", cost_centre: "E", category: "hosting", supplier: "S", amount_pence: 100, description: "base" },
      { month: "2026-02-01", cost_centre: "E", category: "hosting", supplier: "S", amount_pence: 100, description: "base" },
      { month: "2026-02-01", cost_centre: "E", category: "hosting", supplier: "T", amount_pence: 50, description: "dup env" },
    ];
    const v = costVariance(ledger, [{ month: "2026-02-01", cost_centre: "E", category: "hosting", amount_pence: 100 }], ["2026-02-01"], (r) => r.category);
    expect(v[0]).toMatchObject({ actual: 150, budget: 100, variance: 50, variancePct: 50 });
    expect(newSpendLines(ledger, "hosting", ["2026-02-01"], ["2026-01-01"])).toEqual([expect.objectContaining({ supplier: "T", total: 50 })]);
  });
  it("milestone health flags blocked work and the dependants it threatens", () => {
    const ms = [
      { id: "a", key: "a", item_id: "p", title: "Tooling", owner_id: null, due_date: "2026-10-10", status: "blocked", progress_pct: 60, blocker: "access", last_update_at: "2026-09-30", completed_at: null },
      { id: "b", key: "b", item_id: "p", title: "Migration", owner_id: null, due_date: "2026-12-24", status: "in_progress", progress_pct: 35, blocker: null, last_update_at: "2026-11-01", completed_at: null },
    ];
    const h = milestoneHealth(ms, [{ milestone_id: "b", depends_on: "a" }], "2026-11-03", 21);
    expect(h.find((x) => x.id === "a")!.risk).toBe("late");
    expect(h.find((x) => x.id === "a")!.downstream.map((d) => d.id)).toEqual(["b"]);
    expect(h.find((x) => x.id === "b")!.risk).toBe("dependency_risk");
  });
  it("KPI status: missing data is not reported, never on track", () => {
    expect(kpiStatus(null, 100, "higher", 5)).toBe("not_reported");
    expect(kpiStatus(97, 100, "higher", 5)).toBe("at_risk");
    expect(kpiStatus(90, 100, "higher", 5)).toBe("off_track");
    expect(kpiStatus(2, 0, "lower", 2)).toBe("at_risk");
    expect(kpiStatus(3, 0, "lower", 2)).toBe("off_track");
  });
  it("outcome verdicts", () => {
    const eo = { spec: { measure: "pipeline_coverage" as const }, description: "", direction: "at_least" as const, baseline: 1.5, target: 3, byDays: 30 };
    expect(verdict(eo, 3.1)).toBe("achieved");
    expect(verdict(eo, 2)).toBe("improving");
    expect(verdict(eo, 1)).toBe("worse");
    expect(verdict(eo, null)).toBe("not_measurable");
  });
});
