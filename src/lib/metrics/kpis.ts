// KPI calculation registry: kpis.calc names one of these deterministic functions. Results are
// written to kpi_values by the runtime (code, not a model).
import type { Queryable } from "../db";
import { q } from "../db";
import { loadBusiness, type Business } from "../data/business";
import { addMonths, arrAt, retention12m } from "./revenue";
import { ebitdaMonth, revenueMonth } from "./finance";
import { CLAIMS_CALCS, CLAIMS_HISTORIC } from "./claims-kpis";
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
  "finance.revenue_month": (b) => revenueMonth(b.finance, b.lastMonth, "actual"),
  "finance.ebitda_month": (b) => ebitdaMonth(b.finance, b.ledger, b.lastMonth, "actual"),
  ...CLAIMS_CALCS,
};

/** Calcs whose target is the period's plan in governed data rather than a fixed number. */
export const PLAN_TARGETS: Record<string, (b: Business) => number | null> = {
  "finance.revenue_month": (b) => revenueMonth(b.finance, b.lastMonth, "budget"),
  "finance.ebitda_month": (b) => ebitdaMonth(b.finance, b.budgets, b.lastMonth, "budget"),
};

export function computeKpi(def: KpiDef, b: Business) {
  const fn = CALCS[def.calc];
  const actual = fn ? fn(b) : null;
  const period = ["execution.milestones_on_time", "commercial.pipeline_coverage", "integration.items_overdue", "delivery.overdue_stages_pct"].includes(def.calc)
    ? b.today.slice(0, 7) + "-01" : b.lastMonth;
  const target = PLAN_TARGETS[def.calc] ? PLAN_TARGETS[def.calc](b) : def.target;
  return { period, actual, target, status: kpiStatus(actual, target, def.direction, def.tolerance_pct) };
}

const DEFS_SQL = `select key, name,
    case unit when 'currency' then 'gbp' when 'percent' then 'pct' when 'number' then 'count' else unit::text end unit,
    case direction when 'lower_is_better' then 'lower' else 'higher' end direction, calc,
    target_value * case when unit = 'currency' then 100 else 1 end target, tolerance_pct, frequency::text frequency
  from metrics where calc is not null and not archived`;
const toStored = (unit: string, v: number | null) => (v === null ? null : unit === "gbp" ? Math.round(v) / 100 : v);

/** Recompute every calculated KPI and record it (pounds for currency, as people enter values). */
export async function refreshKpis(db: Queryable, today: string, b?: Business) {
  const biz = b ?? (await loadBusiness(db, today));
  const defs = await q<KpiDef>(db, DEFS_SQL);
  const out = [];
  for (const d of defs) {
    const v = computeKpi(d, biz);
    await q(db, "select record_calculated_metric($1, $2, $3, $4)", [d.key, v.period, toStored(d.unit, v.actual), toStored(d.unit, v.target)]);
    out.push({ ...d, ...v });
  }
  return out;
}

/** Latest value and deterministic status of every metric (calculated or entered). */
export async function latestKpis(db: Queryable) {
  const rows = await q<{ key: string; name: string; unit: string; direction: string; target_value: number | null; tolerance_pct: number; actual: number | null; target: number | null; period: string | null }>(db,
    `select m.key, m.name, m.unit::text unit, m.direction::text direction, m.target_value, m.tolerance_pct, v.value actual, coalesce(v.target, m.target_value) target, v.period_start::text period
     from metrics m left join lateral (select * from metric_values v where v.metric_id = m.id order by period_start desc limit 1) v on true where not m.archived and m.key is not null`);
  return rows.map((r) => ({ ...r, status: kpiStatus(r.actual, r.target, r.direction === "lower_is_better" ? "lower" : "higher", r.tolerance_pct) }));
}

/** Backfill monthly history for trend charts (last n closed months). */
export async function backfillKpiHistory(db: Queryable, b: Business, months = 6) {
  const defs = (await q<KpiDef>(db, DEFS_SQL)).filter((d) => d.calc.startsWith("revenue.") || d.calc.startsWith("cost.") || d.calc.startsWith("finance.") || CLAIMS_HISTORIC.has(d.calc));
  for (let i = months - 1; i >= 1; i--) {
    const m = addMonths(b.lastMonth, -i);
    const past: Business = { ...b, lastMonth: m, today: b.today < addMonths(m, 1) ? b.today : `${addMonths(m, 1).slice(0, 8)}10`, arr: b.arr.filter((r) => r.month <= m), ledger: b.ledger.filter((l) => l.month <= m), headcount: b.headcount.filter((h) => h.month <= m),
      finance: b.finance.filter((f) => f.month <= m || f.scenario === "budget") };
    for (const d of defs) {
      const v = computeKpi(d, past);
      if (v.actual === null) continue; // no data for that month: record nothing rather than a blank
      await q(db, "select record_calculated_metric($1, $2, $3, $4)", [d.key, v.period, toStored(d.unit, v.actual), toStored(d.unit, v.target)]);
    }
  }
}
