// Verify. Every intervention declares an expected outcome as a deterministic measure; the
// runtime evaluates it from governed data at the review date. Activity (tasks completed) is
// recorded alongside but is never treated as a result.
import { z } from "zod";
import type { Business } from "../data/business";
import { segmentOf } from "../data/business";
import { arrAt } from "../metrics/revenue";
import { integrationHealth, milestoneHealth, pipelineCoverage } from "../metrics/operating";
import { QUARTERLY_NEW_ARR_TARGET_PENCE, riskScores } from "../metrics/kpis";
import { complaintsCompare, funnelCompare, overdueConcentration, stepCoverage } from "./claims-analysis";
import { addMonthsIso, attachRate, channelPerformance, daysBetween } from "../metrics/claims";
import { enquiriesAsOf, stagesAsOf } from "../metrics/claims-kpis";

export const MeasureSpec = z.discriminatedUnion("measure", [
  z.object({ measure: z.literal("arr_segment"), segment: z.string() }),
  z.object({ measure: z.literal("arr_product"), product: z.string() }),
  z.object({ measure: z.literal("customer_risk_score"), customerIds: z.array(z.string()).min(1) }),
  z.object({ measure: z.literal("category_cost_month"), category: z.string() }),
  z.object({ measure: z.literal("milestone_open_risks"), milestoneIds: z.array(z.string()).min(1) }),
  z.object({ measure: z.literal("pipeline_coverage") }),
  z.object({ measure: z.literal("integration_overdue"), acquisitionId: z.string() }),
  z.object({ measure: z.literal("playbook_approved"), acquisitionId: z.string() }),
  z.object({ measure: z.literal("ma_stale_targets") }),
  z.object({ measure: z.literal("plan_kpi_gap"), itemId: z.string() }),
  z.object({ measure: z.literal("failed_runs") }),
  // claims services (all evaluated on the last closed month, or the latest mature cohort)
  z.object({ measure: z.literal("channel_cost_per_enquiry"), channel: z.string() }),
  z.object({ measure: z.literal("landing_page_form_rate"), page: z.string() }),
  z.object({ measure: z.literal("script_step_coverage"), callType: z.string(), steps: z.array(z.string()).min(1) }),
  z.object({ measure: z.literal("enquiry_to_signed") }),
  z.object({ measure: z.literal("attach_rate"), base: z.string(), next: z.string(), withinDays: z.number().int().min(14).max(120).default(45) }),
  z.object({ measure: z.literal("stage_overdue"), stage: z.string(), regions: z.array(z.string()).default([]) }),
  z.object({ measure: z.literal("complaints_per_100") }),
]);
export type MeasureSpec = z.infer<typeof MeasureSpec>;

export const ExpectedOutcome = z.object({
  spec: MeasureSpec,
  description: z.string(),
  direction: z.enum(["increase", "decrease", "at_most", "at_least"]),
  baseline: z.number().nullable(),
  target: z.number(),
  byDays: z.number().int().min(1).max(180),
});
export type ExpectedOutcome = z.infer<typeof ExpectedOutcome>;

export interface MeasureExtra { playbooks?: { acquisition_id: string; status: string }[]; kpis?: { key: string; status: string }[]; failedRuns?: number }
export function measure(spec: MeasureSpec, b: Business, extra: MeasureExtra = {}): number | null {
  switch (spec.measure) {
    case "arr_segment": { const s = segmentOf(b); return arrAt(b.arr, b.lastMonth, (r) => s(r.customer_id) === spec.segment); }
    case "arr_product": return arrAt(b.arr, b.lastMonth, (r) => r.product_key === spec.product);
    case "customer_risk_score": {
      const scores = riskScores(b).filter((r) => spec.customerIds.includes(r.customerId));
      return scores.length ? Math.round(scores.reduce((s, r) => s + r.score, 0) / scores.length) : null;
    }
    case "category_cost_month": return b.ledger.filter((l) => l.month === b.lastMonth && l.category === spec.category).reduce((s, l) => s + l.amount_pence, 0);
    case "milestone_open_risks": {
      const h = milestoneHealth(b.milestones, b.deps, b.today, b.thresholds.staleUpdateDays);
      return h.filter((x) => spec.milestoneIds.includes(x.id) && ["late", "blocked", "dependency_risk"].includes(x.risk)).length;
    }
    case "pipeline_coverage": return pipelineCoverage(b.deals, b.today, QUARTERLY_NEW_ARR_TARGET_PENCE).coverage;
    case "integration_overdue": return integrationHealth(b.integrationItems.filter((i) => i.acquisition_id === spec.acquisitionId), b.today).overdue.length;
    case "playbook_approved": return (extra.playbooks ?? []).some((p) => p.acquisition_id === spec.acquisitionId && p.status === "approved") ? 1 : 0;
    case "plan_kpi_gap": {
      const item = b.plan.find((i) => i.id === spec.itemId);
      const k = extra.kpis?.find((x) => x.key === item?.kpi_key);
      if (!item || !k) return null;
      const rank: Record<string, number> = { on_track: 0, at_risk: 1, off_track: 2, not_reported: 2 };
      const planRank: Record<string, number> = { on_track: 0, not_started: 0, at_risk: 1, off_track: 2, done: 0, stopped: 0 };
      return Math.max(0, rank[k.status] - planRank[item.status]);
    }
    case "failed_runs": return extra.failedRuns ?? null;
    case "channel_cost_per_enquiry": {
      const [c] = channelPerformance(b.claims.web, b.claims.spend, enquiriesAsOf(b).filter((e) => e.channel === spec.channel), b.lastMonth, b.lastMonth).filter((x) => x.channel === spec.channel);
      return c?.costPerEnquiryPence ?? null;
    }
    case "landing_page_form_rate": {
      const rows = b.claims.web.filter((w) => w.month === b.lastMonth && w.landing_page === spec.page);
      const sessions = rows.reduce((n, w) => n + w.sessions, 0);
      return sessions >= b.thresholds.minSample ? Math.round((1000 * rows.reduce((n, w) => n + w.enquiry_forms, 0)) / sessions) / 10 : null;
    }
    case "script_step_coverage": return stepCoverage(b, spec.callType, spec.steps);
    case "enquiry_to_signed": { const f = funnelCompare(b); return f.latest.enquiries >= b.thresholds.minSample ? f.latest.signedPct : null; }
    case "attach_rate": {
      let to = b.lastMonth;
      while (daysBetween(addMonthsIso(to, 1), b.today) < spec.withinDays) to = addMonthsIso(to, -1);
      const r = attachRate(stagesAsOf(b), spec.base, spec.next, addMonthsIso(to, -1), to, spec.withinDays);
      return r.n >= b.thresholds.minSample ? r.pct : null;
    }
    case "stage_overdue": {
      const s = overdueConcentration(b).find((x) => x.stage === spec.stage);
      if (!s) return null;
      return spec.regions.length ? s.byRegion.filter((g) => spec.regions.includes(g.group)).reduce((n, g) => n + g.overdue, 0) : s.overdue;
    }
    case "complaints_per_100": return complaintsCompare(b, 1, 1).latest.per100;
    case "ma_stale_targets": return b.maTargets.filter((t) => !["rejected", "acquired"].includes(t.stage) && t.last_activity_at && (new Date(b.today).getTime() - new Date(t.last_activity_at).getTime()) / 86_400_000 > b.thresholds.maStaleDays).length;
  }
}

export type Verdict = "achieved" | "improving" | "no_change" | "worse" | "not_measurable";
export function verdict(o: ExpectedOutcome, actual: number | null): Verdict {
  if (actual === null) return "not_measurable";
  const base = o.baseline;
  const achieved = o.direction === "increase" || o.direction === "at_least" ? actual >= o.target : actual <= o.target;
  if (achieved) return "achieved";
  if (base === null) return "no_change";
  const better = o.direction === "increase" || o.direction === "at_least" ? actual > base : actual < base;
  const worse = o.direction === "increase" || o.direction === "at_least" ? actual < base : actual > base;
  return better ? "improving" : worse ? "worse" : "no_change";
}
