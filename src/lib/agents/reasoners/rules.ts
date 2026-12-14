// Rule-based reasoner. Every judgment here is a transparent rule over deterministic evidence.
// It is the offline/test reasoner and the fallback when no model is configured; decisions it
// makes are labelled "rules" in the ledger. The Claude reasoner implements the same contract.
import type { z } from "zod";
import type { AgentKey } from "../../config/schema";
import type { Business } from "../../data/business";
import { segmentOf } from "../../data/business";
import { addMonths } from "../../metrics/revenue";
import { draftPlaybookFromPassages, type Passage } from "../playbook";
import type {
  ActionOut, DecideInput, DecisionOut, InvestigateInput, InvestigationOut, Reasoner, ReflectInput, ReflectOut,
  ReviewDecision, ReviewInput, ToolCaller, TriageDecision, TriageInput,
} from "../types";
import type { FindingOut } from "../types";
import { CLAIMS_COMMISSION, decideClaims, investigateClaims } from "./rules-claims";

const pounds = (n: number) => `£${Math.round(Math.abs(n)).toLocaleString("en-GB")}`;
const addDays = (d: string, n: number) => new Date(new Date(d).getTime() + n * 86_400_000).toISOString().slice(0, 10);
type Out = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const COMMISSION: Record<string, { agent: AgentKey; question: (o: Out) => string }[]> = {
  revenue: [{ agent: "revenue", question: (o) => `Explain the ARR decline in ${o.data?.segment ?? o.data?.product}: which movements, customers and products drive it, and is it concentrated at renewal?` }],
  retention: [{ agent: "retention", question: () => "Which renewals are at high risk, what support and usage signals drive the risk, and what internal actions would reduce it?" }],
  cost: [{ agent: "cost", question: (o) => `Explain the ${o.data?.category} overspend against budget: which cost centres, suppliers and new commitments drive it, and what can be removed?` }],
  execution: [{ agent: "execution", question: () => "Which milestones are late or blocked, what is blocking them, who owns the blockers, and what downstream commitments are threatened?" }],
  commercial: [{ agent: "commercial", question: () => "Why is next-quarter pipeline coverage below the minimum, which deals have stalled, and where is the cross-sell whitespace?" }],
  strategy: [{ agent: "ceo", question: () => "Where does reported Flight Plan status diverge from KPI performance, and what does that mean for the plan?" }],
  integration: [{ agent: "integration", question: (o) => o.detector === "integration.no_plan" ? "Build a draft integration playbook from the acquisition documents and management objectives, citing the documents for every item." : "Which integration items are overdue or at dependency risk, who owns them, and what is needed to recover?" }],
  ma: [{ agent: "ma", question: () => "Which targets have stalled or fall outside the agreed thesis, and what should happen to each?" }],
  ops: [],
  ...CLAIMS_COMMISSION,
};

function personBy(b: Business, re: RegExp) {
  return b.people.find((p) => re.test(p.title ?? "")) ?? b.people.find((p) => p.is_management)!;
}

export class RulesReasoner implements Reasoner {
  kind = "rules" as const;

  // ---------------------------------------------------------------------------------------- triage
  async triage(i: TriageInput) {
    const decisions: TriageDecision["decisions"] = [];
    let openCount = i.open.length;
    // segment-level observations first, so narrower views of the same cause can attach to them
    const breadth = (d: string) => (d.endsWith("segment_decline") ? 0 : d.endsWith("product_decline") ? 1 : 0);
    // an observation that names related subjects (another view of the same cause) is triaged after the rest, so it can attach to them
    const related = (o: Out) => ((o.data?.relatedSubjects as string[] | undefined) ?? []);
    const sorted = [...i.observations].sort((a, c) => Number(related(a).length > 0) - Number(related(c).length > 0) || c.severity - a.severity || breadth(a.detector) - breadth(c.detector));
    const opened: TriageInput["open"] = [];
    const enabled = new Set(i.specialists.filter((s) => s.enabled).map((s) => s.key));
    for (const o of sorted) {
      const adj = i.detectorStats[o.detector]?.severity_adjustment ?? 0;
      const eff = o.severity + adj;
      const same = i.open.find((x) => x.subject === o.subject);
      if (same) { decisions.push({ observationId: o.id, disposition: "attach", investigationId: same.id, reason: "Already under investigation; attached as new evidence.", commission: [] }); continue; }
      // the same root cause seen from another angle: a product decline mostly explained by a segment already under investigation
      if (o.detector === "revenue.product_decline") {
        const related = this.relatedSegment(i.b, o, [...i.open, ...opened]);
        if (related) { decisions.push({ observationId: o.id, disposition: "attach", investigationId: related.inv.id, reason: `${related.share}% of this product's decline comes from ${related.segment} customers already under investigation — same root cause, not a separate case.`, commission: [] }); continue; }
      }
      const rel = [...i.open, ...opened].find((x) => related(o).includes(x.subject));
      if (rel) { decisions.push({ observationId: o.id, disposition: "attach", investigationId: rel.id, reason: `Another view of "${rel.title}", already under investigation — same root cause, not a separate case.`, commission: [] }); continue; }
      const prior = i.recentlyResolved.find((x) => x.subject === o.subject);
      if (prior && !this.worsened(o, prior)) {
        decisions.push({ observationId: o.id, disposition: "ignore", reason: `Residual of "${prior.title}", resolved ${prior.resolved_at.slice(0, 10)}: the trailing window still shows it, but there is no new deterioration since resolution.`, commission: [] }); continue;
      }
      if (prior && (prior.status === "escalated" || eff >= 3)) {
        decisions.push({ observationId: o.id, disposition: "reopen", investigationId: prior.id, reason: `Resolved on ${prior.resolved_at.slice(0, 10)} but the condition has returned at severity ${eff}; reopening rather than starting afresh.`, commission: this.commission(o, enabled) });
        openCount++; continue;
      }
      if (o.kind === "failure") { decisions.push({ observationId: o.id, disposition: "open", reason: "Agent runs are failing; the operating system itself needs attention.", title: o.title, commission: [] }); openCount++; continue; }
      if (eff >= 3 || (eff >= 2 && openCount < i.capacity)) {
        const commission = this.commission(o, enabled);
        if (!commission.length && o.domain !== "ops") {
          decisions.push({ observationId: o.id, disposition: "ignore", reason: `No enabled specialist covers ${o.domain}; recorded for management visibility only.`, commission: [] }); continue;
        }
        opened.push({ id: `new:${o.id}`, subject: o.subject, title: o.title, status: "triaged", severity: o.severity, domain: o.domain });
        decisions.push({ observationId: o.id, disposition: "open", reason: eff >= 3 ? `Material (severity ${eff}${adj ? `, adjusted ${adj > 0 ? "+" : ""}${adj} from past results` : ""}).` : `Moderate (severity ${eff}) and capacity is available (${openCount}/${i.capacity} open).`, title: o.title, commission });
        openCount++;
      } else {
        decisions.push({ observationId: o.id, disposition: "ignore", reason: eff < 2 ? `Below materiality (severity ${eff}).` : `Moderate (severity ${eff}) but ${openCount} investigations already open; will be reconsidered next cycle.`, commission: [] });
      }
    }
    return { out: { decisions } };
  }

  /** A resolved case reopens only on new evidence: higher severity, or its key measure worse than when it was resolved. */
  private worsened(o: Out, prior: TriageInput["recentlyResolved"][number]) {
    if (prior.status === "escalated") return true;
    if (o.severity > prior.severity) return true;
    const base = { ...(prior.baseline ?? {}), ...((prior.baseline?.latest as Out) ?? {}) } as Out;
    for (const k of ["latestPence", "arrPence", "variancePence", "coverage", "customers"]) {
      const now = o.materiality?.[k], then = base[k];
      if (typeof now !== "number" || typeof then !== "number") continue;
      const worse = k === "latestPence" || k === "coverage" ? now < then * 0.98 : now > then * 1.1;
      return worse;
    }
    return false;
  }

  private commission(o: Out, enabled: Set<AgentKey>) {
    const extra = o.domain === "cost" && String(o.data?.category ?? "").startsWith("marketing_")
      ? [{ agent: "leadgen" as AgentKey, question: () => `What did the extra ${String(o.data.category).slice(10).replace(/_/g, " ")} spend deliver in traffic and enquiries, by campaign?` }] : [];
    return [...(COMMISSION[o.domain] ?? []), ...extra].filter((c) => enabled.has(c.agent)).map((c) => ({ agent: c.agent, question: c.question(o) }));
  }

  private relatedSegment(b: Business, o: Out, open: TriageInput["open"]) {
    const product = o.data?.product as string;
    const seg = segmentOf(b);
    const from = addMonths(b.lastMonth, -3);
    const delta = new Map<string, number>();
    for (const r of b.arr) if (r.product_key === product && (r.month === from || r.month === b.lastMonth)) {
      const s = seg(r.customer_id);
      delta.set(s, (delta.get(s) ?? 0) + (r.month === b.lastMonth ? r.arr_pence : -r.arr_pence));
    }
    const total = [...delta.values()].filter((v) => v < 0).reduce((s, v) => s + v, 0);
    for (const inv of open.filter((x) => x.subject.startsWith("arr:segment:"))) {
      const s = inv.subject.split(":")[2];
      const share = total < 0 ? Math.round(((delta.get(s) ?? 0) / total) * 100) : 0;
      if (share >= 60) return { inv, segment: s, share };
    }
    return null;
  }

  // ----------------------------------------------------------------------------------- investigate
  async investigate(i: InvestigateInput, t: ToolCaller) {
    const o = (i.observation ?? {}) as Out;
    const f: z.input<typeof FindingOut>[] = [];
    const requests: InvestigationOut["requests"] = [];
    let summary = "";
    let playbook: unknown;
    const segName = (k: string) => i.b.company.business_model.segments.find((s) => s.key === k)?.name ?? k;
    const prodName = (k: string) => i.b.products.find((p) => p.key === k)?.name ?? k;
    switch (i.agent.key) {
      case "revenue": {
        const segment = o.data?.segment as string | undefined;
        const br = await t.call("arr_bridge", { months: 3, segment });
        const dc = await t.call("declining_customers", { months: 3, segment, limit: 10 });
        const tr = await t.call("arr_trend", { by: "product", segment });
        const rt = await t.call("retention_12m", { segment });
        const B = br.output as Out, D = dc.output as Out, T = tr.output as Out, R = rt.output as Out;
        const mv = B.movements;
        f.push({ kind: "confirmed", statement: `${segment ? segName(segment) : "Total"} ARR fell from ${pounds(B.opening)} to ${pounds(B.closing)} between ${B.from.slice(0, 7)} and ${B.to.slice(0, 7)}: contraction ${pounds(mv.contraction)}, churn ${pounds(mv.churn)}, expansion ${pounds(mv.expansion)}, new ${pounds(mv.new)}. The bridge ${B.reconciles ? "reconciles" : "does not reconcile"}.`,
          evidenceIds: [br.evidenceId], figures: [{ label: "Opening", evidenceId: br.evidenceId, path: "opening" }, { label: "Closing", evidenceId: br.evidenceId, path: "closing" }, { label: "Contraction", evidenceId: br.evidenceId, path: "movements.contraction" }, { label: "Churn", evidenceId: br.evidenceId, path: "movements.churn" }], confidence: "high" });
        const worst = [...T.series].sort((a: Out, c: Out) => a.change3m - c.change3m)[0];
        if (worst && worst.change3m < 0) f.push({ kind: "confirmed", statement: `The decline is concentrated in ${prodName(worst.key)}: ${pounds(worst.change3m)} (${worst.change3mPct}%) over three months.`, evidenceIds: [tr.evidenceId], figures: [{ label: `${prodName(worst.key)} 3-month change`, evidenceId: tr.evidenceId, path: `series[${T.series.indexOf(worst)}].change3m` }], confidence: "high" });
        const cust = D.customers as Out[];
        const atAnniv = cust.filter((c) => c.changeAtContractAnniversary || c.churned);
        f.push({ kind: atAnniv.length >= Math.ceil(cust.length / 2) ? "confirmed" : "hypothesis",
          statement: `${atAnniv.length} of ${cust.length} declining customers reduced or cancelled at their contract anniversary, so the decline is happening at renewal rather than mid-term: ${cust.slice(0, 5).map((c) => `${c.customer} (${pounds(c.change)})`).join(", ")}.`,
          evidenceIds: [dc.evidenceId], figures: [{ label: "Total decline among declining customers", evidenceId: dc.evidenceId, path: "totalDecline" }], confidence: "medium" });
        f.push({ kind: "confirmed", statement: `12-month ${segment ? segName(segment) : ""} NRR is ${R.nrr}% and GRR ${R.grr}% on a cohort of ${R.cohortCustomers} customers.`, evidenceIds: [rt.evidenceId], figures: [{ label: "NRR", evidenceId: rt.evidenceId, path: "nrr" }, { label: "GRR", evidenceId: rt.evidenceId, path: "grr" }], confidence: "high" });
        f.push({ kind: "missing", statement: "Customers' reasons for reducing scope are not recorded in any connected system (no loss or downgrade reasons in the CRM), so the cause behind the renewals cannot be confirmed from data.", evidenceIds: [dc.evidenceId], confidence: "high" });
        if (atAnniv.length && segment) requests.push({ agent: "retention", question: `Which ${segName(segment)} customers renew in the next 120 days, and do any show the same early-warning signals as those that cut scope?`, reason: "Reductions are happening at renewal; the next renewals in the segment are where an intervention can still work." });
        summary = `${segment ? segName(segment) : "ARR"} decline is driven by contraction and churn at renewal, concentrated in ${worst ? prodName(worst.key) : "one product"}.`;
        break;
      }
      case "retention": {
        const segment = /in the next 120 days/.test(i.commission.question) ? i.b.company.business_model.segments.find((s) => i.commission.question.includes(s.name))?.key : undefined;
        const rl = await t.call("renewal_risk_list", { withinDays: i.b.thresholds.renewalWindowDays, minScore: segment ? 0 : i.b.thresholds.renewalRiskScore, segment });
        const L = rl.output as Out;
        const list = (L.customers as Out[]).filter((c) => !segment || c.score >= 25).slice(0, 8);
        if (!list.length) {
          f.push({ kind: "confirmed", statement: `No ${segment ? segName(segment) + " " : ""}customers renewing in the next ${i.b.thresholds.renewalWindowDays} days show elevated renewal risk on current usage and support data.`, evidenceIds: [rl.evidenceId], confidence: "medium" });
          summary = "No elevated renewal risk found in scope."; break;
        }
        const ids = list.map((c) => c.customerId);
        const tk = await t.call("ticket_breakdown", { customerIds: ids });
        const us = await t.call("usage_trend", { customerIds: ids });
        const high = list.filter((c) => c.score >= i.b.thresholds.renewalRiskScore);
        f.push({ kind: "confirmed", statement: `${high.length} customer${high.length === 1 ? "" : "s"} renewing within ${i.b.thresholds.renewalWindowDays} days score at or above the risk threshold of ${L.threshold}, together holding ${pounds(high.reduce((s, c) => s + c.arr, 0))} ARR: ${high.map((c) => `${c.customer} (score ${c.score}, renews ${c.renewalDate})`).join("; ")}.`,
          evidenceIds: [rl.evidenceId], figures: [{ label: "ARR at high risk", evidenceId: rl.evidenceId, path: "arrAtRisk" }], confidence: "high" });
        const usageDrop = list.filter((c) => (c.signals.usageChangePct ?? 0) <= -30);
        if (usageDrop.length) f.push({ kind: "confirmed", statement: `Active users fell by 30% or more against the prior quarter at ${usageDrop.length} of these accounts (largest: ${usageDrop.sort((a, c) => a.signals.usageChangePct - c.signals.usageChangePct)[0].customer}, ${usageDrop[0].signals.usageChangePct}%).`, evidenceIds: [rl.evidenceId, us.evidenceId], confidence: "high" });
        const tix = (tk.output as Out).customers as Out[];
        const rising = tix.filter((c) => c.recentSevere > c.priorSevere);
        if (rising.length) f.push({ kind: "confirmed", statement: `Severe (P1/P2) support tickets rose in the last 90 days at ${rising.length} accounts; ${tix.reduce((s, c) => s + c.escalations, 0)} escalation(s) and ${tix.reduce((s, c) => s + c.openNow, 0)} ticket(s) still open.`, evidenceIds: [tk.evidenceId], confidence: "high" });
        if (rising.length && usageDrop.length) f.push({ kind: "hypothesis", statement: "Unresolved service problems (data synchronisation failures and performance) are driving disengagement ahead of renewal; usage fell after severe tickets began.", evidenceIds: [tk.evidenceId, us.evidenceId], confidence: "medium" });
        f.push({ kind: "missing", statement: "Customer-side context (budget pressure, re-procurement plans, sponsor changes) is not in any connected system; account owners need to confirm it.", evidenceIds: [rl.evidenceId], confidence: "high" });
        summary = `${high.length} renewals at high risk; usage decline and rising severe tickets are the common signals.`;
        break;
      }
      case "cost": {
        const category = (o.data?.category as string) ?? "hosting";
        const cv = await t.call("cost_variance", { months: 3, by: "centre_category", category });
        const sc = await t.call("supplier_change", { category });
        const nl = await t.call("new_spend_lines", { category });
        const C = cv.output as Out, S = sc.output as Out, N = nl.output as Out;
        const top = (C.rows as Out[])[0];
        f.push({ kind: "confirmed", statement: `${category[0].toUpperCase()}${category.slice(1).replace("_", " ")} cost was ${pounds(top.actual)} against a budget of ${pounds(top.budget)} over three months in ${top.key} (${top.variancePct}% over).`, evidenceIds: [cv.evidenceId], figures: [{ label: "Variance", evidenceId: cv.evidenceId, path: "rows[0].variance" }], confidence: "high" });
        if ((N.lines as Out[]).length) {
          f.push({ kind: "confirmed", statement: `${(N.lines as Out[]).length} spend lines appeared that did not exist six months ago, totalling ${pounds(N.total)} over three months: ${(N.lines as Out[]).map((l) => `${l.supplier} — ${l.description} (${pounds(l.monthly)}/month)`).join("; ")}.`, evidenceIds: [nl.evidenceId], figures: [{ label: "New spend (3 months)", evidenceId: nl.evidenceId, path: "total" }], confidence: "high" });
          if ((N.lines as Out[]).some((l) => /duplicate|retired|second|not decommissioned/i.test(l.description ?? ""))) f.push({ kind: "hypothesis", statement: "The new lines are environments kept running after acquisitions (duplicates of shared services, retired product lines and a second disaster-recovery site) rather than growth in demand.", evidenceIds: [nl.evidenceId], confidence: "medium" });
          if ((N.lines as Out[]).some((l) => /migration/i.test(l.description ?? ""))) requests.push({ agent: "execution", question: "Is the delay to the billing migration extending contractor spend, and when will the migration finish?", reason: "New contractor lines are labelled as the billing-migration extension." });
        }
        const sup = (S.suppliers as Out[])[0];
        if (sup) f.push({ kind: "confirmed", statement: `${sup.supplier} spend moved from ${pounds(sup.monthlyBefore)} to ${pounds(sup.monthlyAfter)} a month.`, evidenceIds: [sc.evidenceId], confidence: "high" });
        f.push({ kind: "missing", statement: "Contract terms (notice periods, minimum commitments) for the suppliers involved are not in a connected system.", evidenceIds: [sc.evidenceId], confidence: "high" });
        summary = `${category} overspend is mostly new spend lines, not price increases on existing services.`;
        break;
      }
      case "execution": {
        const mh = await t.call("milestone_health", { onlyAtRisk: true });
        const H = mh.output as Out;
        const pid = o.data?.priorityId as string | undefined;
        const ms = (H.milestones as Out[]).filter((m) => !pid || m.priorityId === pid);
        for (const m of ms.slice(0, 4)) {
          const d = await t.call("milestone_detail", { milestoneId: m.id });
          const D = d.output as Out;
          if (m.risk === "blocked") f.push({ kind: "confirmed", statement: `"${m.title}" (owner ${m.owner}) is blocked: ${m.blocker ?? "no reason recorded"}. Last update ${D.lastUpdate ?? "never"}${m.daysLate ? `; ${m.daysLate} days past its due date of ${m.due}` : ""}.`, evidenceIds: [mh.evidenceId, d.evidenceId], confidence: "high" });
          else if (m.risk === "late") f.push({ kind: "confirmed", statement: `"${m.title}" (owner ${m.owner}) is ${m.daysLate} days late at ${m.progress}% complete${m.blockedBy.length ? `, and depends on "${m.blockedBy[0].title}" which is ${m.blockedBy[0].status}` : ""}.`, evidenceIds: [mh.evidenceId, d.evidenceId], confidence: "high" });
          else if (m.risk === "dependency_risk") f.push({ kind: "confirmed", statement: `"${m.title}" (due ${m.due}) depends on unfinished work: ${m.blockedBy.map((x: Out) => `"${x.title}" (${x.status})`).join(", ")}.`, evidenceIds: [mh.evidenceId], confidence: "high" });
          if (D.replies?.length) f.push({ kind: "confirmed", statement: `Owner replied: "${String(D.replies[D.replies.length - 1].reply).slice(0, 300)}"`, evidenceIds: [d.evidenceId], confidence: "high" });
        }
        const downstream = ms.flatMap((m) => m.downstream);
        if (downstream.length) f.push({ kind: "hypothesis", statement: `Unless the blocker is cleared, dependent commitments slip too: ${downstream.map((x: Out) => `"${x.title}" (due ${x.due_date})`).join(", ")}${ms[0]?.priorityDue ? `, putting the priority due ${ms[0].priorityDue} at risk` : ""}.`, evidenceIds: [mh.evidenceId], confidence: "medium" });
        if (!ms.some((m) => m.risk === "blocked" && false)) f.push({ kind: "missing", statement: "No committed date for removing the blocker is recorded.", evidenceIds: [mh.evidenceId], confidence: "high" });
        if (!f.length) f.push({ kind: "confirmed", statement: "No milestones in this priority are currently late or blocked.", evidenceIds: [mh.evidenceId], confidence: "high" });
        summary = `${ms.length} milestone(s) at risk; ${ms.filter((m) => m.risk === "blocked").length} blocked.`;
        break;
      }
      case "commercial": {
        const pc = await t.call("pipeline_coverage", {});
        const sd = await t.call("stale_deals", { kind: "any" });
        const ws = await t.call("cross_sell_whitespace", { product: "asset_management", segment: "local_authority" });
        const P = pc.output as Out, S = sd.output as Out, W = ws.output as Out;
        f.push({ kind: "confirmed", statement: `Open new and cross-sell pipeline closing in 90 days is ${pounds(P.pipeline)} across ${P.openDeals} deals, ${P.coverage}x the quarterly target of ${pounds(P.target)} (minimum ${P.minimum}x).`, evidenceIds: [pc.evidenceId], figures: [{ label: "Coverage", evidenceId: pc.evidenceId, path: "coverage" }], confidence: "high" });
        const stale = (S.deals as Out[]).filter((d) => d.kind !== "renewal");
        if (stale.length) f.push({ kind: "confirmed", statement: `${stale.length} open deals worth ${pounds(stale.reduce((s, d) => s + d.amount, 0))} have had no activity for more than ${S.staleDays} days.`, evidenceIds: [sd.evidenceId], confidence: "high" });
        f.push({ kind: "confirmed", statement: `${W.count} local-authority customers do not yet buy Asset Management; the ten largest hold ${pounds((W.customers as Out[]).slice(0, 10).reduce((s, c) => s + c.arr, 0))} ARR.`, evidenceIds: [ws.evidenceId], confidence: "high" });
        summary = "Pipeline is thin and partly stale; cross-sell whitespace is large.";
        break;
      }
      case "ceo": {
        const dr = await t.call("plan_vs_kpi_drift", {});
        for (const d of ((dr.output as Out).drift as Out[])) f.push({ kind: "confirmed", statement: `"${d.item}" (owner ${d.owner}) is reported ${String(d.itemStatus).replace("_", " ")} while its KPI ${d.kpiName} is ${String(d.kpiStatus).replace("_", " ")}.`, evidenceIds: [dr.evidenceId], confidence: "high" });
        if (!f.length) f.push({ kind: "confirmed", statement: "Reported plan status is consistent with KPI performance.", evidenceIds: [dr.evidenceId], confidence: "high" });
        summary = "Plan status and KPI performance compared.";
        break;
      }
      case "integration": {
        const acqId = o.data?.acquisitionId as string;
        if (o.detector === "integration.no_plan" || /playbook/i.test(i.commission.question)) {
          const docs = await t.call("acquisition_documents", { acquisitionId: acqId });
          const passages = ((docs.output as Out).passages as Out[]).map((p) => ({ passage_id: p.passage_id, title: p.title, heading: p.heading, text: p.text })) as Passage[];
          const acq = i.b.acquisitions.find((a) => a.id === acqId)!;
          playbook = draftPlaybookFromPassages(passages, i.b.people, acq.completion_date ?? i.b.today);
          const pb = playbook as Out;
          f.push({ kind: "confirmed", statement: `Drafted an integration playbook from ${new Set(passages.map((p) => p.title)).size} documents: ${pb.items.length} items in ${pb.workstreams.length} workstreams, each citing the passage it comes from; ${pb.items.filter((x: Out) => x.human_only).length} items are human-only.`, evidenceIds: [docs.evidenceId], confidence: "high" });
          const noOwner = pb.items.filter((x: Out) => !x.owner_id);
          if (noOwner.length) f.push({ kind: "missing", statement: `No owner could be matched for: ${noOwner.map((x: Out) => x.title).join("; ")}.`, evidenceIds: [docs.evidenceId], confidence: "high" });
          for (const r of pb.risks ?? []) f.push({ kind: "confirmed", statement: r.risk, evidenceIds: [docs.evidenceId], confidence: "high" });
          summary = "Draft integration playbook ready for management approval.";
        } else {
          const st = await t.call("integration_status", { acquisitionId: acqId });
          const S = st.output as Out;
          for (const x of S.overdue as Out[]) f.push({ kind: "confirmed", statement: `"${x.title}" (owner ${x.owner}) is ${x.daysLate} days overdue${x.humanOnly ? " and is human-only work" : ""}.`, evidenceIds: [st.evidenceId], confidence: "high" });
          for (const x of S.dependencyRisk as Out[]) f.push({ kind: "confirmed", statement: `"${x.title}" depends on unfinished or late work.`, evidenceIds: [st.evidenceId], confidence: "high" });
          for (const x of S.unverified as Out[]) f.push({ kind: "confirmed", statement: `"${x.title}" is marked done but its completion criteria are not verified, so it does not count as complete.`, evidenceIds: [st.evidenceId], confidence: "high" });
          if (!f.length) f.push({ kind: "confirmed", statement: "Integration delivery is on plan.", evidenceIds: [st.evidenceId], confidence: "high" });
          summary = `${(S.overdue as Out[]).length} integration items overdue.`;
        }
        break;
      }
      case "ma": {
        const pl = await t.call("ma_pipeline", {});
        const P = pl.output as Out;
        for (const x of P.targets as Out[]) {
          if (!x.fit.geography || !x.fit.sector) f.push({ kind: "confirmed", statement: `${x.name} (${x.sector}) is outside the agreed thesis and is still in "${x.stage}".`, evidenceIds: [pl.evidenceId], confidence: "high" });
          else if (x.daysSinceActivity > P.staleDays && !["rejected", "acquired"].includes(x.stage)) f.push({ kind: "confirmed", statement: `${x.name} has had no recorded activity for ${x.daysSinceActivity} days at stage "${x.stage}"; revenue is ${x.revenue === "unknown" ? "unknown (not estimated)" : pounds(x.revenue)}.`, evidenceIds: [pl.evidenceId], confidence: "high" });
        }
        if (!f.length) f.push({ kind: "confirmed", statement: "Pipeline is current and aligned with the thesis.", evidenceIds: [pl.evidenceId], confidence: "high" });
        summary = "Acquisition pipeline reviewed against the thesis.";
        break;
      }
      default: {
        const claims = await investigateClaims(i, t);
        if (claims) return { out: claims };
        f.push({ kind: "missing", statement: `No investigation routine for ${i.agent.key}.`, evidenceIds: [], confidence: "low" });
        summary = "Nothing investigated.";
      }
    }
    return { out: { summary, findings: f, requests, playbook } };
  }

  // ----------------------------------------------------------------------------------------- review
  async review(i: ReviewInput) {
    const reviews: ReviewDecision["reviews"] = [];
    const recommission: ReviewDecision["recommission"] = [];
    for (const f of i.findings) {
      if (!f.grounded && f.kind === "confirmed") reviews.push({ findingId: f.id, review: "rejected", note: `Not grounded: ${f.groundingNote}` });
      else if (f.kind === "hypothesis" && f.evidenceIds.length === 0) {
        if (i.round < 2) { reviews.push({ findingId: f.id, review: "challenged", note: "A hypothesis with no evidence. Provide evidence or withdraw it." }); recommission.push({ agent: f.agent as AgentKey, question: "Support or withdraw this hypothesis with evidence.", challenge: f.statement }); }
        else reviews.push({ findingId: f.id, review: "rejected", note: "Still unsupported after challenge." });
      } else if (!f.grounded) reviews.push({ findingId: f.id, review: "challenged", note: f.groundingNote ?? "Grounding problem" });
      else reviews.push({ findingId: f.id, review: "accepted", note: f.kind === "hypothesis" ? "Accepted as a working hypothesis; interventions must test it." : f.kind === "missing" ? "Accepted: the gap becomes an action." : "Supported by the cited evidence." });
    }
    for (const r of i.requests) {
      if (i.enabledSpecialists.includes(r.agent) && !i.commissionedAgents.includes(r.agent) && r.agent !== r.from) {
        recommission.push({ agent: r.agent, question: r.question, challenge: `Requested by the ${r.from} agent: ${r.reason}` });
      }
    }
    const accepted = reviews.filter((r) => r.review === "accepted").length;
    return { out: { reviews, recommission, conclusion: `${accepted} of ${i.findings.length} findings accepted${recommission.length ? `; ${recommission.length} further commission(s)` : ""}.` } };
  }

  // ----------------------------------------------------------------------------------------- decide
  async decide(i: DecideInput) {
    const b = i.b;
    const ev = (tool: string) => i.evidence.filter((e) => e.tool === tool).map((e) => ({ id: e.id, o: e.output as Out }));
    const first = (tool: string) => ev(tool)[0];
    const due = (n: number) => addDays(b.today, n);
    const cro = personBy(b, /revenue|sales/i), cs = personBy(b, /customer success/i), cto = personBy(b, /technology/i), cfo = personBy(b, /financial officer/i);
    const coo = personBy(b, /operating officer/i), ceo = personBy(b, /executive officer/i), plat = personBy(b, /platform|engineering/i), proc = personBy(b, /procurement/i);
    const intg = personBy(b, /integration/i), corp = personBy(b, /corporate development|m&a/i), fc = personBy(b, /controller|finance/i);
    const ivs: DecisionOut["interventions"] = [];
    const act = (category: ActionOut["category"], summary: string, payload: Record<string, unknown>, rationale: string, evidenceIds: string[], fromAgent: AgentKey = "principal"): ActionOut => ({ category, summary, payload, rationale, evidenceIds, fromAgent });
    const reopenNote = i.investigation.reopenCount ? ` (reopened ${i.investigation.reopenCount}×: previous interventions ${i.previousOutcomes.map((p) => `"${p.intervention}" → ${p.verdict}`).join(", ")})` : "";
    const subj = i.investigation.subject;

    const claims = decideClaims(i);
    if (claims) {
      ivs.push(...claims);
    } else if (subj.startsWith("arr:segment:") || subj.startsWith("arr:product:")) {
      const dc = first("declining_customers"), br = first("arr_bridge");
      const seg = subj.startsWith("arr:segment:") ? subj.split(":")[2] : null;
      const segLabel = seg ? b.company.business_model.segments.find((s) => s.key === seg)?.name ?? seg : b.products.find((p) => p.key === subj.split(":")[2])?.name ?? subj.split(":")[2];
      const custs = (dc?.o.customers ?? []) as Out[];
      const owner = b.people.find((p) => p.id === custs[0]?.accountOwnerId) ?? cro;
      const baseline = seg ? b.arr.filter((r) => r.month === b.lastMonth && b.customers.find((c) => c.id === r.customer_id)?.segment === seg).reduce((s, r) => s + r.arr_pence, 0) : null;
      ivs.push({
        title: `Find out why ${segLabel} customers are cutting scope at renewal`, rationale: `ARR loss is happening at renewal and the reasons are not recorded anywhere${reopenNote}.`, ownerId: owner.id, priority: 2,
        expectedOutcome: { spec: seg ? { measure: "arr_segment", segment: seg } : { measure: "arr_product", product: subj.split(":")[2] }, description: `${segLabel} ARR stops falling (no further net decline) within two months`, direction: "at_least", baseline, target: baseline ?? 0, byDays: 60 },
        actions: [
          act("internal_task", `Renewal-loss interviews with ${custs.length} ${segLabel} customers`, { title: `Renewal-loss review: ${segLabel}`, detail: `Speak to each customer that reduced or cancelled in the last three months and record the reason in the CRM (budget, scope, competitor, product gap, service):\n${custs.map((c) => `• ${c.customer}: ${pounds(c.before)} → ${pounds(c.after)}`).join("\n")}\n\nReport back by the due date. Raised by the Principal Operating Agent from investigation evidence.`, owner_id: owner.id, due_date: due(10) }, "Reasons for the reductions are missing from every connected system; without them no targeted intervention is possible.", [dc?.id, br?.id].filter(Boolean) as string[], "revenue"),
          act("escalation", `Escalate ${segLabel} ARR decline to the CRO`, { to_person_id: cro.id, subject: `${segLabel} ARR decline — investigation summary`, body: `${i.findings.filter((f) => f.kind === "confirmed").map((f) => `• ${f.statement}`).join("\n")}\n\nNext: renewal-loss interviews (owner ${owner.name}, due ${due(10)}). Upcoming ${segLabel} renewals are being reviewed by the Retention Agent. A proposition or pricing response, if needed, is a management decision.` }, "Material ARR decline in a core segment needs the revenue leader's attention now.", [br?.id].filter(Boolean) as string[]),
        ],
      });
      const rl = ev("renewal_risk_list").find((e) => (e.o.customers as Out[]).length);
      if (rl) {
        const upcoming = (rl.o.customers as Out[]).slice(0, 3);
        ivs.push({
          title: `Protect the next ${segLabel} renewals`, rationale: "Reductions are happening at renewal; the next renewals in the segment can still be influenced.", ownerId: cs.id, priority: 2,
          expectedOutcome: { spec: { measure: "customer_risk_score", customerIds: upcoming.map((c) => c.customerId) }, description: "Average renewal-risk score of the upcoming renewals does not rise", direction: "at_most", baseline: Math.round(upcoming.reduce((s, c) => s + c.score, 0) / upcoming.length), target: Math.round(upcoming.reduce((s, c) => s + c.score, 0) / upcoming.length), byDays: 45 },
          actions: upcoming.map((c) => act("internal_task", `Renewal plan for ${c.customer}`, { title: `Renewal plan: ${c.customer} (renews ${c.renewalDate})`, detail: `Agree a renewal plan before the contract anniversary. Current ARR ${pounds(c.arr)}; risk score ${c.score}. Peers in this segment cut scope at renewal.`, owner_id: c.accountOwnerId ?? cro.id, due_date: due(14) }, "Upcoming renewal in a segment where customers are reducing scope at renewal.", [rl.id], "retention")),
        });
      }
    } else if (subj === "retention:renewal_risk") {
      const rl = first("renewal_risk_list"), tk = first("ticket_breakdown");
      const high = ((rl?.o.customers ?? []) as Out[]).filter((c) => c.score >= b.thresholds.renewalRiskScore).sort((a, c) => c.arr - a.arr);
      const top = high.slice(0, 4);
      const baseScore = top.length ? Math.round(top.reduce((s, c) => s + c.score, 0) / top.length) : 0;
      ivs.push({
        title: `Recovery plans for ${top.length} high-risk renewals`, rationale: `Usage has fallen and severe tickets have risen ahead of renewal${reopenNote}.`, ownerId: cs.id, priority: 1,
        expectedOutcome: { spec: { measure: "customer_risk_score", customerIds: top.map((c) => c.customerId) }, description: `Average renewal-risk score of these accounts falls below ${b.thresholds.renewalRiskScore}`, direction: "at_most", baseline: baseScore, target: b.thresholds.renewalRiskScore - 5, byDays: 45 },
        actions: [
          ...top.map((c) => act("internal_task", `Account recovery plan: ${c.customer}`, { title: `Account recovery plan: ${c.customer} (renews ${c.renewalDate})`, detail: `Risk score ${c.score} (usage ${c.signals.usageChangePct}% vs prior quarter; ${c.signals.severeTicketsRecent} severe tickets in 90 days). Hold an account review, agree fixes for open tickets with Support, and set a recovery plan with the customer's sponsor before renewal.`, owner_id: c.csmId ?? cs.id, due_date: due(7) }, "Highest-ARR renewals at high risk need an owned recovery plan before renewal.", [rl!.id, tk?.id].filter(Boolean) as string[], "retention")),
          act("crm_internal_task", `Flag ${top.length} renewals as at-risk in the CRM`, { customer_id: top[0].customerId, title: `Renewal at risk: ${top.map((c) => c.customer).join(", ")}`, detail: "Set renewal stage to at-risk and link the recovery plans.", owner_id: cs.id, due_date: due(3) }, "Keep the system of record consistent with the risk assessment.", [rl!.id], "retention"),
          act("external_communication", `Executive sponsor email to ${top[0].customer}`, { recipient: `Executive sponsor, ${top[0].customer}`, subject: "Your service with us ahead of renewal", body: `Dear [sponsor],\n\nWe have seen the recent service problems your team has reported and want to make sure they are fully resolved well before your renewal on ${top[0].renewalDate}. I would like to arrange a review with you and our Head of Customer Success in the next two weeks.\n\nKind regards,\n[CEO name]`, owner_id: ceo.id, channel: "email", customer_id: top[0].customerId }, "Largest at-risk renewal; sponsor engagement is the strongest lever, but customer communication needs management approval.", [rl!.id], "retention"),
        ],
      });
      if (((tk?.o.customers ?? []) as Out[]).some((c) => c.recentSevere > c.priorSevere)) {
        ivs.push({
          title: "Fix the recurring severe incidents behind the risk", rationale: "Severe tickets rose across several at-risk accounts; fixing the root cause protects all of them.", ownerId: cto.id, priority: 2,
          expectedOutcome: { spec: { measure: "customer_risk_score", customerIds: top.map((c) => c.customerId) }, description: "Severe ticket trend reverses, lowering average risk score", direction: "decrease", baseline: baseScore, target: baseScore - 10, byDays: 45 },
          actions: [act("internal_task", "Root-cause the P1/P2 incidents across at-risk accounts", { title: "Root-cause recurring P1/P2 incidents (data sync failures, performance)", detail: `Accounts affected: ${top.map((c) => c.customer).join(", ")}. Identify the common cause and a fix date; report in two weeks.`, owner_id: plat.id, due_date: due(14) }, "Common severe-incident pattern across at-risk accounts.", [tk!.id], "retention")],
        });
      }
      if (top[0] && top[0].arr >= 100_000) {
        ivs[0].actions.push(act("commercial_concession", `Offer ${top[0].customer} three months' enhanced support at no charge`, { description: `Three months of enhanced support (named engineer, weekly review) at no charge for ${top[0].customer}, conditional on a renewal review meeting.`, owner_id: cro.id, customer_id: top[0].customerId }, "A concession may help retain the largest at-risk account; only management can decide.", [rl!.id], "retention"));
      }
    } else if (subj.startsWith("cost:category:")) {
      const cat = subj.split(":")[2];
      const nl = first("new_spend_lines"), cv = first("cost_variance");
      const lines = ((nl?.o.lines ?? []) as Out[]);
      const budgetMonthly = cv ? Math.round(((cv.o.rows as Out[]).reduce((s, r) => s + r.budget, 0) / 3) * 100) : 0;
      const current = b.ledger.filter((l) => l.month === b.lastMonth && l.category === cat).reduce((s, l) => s + l.amount_pence, 0);
      if (cat === "hosting") {
        const dup = lines.filter((l) => /duplicate|retired|second/i.test(l.description ?? ""));
        ivs.push({
          title: "Remove hosting environments duplicated after acquisitions", rationale: `New environments kept after acquisitions explain most of the overspend${reopenNote}.`, ownerId: cto.id, priority: 2,
          expectedOutcome: { spec: { measure: "category_cost_month", category: cat }, description: "Monthly hosting cost back within 5% of budget", direction: "at_most", baseline: current, target: Math.round(budgetMonthly * 1.05), byDays: 75 },
          actions: [
            act("internal_task", "Decommission plan for duplicated environments", { title: "Decommission duplicated hosting environments", detail: `Confirm and schedule decommissioning or consolidation:\n${dup.map((l) => `• ${l.supplier}: ${l.description} — ${pounds(l.monthly)}/month`).join("\n")}\nCheck data-retention obligations first. Reply with dates.`, owner_id: plat.id, due_date: due(14) }, "Duplicated environments with no remaining purpose are the largest new spend lines.", [nl!.id], "cost"),
            act("internal_task", "Check notice periods for the hosting contracts involved", { title: "Hosting contracts: notice periods and minimum terms", detail: `Find notice periods and minimum commitments for: ${[...new Set(dup.map((l) => l.supplier))].join(", ")}.`, owner_id: proc.id, due_date: due(7) }, "Contract terms are not in any connected system.", [nl!.id], "cost"),
            ...(dup.some((l) => /Stratus|second/i.test(`${l.supplier} ${l.description}`)) ? [act("contract_change", "Give notice on the second disaster-recovery hosting contract", { description: `Serve notice on ${dup.find((l) => /Stratus|second/i.test(`${l.supplier} ${l.description}`))!.supplier} for the duplicate DR site once the platform team confirms the shared DR site covers the acquired housing product.`, owner_id: cfo.id, counterparty: dup.find((l) => /Stratus|second/i.test(`${l.supplier} ${l.description}`))!.supplier }, "Removing a duplicate DR site requires terminating a supplier contract, which only management can decide.", [nl!.id], "cost")] : []),
          ],
        });
      } else {
        ivs.push({
          title: `Bring ${cat.replace("_", " ")} spend back within budget`, rationale: `New ${cat} commitments drive the overspend${reopenNote}.`, ownerId: cfo.id, priority: 3,
          expectedOutcome: { spec: { measure: "category_cost_month", category: cat }, description: `Monthly ${cat} cost within 10% of budget`, direction: "at_most", baseline: current, target: Math.round(budgetMonthly * 1.1), byDays: 60 },
          actions: [act("internal_task", `Review new ${cat} commitments`, { title: `Review new ${cat} commitments and agree end dates`, detail: lines.map((l) => `• ${l.supplier}: ${l.description} — ${pounds(l.monthly)}/month`).join("\n") || "Review the variance lines.", owner_id: fc.id, due_date: due(10) }, "New spend lines without an end date.", [nl?.id ?? cv!.id], "cost")],
        });
      }
    } else if (subj.startsWith("execution:priority:")) {
      const mh = first("milestone_health");
      const pid = (i.investigation.baseline as Out).priorityId as string | undefined;
      const ms = ((mh?.o.milestones ?? []) as Out[]).filter((m) => !pid || m.priorityId === pid);
      const blocked = ms.filter((m) => m.risk === "blocked");
      const late = ms.filter((m) => m.risk === "late" || m.risk === "dependency_risk");
      const prOwner = b.people.find((p) => p.id === ms[0]?.priorityOwnerId) ?? coo;
      const acts: ActionOut[] = [];
      for (const m of blocked) {
        acts.push(act("internal_message", `Ask ${m.owner} for an unblock date on "${m.title}"`, { to_person_id: m.ownerId, subject: `What would unblock "${m.title}"?`, body: `"${m.title}" has been blocked since ${String(m.daysSinceUpdate ?? "?")} days ago (${m.blocker ?? "no reason recorded"}). Please reply with: who can remove the blocker, what you need from them, and the date you expect to restart. Dependent work: ${m.downstream.map((d: Out) => d.title).join(", ") || "none"}.` }, "Blocked milestone with no committed unblock date.", [mh!.id], "execution"));
        acts.push(act("internal_task", `Remove the blocker on "${m.title}"`, { title: `Unblock: ${m.blocker ?? m.title}`, detail: `Needed for "${m.title}" (owner ${m.owner}) and everything that depends on it. Confirm a date.`, owner_id: cto.id, due_date: due(5) }, "The blocker sits outside the milestone owner's control.", [mh!.id], "execution"));
      }
      if (blocked.length || late.length) acts.push(act("escalation", `Escalate slippage on "${ms[0]?.priority}" to ${prOwner.name}`, { to_person_id: prOwner.id, subject: `"${ms[0]?.priority}" is slipping`, body: `${i.findings.filter((f) => f.kind !== "missing").map((f) => `• ${f.statement}`).join("\n")}\n\nFollow-ups are with the owners.${late.some((m) => m.blockedBy?.length) ? " A revised date for the dependent milestone has been proposed for management approval." : ""}` }, "Slippage threatens a 90-day priority.", [mh!.id]));
      ivs.push({
        title: `Get "${ms[0]?.priority ?? "the priority"}" back on track`, rationale: `Blocked and late milestones threaten the priority${reopenNote}.`, ownerId: prOwner.id, priority: 1,
        expectedOutcome: { spec: { measure: "milestone_open_risks", milestoneIds: ms.map((m) => m.id) }, description: "No milestone in the priority is blocked or late", direction: "at_most", baseline: ms.length, target: 0, byDays: 21 },
        actions: acts.length ? acts : [act("internal_message", "Confirm milestone status", { to_person_id: prOwner.id, subject: "Milestone status", body: "Please confirm status." }, "Status unclear.", [mh!.id])],
      });
      const lateDep = late.find((m) => m.blockedBy?.length);
      if (lateDep) ivs.push({
        title: `Re-plan "${lateDep.title}" around its dependency`, rationale: "The milestone cannot finish before the work it depends on; its date should reflect that.", ownerId: prOwner.id, priority: 2,
        expectedOutcome: { spec: { measure: "milestone_open_risks", milestoneIds: [lateDep.id] }, description: "Milestone no longer late against an agreed date", direction: "at_most", baseline: 1, target: 0, byDays: 21 },
        actions: [act("record_change", `Move "${lateDep.title}" to ${due(21)}`, { milestone_id: lateDep.id, expected_due_date: lateDep.due, new_due_date: due(21), reason: `Depends on "${lateDep.blockedBy[0].title}" (${lateDep.blockedBy[0].status}).` }, "Agreed commitments change only with management approval.", [mh!.id], "execution")],
      });
    } else if (subj === "commercial:pipeline_coverage") {
      const sd = first("stale_deals"), ws = first("cross_sell_whitespace"), pc = first("pipeline_coverage");
      const stale = ((sd?.o.deals ?? []) as Out[]).filter((d) => d.kind !== "renewal");
      const byOwner = new Map<string, Out[]>();
      for (const d of stale) byOwner.set(d.ownerId ?? cro.id, [...(byOwner.get(d.ownerId ?? cro.id) ?? []), d]);
      const lg = personBy(b, /local government/i);
      ivs.push({
        title: "Rebuild next-quarter pipeline", rationale: "Coverage is below minimum and a third of open pipeline is stale.", ownerId: cro.id, priority: 2,
        expectedOutcome: { spec: { measure: "pipeline_coverage" }, description: `Coverage reaches ${b.thresholds.pipelineCoverageMin}x`, direction: "at_least", baseline: pc?.o.coverage ?? null, target: b.thresholds.pipelineCoverageMin, byDays: 45 },
        actions: [
          ...[...byOwner.entries()].map(([owner, ds]) => act("internal_task", `Re-engage ${ds.length} stale deals`, { title: `Re-engage ${ds.length} stale deals`, detail: ds.map((d) => `• ${d.name} — ${pounds(d.amount)}, ${d.daysSinceActivity} days since activity`).join("\n") + "\nUpdate next steps in the CRM or close lost.", owner_id: owner, due_date: due(7) }, "Stale deals overstate pipeline and need a next step or closing.", [sd!.id], "commercial")),
          act("internal_task", "Cross-sell campaign: Asset Management to top local authorities", { title: "Cross-sell Asset Management to the ten largest local authorities without it", detail: ((ws?.o.customers ?? []) as Out[]).slice(0, 10).map((c) => `• ${c.customer} (${pounds(c.arr)} ARR)`).join("\n"), owner_id: lg.id, due_date: due(21) }, "Large whitespace in existing customers is the fastest pipeline source.", [ws!.id], "commercial"),
        ],
      });
    } else if (subj.startsWith("strategy:drift:")) {
      const dr = first("plan_vs_kpi_drift");
      for (const d of ((dr?.o.drift ?? []) as Out[]).slice(0, 2)) {
        const owner = b.people.find((p) => p.name === d.owner) ?? ceo;
        ivs.push({
          title: `Reconcile "${d.item}" status with its KPI`, rationale: "Reported status is more optimistic than measured performance; management decisions rely on it.", ownerId: owner.id, priority: 3,
          expectedOutcome: { spec: { measure: "plan_kpi_gap", itemId: d.itemId }, description: "Reported status matches measured KPI performance", direction: "at_most", baseline: 1, target: 0, byDays: 14 },
          actions: [act("internal_message", `Ask ${d.owner} to review "${d.item}" status`, { to_person_id: owner.id, subject: `Status of "${d.item}"`, body: `"${d.item}" is reported ${d.itemStatus.replace("_", " ")} but ${d.kpiName} is ${d.kpiStatus.replace("_", " ")}. Please either update the status or reply with the recovery plan.` }, "Plan/KPI inconsistency.", [dr!.id], "ceo")],
        });
      }
    } else if (subj.startsWith("integration:plan:")) {
      const acqId = subj.split(":")[2];
      ivs.push({
        title: "Approve the draft integration playbook", rationale: "No approved plan exists; the agent has drafted one from the acquisition documents for management to review.", ownerId: intg.id, priority: 1,
        expectedOutcome: { spec: { measure: "playbook_approved", acquisitionId: acqId }, description: "Management approves an integration plan", direction: "at_least", baseline: 0, target: 1, byDays: 14 },
        actions: [act("internal_message", "Ask the Integration Director to review the draft playbook", { to_person_id: intg.id, subject: "Draft integration playbook ready for review", body: `${i.findings.map((f) => `• ${f.statement}`).join("\n")}\n\nReview it under Actions → Integration and approve, or reply with changes. Human-only items will not be actioned by agents.` }, "A plan only becomes active through management approval.", i.evidence.map((e) => e.id).slice(0, 1), "integration")],
      });
    } else if (subj.startsWith("integration:delivery:")) {
      const acqId = subj.split(":")[2];
      const st = first("integration_status");
      const overdue = ((st?.o.overdue ?? []) as Out[]);
      ivs.push({
        title: "Recover overdue integration items", rationale: `Overdue integration work threatens TSA exit and synergy timing${reopenNote}.`, ownerId: intg.id, priority: 2,
        expectedOutcome: { spec: { measure: "integration_overdue", acquisitionId: acqId }, description: "No integration items overdue", direction: "at_most", baseline: overdue.length, target: 0, byDays: 21 },
        actions: [
          ...overdue.slice(0, 4).map((x) => act("internal_message", `Follow up "${x.title}" with ${x.owner}`, { to_person_id: x.ownerId ?? intg.id, subject: `Integration item overdue: ${x.title}`, body: `"${x.title}" was due ${x.due} and is ${x.daysLate} days late. Please reply with the new date and anything blocking it.${x.humanOnly ? " This item is human-only: the agent will not act on it." : ""}` }, "Overdue integration item.", [st!.id], "integration")),
          ...(overdue.some((x) => x.daysLate > 7) ? [act("escalation", "Escalate overdue integration items", { to_person_id: intg.id, subject: "Integration items more than a week late", body: overdue.map((x) => `• ${x.title} — ${x.daysLate} days late (owner ${x.owner})`).join("\n") }, "Items more than a week late need the integration lead.", [st!.id], "integration")] : []),
        ],
      });
    } else if (subj === "ma:pipeline_hygiene") {
      const pl = first("ma_pipeline");
      ivs.push({
        title: "Bring the acquisition pipeline up to date", rationale: "Stale and off-thesis targets make the pipeline unreliable for decisions.", ownerId: corp.id, priority: 4,
        expectedOutcome: { spec: { measure: "ma_stale_targets" }, description: "No targets without activity beyond the staleness threshold", direction: "at_most", baseline: null, target: 0, byDays: 30 },
        actions: [act("internal_task", "Update or close stale and off-thesis targets", { title: "Acquisition pipeline review", detail: i.findings.map((f) => `• ${f.statement}`).join("\n") + "\nFor each: record the next step, or move to rejected with a reason. Decisions on off-thesis targets are management's.", owner_id: corp.id, due_date: due(14) }, "Pipeline hygiene.", [pl!.id], "ma")],
      });
    } else if (subj === "ops:agent_failures") {
      const admin = personBy(b, /operating officer|technology/i);
      ivs.push({
        title: "Restore failing agent runs", rationale: "The operating system's own runs are failing after retries.", ownerId: admin.id, priority: 1,
        expectedOutcome: { spec: { measure: "failed_runs" }, description: "No agent runs left in a failed state", direction: "at_most", baseline: null, target: 0, byDays: 3 },
        actions: [act("escalation", "Agent run failures need an administrator", { to_role: "owner_admin", subject: "Agent runs failing", body: JSON.stringify((i.investigation.baseline as Out).runs ?? [], null, 1).slice(0, 3000) }, "Runs failed after maximum retries.", [])],
      });
    }
    return { out: { summary: ivs.length ? `${ivs.length} intervention(s): ${ivs.map((v) => v.title).join("; ")}.` : "No intervention warranted.", interventions: ivs } };
  }

  // ---------------------------------------------------------------------------------------- reflect
  async reflect(i: ReflectInput): Promise<{ out: ReflectOut }> {
    const lessons: ReflectOut["lessons"] = [];
    for (const iv of i.interventions) {
      const last = iv.outcomes[iv.outcomes.length - 1];
      if (!last) continue;
      lessons.push({
        scope: i.investigation.detector ?? i.investigation.domain,
        lesson: iv.status === "succeeded" && iv.tasksTotal > 0 && iv.tasksDone === 0
          ? `"${iv.title}": the expected outcome was met although none of its ${iv.tasksTotal} tasks were done, so this is not evidence the intervention works; the expectation may have been too weak.`
          : iv.status === "succeeded"
          ? `"${iv.title}" achieved its expected outcome${iv.tasksTotal ? ` with ${iv.tasksDone}/${iv.tasksTotal} tasks done` : ""}; reuse it for ${i.investigation.domain} cases like this.`
          : `"${iv.title}" did not achieve its expected outcome (${last.verdict.replace("_", " ")}); try a different lever or escalate earlier.`,
        adjustment: { intervention: iv.title, effective: iv.status === "succeeded" && (iv.tasksTotal === 0 || iv.tasksDone > 0) },
      });
    }
    const rejected = i.findings.filter((f) => f.review === "rejected").length;
    if (rejected) lessons.push({ scope: "all", lesson: `${rejected} finding(s) were rejected at review in "${i.investigation.title}"; specialists must cite evidence for every figure.`, adjustment: { rejectedFindings: rejected } });
    return { out: { lessons } };
  }
}
