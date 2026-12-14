// Deterministic analyses for the claims-services revenue engine, shared by the detectors, the
// agents' tools and the outcome measures so that an observation, the evidence behind it and the
// verification of an intervention all use the same arithmetic. Pure functions over the business
// snapshot; amounts in pence, rates in percent to one decimal. Groups smaller than
// b.thresholds.minSample give a null rate ("too few"); comparisons carry a two-proportion
// p-value so noise is not reported as a change. Results are by channel, landing page, script
// step, call type, team, stage, waiting reason and ICB region only — never by individual.
import type { Business } from "../data/business";
import {
  activeCasesAt, addMonthsIso as addM, attachRate, channelPerformance, daysBetween, funnel, funnelByMonth, isQualified, landingPages,
  lastMatureCohort, median, monthOf, type CaseRow, type ComplaintRow, type EnquiryRow, type StageRow, type WebRow,
} from "../metrics/claims";
import { stepConversion, twoProportionP, winningProfile, type LabelledCall, type Script } from "../metrics/calls";
import { enquiriesAsOf, stagesAsOf } from "../metrics/claims-kpis";

export const pct = (n: number, d: number) => (d > 0 ? Math.round((1000 * n) / d) / 10 : null);
const r1 = (x: number) => Math.round(x * 10) / 10;
const r2 = (x: number) => Math.round(x * 100) / 100;
const changePct = (now: number | null, prior: number | null) => (now === null || prior === null || prior === 0 ? null : r1(((now - prior) / prior) * 100));
const diff = (a: number | null, b: number | null) => (a === null || b === null ? null : r1(a - b));
const sig = (p: number | null) => p !== null && p < 0.05;
const inRange = (m: string, from: string, to: string) => m >= from && m <= to;

/** The smallest number of past-target items in a group before a concentration is reported. */
export const MIN_GROUP_OVERDUE = 5;

export interface Windows { from: string; to: string; priorFrom: string; priorTo: string; months: number; priorMonths: number }
/** `months` closed months ending at the last closed month, and the `priorMonths` before them. */
export function windows(b: Business, months: number, priorMonths: number): Windows {
  const to = b.lastMonth, from = addM(to, -(months - 1));
  const priorTo = addM(from, -1), priorFrom = addM(priorTo, -(priorMonths - 1));
  return { from, to, priorFrom, priorTo, months, priorMonths };
}
export const isClaims = (b: Business) => b.kind === "claims_services" && !!b.claims.engine;
const channelName = (b: Business, k: string) => b.claims.engine?.channels.find((c) => c.key === k)?.name ?? k;
export const stageName = (b: Business, k: string) => b.claims.engine?.stages.find((s) => s.key === k)?.name ?? k;

// ---- lead generation -----------------------------------------------------------------------------
export type LeadDiagnosis = "conversion_fell" | "traffic_fell" | "traffic_and_conversion_fell" | "spend_rose_without_more_enquiries" | "enquiries_fell" | "stable";

export function leadChannels(b: Business, months = 2, priorMonths = 3) {
  const w = windows(b, months, priorMonths);
  const es = enquiriesAsOf(b);
  const now = channelPerformance(b.claims.web, b.claims.spend, es, w.from, w.to);
  const prior = channelPerformance(b.claims.web, b.claims.spend, es, w.priorFrom, w.priorTo);
  const keys = [...new Set([...(b.claims.engine?.channels.map((c) => c.key) ?? []), ...now.map((c) => c.channel)])];
  const rows = keys.map((channel) => {
    const n = now.find((c) => c.channel === channel), p = prior.find((c) => c.channel === channel);
    const def = b.claims.engine?.channels.find((c) => c.key === channel);
    const per = (v: number | null | undefined, k: number) => (v === null || v === undefined ? null : Math.round(v / k));
    const x = {
      channel, name: channelName(b, channel), paid: def?.paid ?? false,
      sessionsPerMonth: per(n?.sessions, months) ?? 0, priorSessionsPerMonth: per(p?.sessions, priorMonths) ?? 0,
      formRatePct: n?.formRatePct ?? null, priorFormRatePct: p?.formRatePct ?? null,
      engagedPct: n?.engagedPct ?? null, priorEngagedPct: p?.engagedPct ?? null,
      enquiriesPerMonth: per(n?.enquiries, months) ?? 0, priorEnquiriesPerMonth: per(p?.enquiries, priorMonths) ?? 0,
      qualifiedPct: n?.qualifiedPct ?? null, priorQualifiedPct: p?.qualifiedPct ?? null,
      spendPerMonthPence: per(n?.spendPence, months), priorSpendPerMonthPence: per(p?.spendPence, priorMonths),
      costPerEnquiryPence: n?.costPerEnquiryPence ?? null, priorCostPerEnquiryPence: p?.costPerEnquiryPence ?? null,
      enquiries: n?.enquiries ?? 0, priorEnquiries: p?.enquiries ?? 0,
    };
    const change = {
      sessionsPct: changePct(x.sessionsPerMonth || null, x.priorSessionsPerMonth || null),
      formRatePts: diff(x.formRatePct, x.priorFormRatePct),
      formRatePct: changePct(x.formRatePct, x.priorFormRatePct),
      enquiriesPct: changePct(x.enquiriesPerMonth, x.priorEnquiriesPerMonth || null),
      spendPct: changePct(x.spendPerMonthPence, x.priorSpendPerMonthPence),
      costPerEnquiryPct: changePct(x.costPerEnquiryPence, x.priorCostPerEnquiryPence),
      qualifiedPts: diff(x.qualifiedPct, x.priorQualifiedPct),
    };
    return { ...x, change, diagnosis: diagnoseLeads(x.sessionsPerMonth > 0 || x.priorSessionsPerMonth > 0, change) };
  });
  return { window: w, channels: rows };
}

function diagnoseLeads(web: boolean, c: { sessionsPct: number | null; formRatePct: number | null; enquiriesPct: number | null; spendPct: number | null }): LeadDiagnosis {
  const trafficFell = web && (c.sessionsPct ?? 0) <= -10;
  const convFell = web && (c.formRatePct ?? 0) <= -15;
  if (trafficFell && convFell) return "traffic_and_conversion_fell";
  if (convFell) return "conversion_fell";
  if (trafficFell) return "traffic_fell";
  if ((c.spendPct ?? 0) >= 15 && (c.enquiriesPct ?? 0) < (c.spendPct ?? 0) / 2) return "spend_rose_without_more_enquiries";
  if ((c.enquiriesPct ?? 0) <= -15) return "enquiries_fell";
  return "stable";
}

/** Landing pages: traffic and on-site enquiry-form conversion now vs before, with the CRM's own count. */
export function pageAnalysis(b: Business, months = 2, priorMonths = 3, channel?: string) {
  const w = windows(b, months, priorMonths);
  const web = channel ? b.claims.web.filter((r) => r.channel === channel) : b.claims.web;
  const agg = (rows: WebRow[], page: string, from: string, to: string) => rows.filter((r) => r.landing_page === page && inRange(r.month, from, to))
    .reduce((a, r) => ({ sessions: a.sessions + r.sessions, engaged: a.engaged + r.engaged_sessions, forms: a.forms + r.enquiry_forms }), { sessions: 0, engaged: 0, forms: 0 });
  const es = enquiriesAsOf(b).filter((e) => !channel || e.channel === channel);
  const crm = (page: string, from: string, to: string) => es.filter((e) => e.landing_page === page && inRange(monthOf(e.received_at), from, to)).length;
  const pages = landingPages(web, w.from, w.to, w.priorFrom, w.priorTo).filter((p) => p.page !== "(not set)").map((p) => {
    const a = agg(web, p.page, w.from, w.to), z = agg(web, p.page, w.priorFrom, w.priorTo);
    const pv = twoProportionP(a.forms, a.sessions, z.forms, z.sessions);
    const sessionsChangePct = changePct(p.sessionsPerMonth, p.priorSessionsPerMonth || null);
    const rateChangePct = changePct(p.formRatePct, p.priorFormRatePct);
    const diagnosis: LeadDiagnosis = sig(pv) && (rateChangePct ?? 0) <= -15 ? ((sessionsChangePct ?? 0) <= -10 ? "traffic_and_conversion_fell" : "conversion_fell")
      : (sessionsChangePct ?? 0) <= -10 ? "traffic_fell" : "stable";
    return {
      page: p.page, channels: [...new Set(b.claims.web.filter((r) => r.landing_page === p.page).map((r) => r.channel))].sort(),
      sessionsPerMonth: p.sessionsPerMonth, priorSessionsPerMonth: p.priorSessionsPerMonth, sessionsChangePct,
      formRatePct: p.formRatePct, priorFormRatePct: p.priorFormRatePct, rateChangePts: p.rateChangePts, rateChangePct,
      formsPerMonthChange: p.formsPerMonthChange, p: pv, significant: sig(pv),
      engagedPct: pct(a.engaged, a.sessions), priorEngagedPct: pct(z.engaged, z.sessions),
      crmEnquiriesPerMonth: Math.round(crm(p.page, w.from, w.to) / months), priorCrmEnquiriesPerMonth: Math.round(crm(p.page, w.priorFrom, w.priorTo) / priorMonths),
      diagnosis,
    };
  });
  return { window: w, channel: channel ?? "all", pages };
}

// ---- conversion --------------------------------------------------------------------------------------
/** Enquiry → signed on the latest mature cohort against the three cohorts before it. */
export function funnelCompare(b: Business, channel?: string) {
  const days = b.claims.engine?.conversionWindowDays ?? 60;
  const es = enquiriesAsOf(b).filter((e) => !channel || e.channel === channel);
  const m = lastMatureCohort(b.lastMonth, b.today, days);
  const latest = funnel(es, m, m), prior = funnel(es, addM(m, -3), addM(m, -1));
  const p = twoProportionP(latest.signed, latest.enquiries, prior.signed, prior.enquiries);
  const qualifiedPts = diff(latest.qualifiedPct, prior.qualifiedPct), closeRatePts = diff(latest.proposalToSignedPct, prior.proposalToSignedPct);
  return {
    matureDays: days, cohort: m, priorFrom: addM(m, -3), priorTo: addM(m, -1), latest, prior,
    changePts: diff(latest.signedPct, prior.signedPct), qualifiedChangePts: qualifiedPts, closeRateChangePts: closeRatePts, p, significant: sig(p),
    diagnosis: !sig(p) ? "no significant change" : (closeRatePts ?? 0) < 0 && Math.abs(closeRatePts ?? 0) >= Math.abs(qualifiedPts ?? 0) ? "close_rate_fell" : (qualifiedPts ?? 0) < 0 ? "lead_quality_fell" : "mixed",
  };
}
export function funnelMonths(b: Business, months: number, channel?: string) {
  const es = enquiriesAsOf(b).filter((e) => !channel || e.channel === channel);
  const ms = Array.from({ length: months }, (_, i) => addM(b.lastMonth, -(months - 1 - i)));
  return funnelByMonth(es, ms, b.today, b.claims.engine?.conversionWindowDays ?? 60);
}

export function scriptFor(b: Business, callType = "first_call"): (Script & { id: string }) | null {
  return b.claims.scripts.find((s) => s.callType === callType) ?? null;
}
const callsAsOf = (b: Business) => b.claims.calls.filter((c) => c.started_at.slice(0, 10) <= b.today);
const callMonth = (c: LabelledCall) => monthOf(c.started_at);

/** Script steps: coverage now against the historical baseline, and each step's historical lift. */
export function scriptDrift(b: Business, callType = "first_call", recentMonths = 2) {
  const script = scriptFor(b, callType);
  if (!script) return null;
  const recentFrom = addM(b.lastMonth, -(recentMonths - 1));
  const baseFrom = addM(recentFrom, -12), baseTo = addM(recentFrom, -5);
  const calls = callsAsOf(b).filter((c) => c.call_type === callType);
  const base = calls.filter((c) => inRange(callMonth(c), baseFrom, baseTo));
  const recent = calls.filter((c) => inRange(callMonth(c), recentFrom, b.lastMonth));
  const min = b.thresholds.minSample;
  const lift = new Map(stepConversion(base, script, min).map((s) => [s.step, s]));
  const prof = new Map(winningProfile(base, recent, script, min).map((s) => [s.step, s]));
  const cov = (rows: LabelledCall[], k: string) => (rows.length >= min ? pct(rows.filter((c) => c.labels.steps[k] === "covered").length, rows.length) : null);
  const steps = script.steps.map((s) => {
    const l = lift.get(s.key)!, w = prof.get(s.key)!;
    const baselineCoveragePct = cov(base, s.key), recentCoveragePct = cov(recent, s.key);
    return {
      step: s.key, title: s.title, required: s.required, baselineCoveragePct, recentCoveragePct, driftPts: diff(baselineCoveragePct, recentCoveragePct),
      winnersCoveragePct: w.winnersPct, convertedWithPct: l.withPct, convertedWithoutPct: l.withoutPct, historicalLiftPts: l.liftPts, p: l.p, significant: l.significant,
    };
  });
  const drifting = steps.filter((s) => s.significant && (s.historicalLiftPts ?? 0) > 0 && (s.driftPts ?? 0) >= b.thresholds.scriptStepDriftPts);
  return {
    script: { key: script.key, name: script.name, callType: script.callType, version: script.version },
    baseline: { from: baseFrom, to: baseTo, calls: base.length, decided: base.filter((c) => c.converted !== null).length },
    recent: { from: recentFrom, to: b.lastMonth, calls: recent.length },
    driftThresholdPts: b.thresholds.scriptStepDriftPts, steps, drifting: drifting.map((s) => s.step),
  };
}

/** Coverage (%) of the given steps over calls of a type in one month; null below minSample. */
export function stepCoverage(b: Business, callType: string, stepKeys: string[], month = b.lastMonth) {
  const rows = callsAsOf(b).filter((c) => c.call_type === callType && callMonth(c) === month);
  if (rows.length < b.thresholds.minSample || !stepKeys.length) return null;
  return pct(rows.reduce((n, c) => n + stepKeys.filter((k) => c.labels.steps[k] === "covered").length, 0), rows.length * stepKeys.length);
}

/** Stage 1 → advocacy attach: last three mature cohorts against the six before. */
export function attachCompare(b: Business, base = "stage1_report", next = "advocacy", withinDays = 45) {
  const st = stagesAsOf(b);
  let to = b.lastMonth;
  while (daysBetween(addM(to, 1), b.today) < withinDays) to = addM(to, -1);
  const recent = attachRate(st, base, next, addM(to, -2), to, withinDays), prior = attachRate(st, base, next, addM(to, -8), addM(to, -3), withinDays);
  const p = twoProportionP(recent.took, recent.n, prior.took, prior.n);
  const cohorts = Array.from({ length: 9 }, (_, i) => addM(to, -(8 - i))).map((m) => ({ month: m, ...attachRate(st, base, next, m, m, withinDays) }));
  return { base, next, withinDays, recentFrom: addM(to, -2), recentTo: to, priorFrom: addM(to, -8), priorTo: addM(to, -3), recent, prior, changePts: diff(recent.pct, prior.pct), p, significant: sig(p), cohorts };
}

// ---- delivery --------------------------------------------------------------------------------------
const casesAsOf = (b: Business): CaseRow[] => b.claims.cases.filter((c) => c.opened_at <= b.today).map((c) => ({ ...c, closed_at: c.closed_at && c.closed_at > b.today ? null : c.closed_at }));
const isOpen = (s: StageRow) => !s.submitted_at && s.outcome !== "withdrawn";

/** Open stages past their target, by stage, and where they are concentrated (ICB region, waiting reason). */
export function overdueConcentration(b: Business) {
  const defs = [...(b.claims.engine?.stages ?? [])].sort((x, y) => x.order - y.order);
  const st = stagesAsOf(b);
  const region = new Map(b.claims.cases.map((c) => [c.id, c.region ?? "unknown"]));
  return defs.map((d) => {
    const open = st.filter((s) => s.stage === d.key && isOpen(s));
    const over = (s: StageRow) => daysBetween(s.sold_at, b.today) > d.targetDays;
    const overdue = open.filter(over);
    const group = (key: (s: StageRow) => string) => {
      const keys = [...new Set(open.map(key))];
      return keys.map((g) => {
        const inG = open.filter((s) => key(s) === g), rest = open.filter((s) => key(s) !== g);
        const o = inG.filter(over).length, ro = rest.filter(over).length;
        const pv = twoProportionP(o, inG.length, ro, rest.length);
        const restPct = pct(ro, rest.length), gp = pct(o, inG.length);
        return { group: g, open: inG.length, overdue: o, overduePct: gp, restOverduePct: restPct, p: pv, significant: sig(pv) && (gp ?? 0) > (restPct ?? 0),
          medianOpenDays: median(inG.map((s) => daysBetween(s.sold_at, b.today))), dueWithin30Days: inG.filter((s) => !over(s) && daysBetween(s.sold_at, b.today) > d.targetDays - 30).length };
      }).sort((x, y) => y.overdue - x.overdue || y.open - x.open);
    };
    const byRegion = group((s) => region.get(s.case_id) ?? "unknown");
    const byWaiting = group((s) => s.waiting_on ?? "in_progress");
    const concentrated = byRegion.filter((g) => g.overdue >= MIN_GROUP_OVERDUE && g.significant);
    return {
      stage: d.key, name: d.name, targetDays: d.targetDays, open: open.length, overdue: overdue.length, overduePct: pct(overdue.length, open.length),
      overdueWaiting: Object.fromEntries(byWaiting.filter((g) => g.overdue).map((g) => [g.group, g.overdue])),
      concentratedRegions: concentrated.map((g) => g.group), concentratedOverdue: concentrated.reduce((n, g) => n + g.overdue, 0),
      byRegion, byWaiting,
    };
  });
}

/** Days from sale to submission (report issued / DST held) by region: recent months against before. */
export function stageTurnaround(b: Business, stage: string, recentMonths = 3, priorMonths = 6) {
  const w = windows(b, recentMonths, priorMonths);
  const region = new Map(b.claims.cases.map((c) => [c.id, c.region ?? "unknown"]));
  const sub = stagesAsOf(b).filter((s) => s.stage === stage && s.submitted_at);
  const days = (rows: StageRow[]) => rows.map((s) => daysBetween(s.sold_at, s.submitted_at!));
  const inW = (s: StageRow, from: string, to: string) => inRange(monthOf(s.submitted_at!), from, to);
  const groups = [...new Set(sub.map((s) => region.get(s.case_id) ?? "unknown"))].map((g) => {
    const r = sub.filter((s) => region.get(s.case_id) === g && inW(s, w.from, w.to)), p = sub.filter((s) => region.get(s.case_id) === g && inW(s, w.priorFrom, w.priorTo));
    const a = median(days(r)), z = median(days(p));
    return { region: g, submitted: r.length, medianDays: a, priorSubmitted: p.length, priorMedianDays: z, changeDays: a !== null && z !== null ? a - z : null };
  }).sort((x, y) => (y.changeDays ?? -999) - (x.changeDays ?? -999));
  return { stage, window: w, all: { medianDays: median(days(sub.filter((s) => inW(s, w.from, w.to)))), priorMedianDays: median(days(sub.filter((s) => inW(s, w.priorFrom, w.priorTo)))) }, regions: groups };
}

// ---- client outcomes -----------------------------------------------------------------------------------
/** Complaints per 100 active cases: recent months pooled against before, with their categories, regions and link to delays. */
export function complaintsCompare(b: Business, months = 2, priorMonths = 6) {
  const w = windows(b, months, priorMonths);
  const cases = casesAsOf(b);
  const comps: ComplaintRow[] = b.claims.complaints.filter((c) => c.opened_at <= b.today);
  const monthsList = Array.from({ length: months + priorMonths }, (_, i) => addM(w.priorFrom, i));
  const monthly = monthsList.map((m) => {
    const n = comps.filter((c) => monthOf(c.opened_at) === m).length, active = activeCasesAt(cases, m);
    return { month: m, complaints: n, activeCases: active, per100: active ? r2((100 * n) / active) : null, upheld: comps.filter((c) => monthOf(c.opened_at) === m && c.upheld).length };
  });
  const pool = (from: string, to: string) => { const rows = monthly.filter((x) => inRange(x.month, from, to)); const n = rows.reduce((a, x) => a + x.complaints, 0), d = rows.reduce((a, x) => a + x.activeCases, 0); return { complaints: n, caseMonths: d, per100: d ? r2((100 * n) / d) : null }; };
  const recent = pool(w.from, w.to), prior = pool(w.priorFrom, w.priorTo);
  const p = twoProportionP(recent.complaints, recent.caseMonths, prior.complaints, prior.caseMonths);
  const inRecent = comps.filter((c) => inRange(monthOf(c.opened_at), w.from, w.to)), inPrior = comps.filter((c) => inRange(monthOf(c.opened_at), w.priorFrom, w.priorTo));
  const cats = [...new Set(comps.map((c) => c.category))];
  const byCategory = cats.map((k) => ({ category: k, recent: inRecent.filter((c) => c.category === k).length, priorPerMonth: r1(inPrior.filter((c) => c.category === k).length / priorMonths), recentPerMonth: r1(inRecent.filter((c) => c.category === k).length / months) }))
    .sort((x, y) => y.recent - x.recent);
  // delay link: at the time of the complaint the case had a stage open beyond its target (or within 75% of it)
  const st = stagesAsOf(b), defs = b.claims.engine?.stages ?? [];
  const delayed = (c: ComplaintRow) => st.some((s) => s.case_id === c.case_id && s.sold_at <= c.opened_at && (!s.submitted_at || s.submitted_at > c.opened_at) && s.outcome !== "withdrawn"
    && daysBetween(s.sold_at, c.opened_at) > 0.75 * (defs.find((d) => d.key === s.stage)?.targetDays ?? Infinity));
  const linked = inRecent.filter(delayed), priorLinked = inPrior.filter(delayed);
  const region = new Map(b.claims.cases.map((c) => [c.id, c.region ?? "unknown"]));
  const activeNow = cases.filter((c) => !c.closed_at);
  const byRegion = [...new Set(inRecent.map((c) => region.get(c.case_id ?? "") ?? "unknown"))].map((g) => ({
    region: g, complaints: inRecent.filter((c) => region.get(c.case_id ?? "") === g).length, sharePct: pct(inRecent.filter((c) => region.get(c.case_id ?? "") === g).length, inRecent.length),
    activeCaseSharePct: pct(activeNow.filter((c) => c.region === g).length, activeNow.length),
  })).sort((x, y) => y.complaints - x.complaints);
  const latest = monthly[monthly.length - 1];
  return {
    window: w, threshold: b.thresholds.complaintsPer100Cases, latest, recent, prior,
    ratio: recent.per100 !== null && prior.per100 ? r2(recent.per100 / prior.per100) : null, p, significant: sig(p), monthly, byCategory,
    delayLinked: { recent: linked.length, recentPct: pct(linked.length, inRecent.length), prior: priorLinked.length, priorPct: pct(priorLinked.length, inPrior.length) },
    delayLinkedByRegion: [...new Set(linked.map((c) => region.get(c.case_id ?? "") ?? "unknown"))].map((g) => ({ region: g, complaints: linked.filter((c) => region.get(c.case_id ?? "") === g).length })).sort((x, y) => y.complaints - x.complaints),
    byRegion,
  };
}

/** Stage outcomes: success (eligible / partial / refund) on decisions in the recent window against before. */
export function stageOutcomes(b: Business, months = 3, priorMonths = 6) {
  const w = windows(b, months, priorMonths);
  const st = stagesAsOf(b);
  const positive = (s: StageRow) => s.outcome === "eligible" || s.outcome === "partial" || s.outcome === "refund_awarded";
  return (b.claims.engine?.stages ?? []).map((d) => {
    const dec = (from: string, to: string) => st.filter((s) => s.stage === d.key && s.decided_at && inRange(monthOf(s.decided_at), from, to));
    const r = dec(w.from, w.to), z = dec(w.priorFrom, w.priorTo);
    const rd = r.filter((s) => s.outcome !== "withdrawn"), zd = z.filter((s) => s.outcome !== "withdrawn");
    const min = b.thresholds.minSample;
    const p = twoProportionP(rd.filter(positive).length, rd.length, zd.filter(positive).length, zd.length);
    return { stage: d.key, name: d.name, decided: rd.length, successPct: rd.length >= min ? pct(rd.filter(positive).length, rd.length) : null,
      priorDecided: zd.length, priorSuccessPct: zd.length >= min ? pct(zd.filter(positive).length, zd.length) : null,
      withdrawn: r.filter((s) => s.outcome === "withdrawn").length, priorWithdrawnPerMonth: r1(z.filter((s) => s.outcome === "withdrawn").length / priorMonths),
      p: rd.length >= min && zd.length >= min ? p : null };
  });
}

export const isQualifiedEnquiry = (e: EnquiryRow) => isQualified(e);
