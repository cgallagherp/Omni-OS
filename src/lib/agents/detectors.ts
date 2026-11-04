// Observe → Detect. Pure functions over the business snapshot that produce candidate
// observations with the deterministic numbers behind them. They do not decide anything: the
// Principal decides which observations warrant an investigation.
import type { Business } from "../data/business";
import { personName } from "../data/business";
import { segmentOf } from "../data/business";
import { addMonths, trendBy } from "../metrics/revenue";
import { costVariance, integrationHealth, milestoneHealth, pipelineCoverage, staleDeals, daysBetween } from "../metrics/operating";
import { monthsBetween } from "../metrics/revenue";
import { QUARTERLY_NEW_ARR_TARGET_PENCE, riskScores } from "../metrics/kpis";

export interface Observation {
  detector: string;
  subject: string;
  domain: "revenue" | "retention" | "cost" | "execution" | "commercial" | "strategy" | "integration" | "ma" | "ops";
  kind: "deviation" | "risk" | "opportunity" | "failure";
  title: string;
  severity: 1 | 2 | 3 | 4 | 5;
  materiality: Record<string, unknown>;
  data?: Record<string, unknown>;
}

const sev = (n: number): Observation["severity"] => Math.max(1, Math.min(5, Math.round(n))) as Observation["severity"];
const pounds = (p: number) => `£${Math.round(Math.abs(p) / 100).toLocaleString("en-GB")}`;

export function detectRevenue(b: Business): Observation[] {
  const out: Observation[] = [];
  const seg = segmentOf(b);
  const segName = (k: string) => b.company.business_model.segments.find((s) => s.key === k)?.name ?? k;
  const prodName = (k: string) => b.products.find((p) => p.key === k)?.name ?? k;
  for (const [by, key, name] of [["segment", (r: { customer_id: string }) => seg(r.customer_id), segName], ["product", (r: { product_key: string }) => r.product_key, prodName]] as const) {
    // acquired ARR is excluded so an acquisition cannot mask organic decline
    const organic = b.arr.filter((r) => r.change_reason !== "acquisition" && !b.arr.some((x) => x.customer_id === r.customer_id && x.change_reason === "acquisition"));
    for (const t of trendBy(organic, b.lastMonth, key as never)) {
      if (t.change3mPct === null) continue;
      const decline = -t.change3m;
      if (decline >= b.thresholds.arrMinMovementPence && -t.change3mPct >= b.thresholds.arrMonthlyDeclinePct) {
        out.push({
          detector: `revenue.${by}_decline`, subject: `arr:${by}:${t.key}`, domain: "revenue", kind: "deviation",
          title: `${name(t.key)} ARR down ${pounds(decline)} (${t.change3mPct}%) over three months`,
          severity: sev(decline >= 40_000_000 ? 4 : decline >= 15_000_000 ? 3 : 2),
          materiality: { declinePence: decline, declinePct: t.change3mPct, from: addMonths(b.lastMonth, -3), to: b.lastMonth, latestPence: t.months[t.months.length - 1].arr },
          data: { [by]: t.key },
        });
      }
    }
  }
  return out;
}

export function detectRetention(b: Business): Observation[] {
  const at = riskScores(b).filter((r) => r.daysToRenewal !== null && r.daysToRenewal >= 0 && r.daysToRenewal <= b.thresholds.renewalWindowDays && r.score >= b.thresholds.renewalRiskScore);
  if (!at.length) return [];
  const arr = at.reduce((s, r) => s + r.arrPence, 0);
  return [{
    detector: "retention.renewal_risk", subject: "retention:renewal_risk", domain: "retention", kind: "risk",
    title: `${at.length} renewals in the next ${b.thresholds.renewalWindowDays} days at high risk (${pounds(arr)} ARR)`,
    severity: sev(arr >= 50_000_000 ? 4 : arr >= 20_000_000 ? 3 : 2),
    materiality: { customers: at.length, arrPence: arr, threshold: b.thresholds.renewalRiskScore },
    data: { customerIds: at.map((r) => r.customerId).sort() },
  }];
}

export function detectCost(b: Business): Observation[] {
  const ms = monthsBetween(addMonths(b.lastMonth, -2), b.lastMonth);
  return costVariance(b.ledger, b.budgets, ms, (r) => r.category)
    .filter((v) => v.variance >= b.thresholds.costMinVariancePence && (v.variancePct ?? 0) >= b.thresholds.costVariancePct)
    .map((v) => ({
      detector: "cost.category_variance", subject: `cost:category:${v.key}`, domain: "cost" as const, kind: "deviation" as const,
      title: `${v.key[0].toUpperCase()}${v.key.slice(1).replace("_", " ")} cost ${pounds(v.variance)} (${v.variancePct}%) over budget in three months`,
      severity: sev(v.variance >= 10_000_000 ? 4 : v.variance >= 5_000_000 ? 3 : 2),
      materiality: { variancePence: v.variance, variancePct: v.variancePct, actualPence: v.actual, budgetPence: v.budget, months: ms },
      data: { category: v.key },
    }));
}

export function detectExecution(b: Business): Observation[] {
  const h = milestoneHealth(b.milestones, b.deps, b.today, b.thresholds.staleUpdateDays);
  const out: Observation[] = [];
  for (const item of b.plan.filter((i) => i.kind === "priority" && !["done", "stopped"].includes(i.status))) {
    const ms = b.milestones.filter((m) => m.item_id === item.id);
    const bad = h.filter((x) => ms.some((m) => m.id === x.id) && (x.risk === "late" && x.daysLate >= b.thresholds.milestoneSlipDays || x.risk === "blocked" || x.risk === "dependency_risk"));
    if (!bad.length) continue;
    const threatened = bad.flatMap((x) => x.downstream).length;
    out.push({
      detector: "execution.priority_slippage", subject: `execution:priority:${item.key ?? item.id}`, domain: "execution", kind: "risk",
      title: `"${item.title}" is slipping: ${bad.length} milestone${bad.length > 1 ? "s" : ""} late or blocked`,
      severity: sev(2 + (bad.some((x) => x.daysLate > 14) ? 1 : 0) + (threatened ? 1 : 0)),
      materiality: { milestones: bad.map((x) => ({ id: x.id, title: x.title, risk: x.risk, daysLate: x.daysLate, blocked: x.blocked })), downstreamThreatened: threatened, priorityDue: item.due_date, owner: personName(b, item.owner_id) },
      data: { priorityId: item.id },
    });
  }
  return out;
}

export function detectCommercial(b: Business): Observation[] {
  const pc = pipelineCoverage(b.deals, b.today, QUARTERLY_NEW_ARR_TARGET_PENCE);
  const out: Observation[] = [];
  if (pc.coverage !== null && pc.coverage < b.thresholds.pipelineCoverageMin) {
    const stale = staleDeals(b.deals, b.today, b.thresholds.staleUpdateDays).filter((d) => d.kind !== "renewal");
    out.push({
      detector: "commercial.pipeline_coverage", subject: "commercial:pipeline_coverage", domain: "commercial", kind: "risk",
      title: `Next-quarter pipeline coverage ${pc.coverage}x against a ${b.thresholds.pipelineCoverageMin}x minimum`,
      severity: sev(pc.coverage < 2 ? 3 : 2),
      materiality: { coverage: pc.coverage, pipelinePence: pc.pipelinePence, targetPence: pc.targetPence, staleDeals: stale.length },
    });
  }
  return out;
}

export function detectIntegration(b: Business, playbooks: { acquisition_id: string; status: string }[]): Observation[] {
  const out: Observation[] = [];
  for (const a of b.acquisitions.filter((x) => x.status !== "integrated")) {
    const pbs = playbooks.filter((p) => p.acquisition_id === a.id);
    if (!pbs.some((p) => p.status === "approved")) {
      if (!pbs.some((p) => p.status === "draft")) {
        out.push({ detector: "integration.no_plan", subject: `integration:plan:${a.id}`, domain: "integration", kind: "risk",
          title: `${a.name} has no approved integration plan ${a.completion_date ? `${daysBetween(a.completion_date, b.today)} days after completion` : ""}`.trim(),
          severity: 3, materiality: { daysSinceCompletion: a.completion_date ? daysBetween(a.completion_date, b.today) : null }, data: { acquisitionId: a.id } });
      }
      continue;
    }
    const h = integrationHealth(b.integrationItems.filter((i) => i.acquisition_id === a.id), b.today);
    if (h.overdue.length || h.dependencyRisk.length || h.unverified.length) {
      out.push({ detector: "integration.delivery", subject: `integration:delivery:${a.id}`, domain: "integration", kind: "risk",
        title: `${a.name} integration: ${h.overdue.length} overdue, ${h.dependencyRisk.length} at dependency risk, ${h.unverified.length} done but unverified`,
        severity: sev(2 + (h.overdue.length >= 2 ? 1 : 0) + (h.overdue.some((o) => o.daysLate > 14) ? 1 : 0)),
        materiality: { overdue: h.overdue.map((o) => ({ key: o.key, daysLate: o.daysLate })), dependencyRisk: h.dependencyRisk.map((o) => o.key), unverified: h.unverified.map((o) => o.key) },
        data: { acquisitionId: a.id } });
    }
  }
  return out;
}

export function detectMa(b: Business): Observation[] {
  const stale = b.maTargets.filter((t) => !["rejected", "acquired"].includes(t.stage) && t.last_activity_at && daysBetween(t.last_activity_at.slice(0, 10), b.today) > b.thresholds.maStaleDays);
  const offThesis = b.maTargets.filter((t) => !["rejected", "acquired"].includes(t.stage) && /(\bEU\b|europe|\bUS\b)/i.test(t.sector ?? ""));
  if (!stale.length && !offThesis.length) return [];
  return [{ detector: "ma.pipeline_hygiene", subject: "ma:pipeline_hygiene", domain: "ma", kind: "risk",
    title: `Acquisition pipeline: ${stale.length} target${stale.length === 1 ? "" : "s"} with no activity for ${b.thresholds.maStaleDays}+ days, ${offThesis.length} outside the thesis`,
    severity: 2, materiality: { stale: stale.map((t) => t.name), offThesis: offThesis.map((t) => t.name) } }];
}

export async function detectStrategyDrift(b: Business, kpis: { key: string; status: string }[]): Promise<Observation[]> {
  const rank: Record<string, number> = { on_track: 0, at_risk: 1, off_track: 2, not_reported: 2 };
  const planRank: Record<string, number> = { on_track: 0, not_started: 0, at_risk: 1, off_track: 2, done: 0, stopped: 0 };
  return b.plan.filter((i) => i.kpi_key && i.kind !== "outcome").map((i) => ({ i, k: kpis.find((k) => k.key === i.kpi_key) }))
    .filter((x) => x.k && rank[x.k.status] - planRank[x.i.status] >= 1 && x.k.status === "off_track")
    .map(({ i, k }) => ({ detector: "strategy.plan_kpi_drift", subject: `strategy:drift:${i.key ?? i.id}`, domain: "strategy" as const, kind: "deviation" as const,
      title: `"${i.title}" is reported ${i.status.replace("_", " ")} but its KPI is ${k!.status.replace("_", " ")}`,
      severity: 2 as const, materiality: { item: i.title, itemStatus: i.status, kpi: k!.key, kpiStatus: k!.status }, data: { itemId: i.id } }));
}

export function runtimeFailures(failed: { id: string; kind: string; agent: string; last_error: string | null }[]): Observation[] {
  if (!failed.length) return [];
  return [{ detector: "ops.agent_failure", subject: "ops:agent_failures", domain: "ops", kind: "failure",
    title: `${failed.length} agent run${failed.length > 1 ? "s" : ""} failed after retries`, severity: 3,
    materiality: { runs: failed.map((f) => ({ id: f.id, kind: f.kind, agent: f.agent, error: f.last_error?.slice(0, 200) })) } }];
}
