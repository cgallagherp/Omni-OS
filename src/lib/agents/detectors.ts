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
import { MIN_GROUP_OVERDUE, attachCompare, complaintsCompare, funnelCompare, isClaims, leadChannels, overdueConcentration, pageAnalysis, scriptDrift, stageName } from "./claims-analysis";

export interface Observation {
  detector: string;
  subject: string;
  domain: "revenue" | "retention" | "cost" | "execution" | "commercial" | "strategy" | "integration" | "ma" | "ops" | "marketing" | "sales" | "delivery" | "clients";
  kind: "deviation" | "risk" | "opportunity" | "failure";
  title: string;
  severity: 1 | 2 | 3 | 4 | 5;
  materiality: Record<string, unknown>;
  data?: Record<string, unknown>;
}

const sev = (n: number): Observation["severity"] => Math.max(1, Math.min(5, Math.round(n))) as Observation["severity"];
const pounds = (p: number) => `£${Math.round(Math.abs(p) / 100).toLocaleString("en-GB")}`;

export function detectRevenue(b: Business): Observation[] {
  if (b.kind === "claims_services") return []; // ARR detectors belong to the recurring-software model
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
  if (b.kind === "claims_services") return [];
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

/** "Hosting", or for a claims business's media lines the channel's name ("Regional TV marketing"). */
export function costLabel(b: Business, key: string) {
  const ch = key.startsWith("marketing_") ? b.claims.engine?.channels.find((c) => `marketing_${c.key}` === key) : undefined;
  return ch ? `${ch.name} marketing` : `${key[0].toUpperCase()}${key.slice(1).replace("_", " ")}`;
}

export function detectCost(b: Business): Observation[] {
  const ms = monthsBetween(addMonths(b.lastMonth, -2), b.lastMonth);
  return costVariance(b.ledger, b.budgets, ms, (r) => r.category)
    .filter((v) => v.variance >= b.thresholds.costMinVariancePence && (v.variancePct ?? 0) >= b.thresholds.costVariancePct)
    .map((v) => ({
      detector: "cost.category_variance", subject: `cost:category:${v.key}`, domain: "cost" as const, kind: "deviation" as const,
      title: `${costLabel(b, v.key)} cost ${pounds(v.variance)} (${v.variancePct}%) over budget in three months`,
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
  if (b.kind === "claims_services") return [];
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
  if (b.kind === "claims_services") return [];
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

// ---- claims services (Compass-type businesses) ------------------------------------------------------
// Each claims detector is quiet for other business models and for groups below minSample. Thresholds
// come from b.thresholds; changes must also be statistically significant, so noise is not raised.

const pct = (v: number | null | undefined) => `${v}%`;
const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const monthLabel = (m: string) => new Date(m.slice(0, 7) + "-01T00:00:00Z").toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });

/** Lead generation: a paid channel's cost per enquiry rising, and landing pages whose on-site conversion fell. */
export function detectLeadGeneration(b: Business): Observation[] {
  if (!isClaims(b)) return [];
  const t = b.thresholds;
  const out: Observation[] = [];
  const pages = pageAnalysis(b, 2, 3);
  const fallen = pages.pages.filter((p) => p.diagnosis === "conversion_fell" && -(p.rateChangePct ?? 0) >= t.costPerLeadRisePct && -p.formsPerMonthChange >= t.minSample);
  for (const p of fallen) {
    out.push({
      detector: "leadgen.landing_page_conversion", subject: `leads:page:${p.page}`, domain: "marketing", kind: "deviation",
      title: `${p.page} enquiry-form rate fell from ${pct(p.priorFormRatePct)} to ${pct(p.formRatePct)} with traffic ${(p.sessionsChangePct ?? 0) >= 0 ? "steady" : "down " + Math.abs(p.sessionsChangePct ?? 0) + "%"}`,
      severity: sev(-p.formsPerMonthChange >= 250 ? 4 : -p.formsPerMonthChange >= 100 ? 3 : 2),
      materiality: { page: p.page, formRatePct: p.formRatePct, priorFormRatePct: p.priorFormRatePct, rateChangePct: p.rateChangePct, sessionsPerMonth: p.sessionsPerMonth, priorSessionsPerMonth: p.priorSessionsPerMonth, formsPerMonthChange: p.formsPerMonthChange, p: p.p, window: pages.window },
      data: { page: p.page, channels: p.channels },
    });
  }
  const lc = leadChannels(b, 2, 3);
  for (const c of lc.channels.filter((x) => x.paid)) {
    const rise = c.change.costPerEnquiryPct;
    if (rise === null || rise < t.costPerLeadRisePct || c.enquiries < t.minSample || c.priorEnquiries < t.minSample) continue;
    const related = [...fallen.filter((p) => p.channels.includes(c.channel)).map((p) => `leads:page:${p.page}`), `cost:category:marketing_${c.channel}`];
    out.push({
      detector: "leadgen.paid_cost_per_enquiry", subject: `leads:cpe:${c.channel}`, domain: "marketing", kind: "deviation",
      title: `${c.name} cost per enquiry up ${rise}% (${pounds(c.costPerEnquiryPence!)} against ${pounds(c.priorCostPerEnquiryPence!)})`,
      severity: sev(rise >= 2 * t.costPerLeadRisePct ? 4 : rise >= 1.25 * t.costPerLeadRisePct ? 3 : 2),
      materiality: { channel: c.channel, costPerEnquiryPence: c.costPerEnquiryPence, priorCostPerEnquiryPence: c.priorCostPerEnquiryPence, risePct: rise, diagnosis: c.diagnosis, change: c.change, window: lc.window },
      data: { channel: c.channel, diagnosis: c.diagnosis, relatedSubjects: related },
    });
  }
  return out;
}

/** Conversion: enquiry → signed on the mature cohort, script steps with proven lift drifting, and the advocacy attach. */
export function detectConversion(b: Business): Observation[] {
  if (!isClaims(b)) return [];
  const t = b.thresholds;
  const out: Observation[] = [];
  const sd = scriptDrift(b, "first_call", 2);
  if (sd && sd.drifting.length && sd.recent.calls >= t.minSample) {
    const steps = sd.steps.filter((s) => sd.drifting.includes(s.step));
    const worst = Math.max(...steps.map((s) => s.driftPts ?? 0));
    out.push({
      detector: "conversion.script_drift", subject: `sales:script:${sd.script.callType}`, domain: "sales", kind: "deviation",
      title: `${sd.script.name}: ${list(steps.map((s) => `"${s.title}"`))} covered on fewer calls (${steps.map((s) => `${s.baselineCoveragePct}% → ${s.recentCoveragePct}%`).join(", ")}) although ${steps.length > 1 ? "they carry" : "it carries"} proven conversion lift`,
      severity: sev(worst >= 2 * t.scriptStepDriftPts ? 4 : 3),
      materiality: { steps: steps.map((s) => ({ step: s.step, baselineCoveragePct: s.baselineCoveragePct, recentCoveragePct: s.recentCoveragePct, driftPts: s.driftPts, historicalLiftPts: s.historicalLiftPts, p: s.p })), recentCalls: sd.recent.calls, baselineCalls: sd.baseline.calls, thresholdPts: t.scriptStepDriftPts },
      data: { callType: sd.script.callType, steps: sd.drifting },
    });
  }
  const f = funnelCompare(b);
  if (f.changePts !== null && -f.changePts >= t.leadConversionDropPts && f.significant && f.latest.enquiries >= t.minSample) {
    out.push({
      detector: "conversion.enquiry_to_signed", subject: "sales:funnel", domain: "sales", kind: "deviation",
      title: `Enquiry → signed fell to ${pct(f.latest.signedPct)} for the ${monthLabel(f.cohort)} cohort (${pct(f.prior.signedPct)} in the three before)`,
      severity: sev(-f.changePts >= 3 * t.leadConversionDropPts ? 4 : -f.changePts >= 1.5 * t.leadConversionDropPts ? 3 : 2),
      materiality: { cohort: f.cohort, signedPct: f.latest.signedPct, priorSignedPct: f.prior.signedPct, changePts: f.changePts, p: f.p, qualifiedChangePts: f.qualifiedChangePts, closeRateChangePts: f.closeRateChangePts, enquiries: f.latest.enquiries },
      data: { cohort: f.cohort, diagnosis: f.diagnosis, relatedSubjects: sd?.drifting.length ? [`sales:script:${sd.script.callType}`] : [] },
    });
  }
  const a = attachCompare(b, "stage1_report", "advocacy", 45);
  if (a.changePts !== null && -a.changePts >= t.upsellDropPts && a.significant && a.recent.n >= t.minSample) {
    out.push({
      detector: "conversion.advocacy_attach", subject: "sales:attach:stage1_report:advocacy", domain: "sales", kind: "deviation",
      title: `${stageName(b, "stage1_report")} → advocacy attach down to ${pct(a.recent.pct)} for ${monthLabel(a.recentFrom)}–${monthLabel(a.recentTo)} sales (${pct(a.prior.pct)} before)`,
      severity: sev(-a.changePts >= 2 * t.upsellDropPts ? 4 : 3),
      materiality: { attachPct: a.recent.pct, priorAttachPct: a.prior.pct, changePts: a.changePts, n: a.recent.n, p: a.p, withinDays: a.withinDays, from: a.recentFrom, to: a.recentTo },
      data: { base: a.base, next: a.next },
    });
  }
  return out;
}

/** Delivery: open stages past their target, raised when they concentrate in ICB regions or are widespread. */
export function detectDelivery(b: Business): Observation[] {
  if (!isClaims(b)) return [];
  const t = b.thresholds;
  return overdueConcentration(b).flatMap((s): Observation[] => {
    const broad = (s.overduePct ?? 0) >= t.stageOverdueSharePct && s.overdue >= 2 * MIN_GROUP_OVERDUE;
    const conc = s.overdue >= 2 * MIN_GROUP_OVERDUE && s.concentratedRegions.length > 0 && s.concentratedOverdue * 2 >= s.overdue
      && s.byRegion.filter((g) => s.concentratedRegions.includes(g.group)).every((g) => (g.p ?? 1) < 0.01);
    if (!broad && !conc) return [];
    return [{
      detector: "delivery.stage_overdue", subject: `delivery:overdue:${s.stage}`, domain: "delivery", kind: "risk",
      title: conc
        ? `${s.name}: ${s.concentratedOverdue} of ${s.overdue} stages past their ${s.targetDays}-day target are in ${list(s.concentratedRegions)}`
        : `${s.name}: ${s.overdue} of ${s.open} open stages (${pct(s.overduePct)}) are past their ${s.targetDays}-day target`,
      severity: sev(s.overdue >= 25 ? 4 : 3),
      materiality: { stage: s.stage, open: s.open, overdue: s.overdue, overduePct: s.overduePct, concentratedOverdue: s.concentratedOverdue, regions: s.byRegion.filter((g) => s.concentratedRegions.includes(g.group)).map((g) => ({ region: g.group, open: g.open, overdue: g.overdue, overduePct: g.overduePct, restOverduePct: g.restOverduePct, p: g.p })), waiting: s.overdueWaiting, thresholdPct: t.stageOverdueSharePct },
      data: { stage: s.stage, regions: s.concentratedRegions },
    }];
  });
}

/** Client outcomes: complaints per 100 active cases above threshold and significantly up, linked to delays where the data shows it. */
export function detectOutcomes(b: Business): Observation[] {
  if (!isClaims(b)) return [];
  const t = b.thresholds;
  const c = complaintsCompare(b, 2, 6);
  // complaints are small counts checked every cycle: a rise must hold at the 1% level
  if (c.recent.per100 === null || c.latest.per100 === null || c.recent.per100 < t.complaintsPer100Cases || c.latest.per100 < t.complaintsPer100Cases || (c.p ?? 1) >= 0.01 || (c.ratio ?? 0) < 1.25) return [];
  return [{
    detector: "outcomes.complaints", subject: "clients:complaints", domain: "clients", kind: "deviation",
    title: `Complaints at ${c.recent.per100} per 100 active cases over the last two months (${c.prior.per100} before; threshold ${t.complaintsPer100Cases})${c.delayLinked.recent ? `; ${c.delayLinked.recent} of ${c.recent.complaints} on cases with a delayed stage` : ""}`,
    severity: sev((c.ratio ?? 0) >= 2.5 ? 4 : 3),
    materiality: { per100: c.recent.per100, priorPer100: c.prior.per100, latestPer100: c.latest.per100, ratio: c.ratio, p: c.p, complaints: c.recent.complaints, threshold: t.complaintsPer100Cases, delayLinked: c.delayLinked, delayLinkedByRegion: c.delayLinkedByRegion.slice(0, 3) },
    data: { regions: c.delayLinkedByRegion.slice(0, 2).map((r) => r.region) },
  }];
}

/** Every detector that applies to this business model (the monitor step runs these). */
export async function detectAll(b: Business, extra: { playbooks: { acquisition_id: string; status: string }[]; kpis: { key: string; status: string }[]; failed: { id: string; kind: string; agent: string; last_error: string | null }[] }): Promise<Observation[]> {
  const model = b.kind === "claims_services"
    ? [...detectLeadGeneration(b), ...detectConversion(b), ...detectDelivery(b), ...detectOutcomes(b), ...detectCost(b), ...detectExecution(b)]
    // recurring software: the original order, which triage relies on for ties
    : [...detectRevenue(b), ...detectRetention(b), ...detectCost(b), ...detectExecution(b), ...detectCommercial(b), ...detectIntegration(b, extra.playbooks)];
  return [...model, ...detectMa(b), ...(await detectStrategyDrift(b, extra.kpis)), ...runtimeFailures(extra.failed)];
}
