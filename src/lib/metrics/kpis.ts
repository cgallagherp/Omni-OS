// KPI calculation registry: kpis.calc names one of these deterministic functions. Results are
// written to kpi_values by the runtime (code, not a model).
import crypto from "node:crypto";
import type { Queryable } from "../db";
import { q } from "../db";
import { loadBusiness, type Business } from "../data/business";
import { addMonths, arrAt, retention12m } from "./revenue";
import { costVariance, integrationHealth, kpiStatus, milestonesOnTimePct, pipelineCoverage, renewalRisk } from "./operating";

export const CALC_VERSION = "2026.11.1";
export const QUARTERLY_NEW_ARR_TARGET_PENCE = 45_000_000; // £450k — referenced in the pipeline_coverage definition

export interface KpiDef { key: string; name: string; unit: string; direction: "higher" | "lower"; calc: string; target: number | null; tolerance_pct: number; frequency: string }

export function riskScores(b: Business) {
  const arrNow = new Map<string, number>();
  for (const r of b.arr) if (r.month === b.lastMonth) arrNow.set(r.customer_id, (arrNow.get(r.customer_id) ?? 0) + r.arr_pence);
  return b.customers.filter((c) => (arrNow.get(c.id) ?? 0) > 0).map((c) => renewalRisk({
    customerId: c.id, renewalDate: c.renewal_date ?? null, arrPence: arrNow.get(c.id) ?? 0,
    usage: b.usage.filter((u) => u.customer_id === c.id), tickets: b.tickets.filter((t) => t.customer_id === c.id),
    today: b.today, lastMonth: b.lastMonth,
  }));
}

/** Each calc returns a value for the period (the last closed month, or today for point-in-time measures). */
export const CALCS: Record<string, (b: Business) => number | null> = {
  "revenue.arr": (b) => arrAt(b.arr, b.lastMonth) || null,
  "revenue.nrr_12m": (b) => retention12m(b.arr, b.lastMonth).nrr,
  "revenue.grr_12m": (b) => retention12m(b.arr, b.lastMonth).grr,
  "retention.arr_at_risk": (b) => riskScores(b)
    .filter((r) => r.daysToRenewal !== null && r.daysToRenewal >= 0 && r.daysToRenewal <= b.thresholds.renewalWindowDays && r.score >= b.thresholds.renewalRiskScore)
    .reduce((s, r) => s + r.arrPence, 0),
  "cost.opex_vs_budget": (b) => {
    const v = costVariance(b.ledger, b.budgets, [b.lastMonth], () => "all")[0];
    return v && v.budget ? Math.round((v.actual / v.budget) * 1000) / 10 : null;
  },
  "cost.hosting_month": (b) => b.ledger.filter((l) => l.month === b.lastMonth && l.category === "hosting").reduce((s, l) => s + l.amount_pence, 0) || null,
  "cost.arr_per_fte": (b) => {
    const fte = b.headcount.filter((h) => h.month === b.lastMonth).reduce((s, h) => s + h.fte, 0);
    return fte ? Math.round(arrAt(b.arr, b.lastMonth) / fte) : null;
  },
  "execution.milestones_on_time": (b) => milestonesOnTimePct(b.milestones, b.today),
  "commercial.pipeline_coverage": (b) => pipelineCoverage(b.deals, b.today, QUARTERLY_NEW_ARR_TARGET_PENCE).coverage,
  "integration.items_overdue": (b) => (b.integrationItems.length ? integrationHealth(b.integrationItems, b.today).overdue.length : 0),
};

export function computeKpi(def: KpiDef, b: Business) {
  const fn = CALCS[def.calc];
  const actual = fn ? fn(b) : null;
  const period = ["execution.milestones_on_time", "commercial.pipeline_coverage", "integration.items_overdue"].includes(def.calc)
    ? b.today.slice(0, 7) + "-01" : b.lastMonth;
  return { period, actual, target: def.target, status: kpiStatus(actual, def.target, def.direction, def.tolerance_pct) };
}

export async function refreshKpis(db: Queryable, today: string, b?: Business) {
  const biz = b ?? (await loadBusiness(db, today));
  const defs = await q<KpiDef>(db, "select key, name, unit, direction, calc, target, tolerance_pct, frequency from kpis");
  const out = [];
  for (const d of defs) {
    const v = computeKpi(d, biz);
    const hash = crypto.createHash("sha256").update(JSON.stringify([d.calc, v.actual, v.period, CALC_VERSION])).digest("hex").slice(0, 16);
    await q(db, `insert into kpi_values(kpi_key, period, actual, target, status, calc_version, inputs_hash) values ($1,$2,$3,$4,$5,$6,$7)
      on conflict (kpi_key, period) do update set actual=excluded.actual, target=excluded.target, status=excluded.status,
        computed_at=now(), calc_version=excluded.calc_version, inputs_hash=excluded.inputs_hash`,
      [d.key, v.period, v.actual, v.target, v.status, CALC_VERSION, hash]);
    out.push({ ...d, ...v });
  }
  return out;
}

/** Backfill monthly history for trend charts (last n closed months). */
export async function backfillKpiHistory(db: Queryable, b: Business, months = 6) {
  const defs = await q<KpiDef>(db, "select key, name, unit, direction, calc, target, tolerance_pct, frequency from kpis where calc like 'revenue.%' or calc like 'cost.%'");
  for (let i = months - 1; i >= 1; i--) {
    const m = addMonths(b.lastMonth, -i);
    const past: Business = { ...b, lastMonth: m, arr: b.arr.filter((r) => r.month <= m), ledger: b.ledger.filter((l) => l.month <= m), headcount: b.headcount.filter((h) => h.month <= m) };
    for (const d of defs) {
      const v = computeKpi(d, past);
      await q(db, `insert into kpi_values(kpi_key, period, actual, target, status, calc_version) values ($1,$2,$3,$4,$5,$6) on conflict (kpi_key, period) do nothing`,
        [d.key, v.period, v.actual, v.target, v.status, CALC_VERSION]);
    }
  }
}
