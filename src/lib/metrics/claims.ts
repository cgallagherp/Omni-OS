// Claims-services revenue engine metrics (integer pence, ISO dates). Pure functions over governed
// rows: lead generation (GA4 + spend + enquiries), the enquiry funnel, the case/stage pipeline,
// client outcomes, complaints and team capacity. Missing data gives null, never zero; a rate over
// a group smaller than `minSample` is reported as null with its n so the UI can say "too few".

export interface WebRow { month: string; channel: string; campaign: string; landing_page: string; sessions: number; engaged_sessions: number; enquiry_forms: number; call_clicks: number }
export interface SpendRow { month: string; channel: string; campaign: string; amount_pence: number }
export interface EnquiryRow {
  id: string; received_at: string; channel: string; campaign: string | null; landing_page: string | null; region: string | null; route: string;
  assessed_at: string | null; strength: string | null; proposal_at: string | null; signed_at: string | null; lost_reason: string | null;
}
export interface CaseRow { id: string; enquiry_id: string | null; opened_at: string; region: string | null; status: string; closed_at: string | null }
export interface StageRow {
  case_id: string; stage: string; sold_at: string; fee_pence: number; started_at: string | null; submitted_at: string | null;
  decided_at: string | null; outcome: string | null; waiting_on: string | null;
}
export interface ComplaintRow { id: string; case_id: string | null; opened_at: string; closed_at: string | null; category: string; upheld: boolean | null }
export interface CapacityRow { month: string; team: string; fte: number; available_hours: number; productive_hours: number }
export interface StageDef { key: string; name: string; order: number; feePence: number; targetDays: number; follows?: { stage: string; outcome: string } }

export const monthOf = (d: string) => d.slice(0, 7) + "-01";
export const addMonthsIso = (m: string, n: number) => { const d = new Date(m.slice(0, 7) + "-01T00:00:00Z"); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10); };
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(b.slice(0, 10)) - Date.parse(a.slice(0, 10))) / 86_400_000);
const inMonths = (d: string, from: string, to: string) => { const m = monthOf(d); return m >= from && m <= to; };
const pct = (n: number, d: number) => (d > 0 ? Math.round((1000 * n) / d) / 10 : null);
export const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const i = s.length >> 1; return s.length % 2 ? s[i] : Math.round((s[i - 1] + s[i]) / 2); };
export const isQualified = (e: EnquiryRow) => e.strength === "strong" || e.strength === "good";

/** Enquiries received in [from,to]; conversion measured on the cohort, so recent months are immature. */
export interface FunnelStep { enquiries: number; assessed: number; qualified: number; proposals: number; signed: number; assessedPct: number | null; qualifiedPct: number | null; proposalToSignedPct: number | null; signedPct: number | null }
export function funnel(es: EnquiryRow[], from: string, to: string): FunnelStep {
  const c = es.filter((e) => inMonths(e.received_at, from, to));
  const assessed = c.filter((e) => e.assessed_at).length, qualified = c.filter(isQualified).length;
  const proposals = c.filter((e) => e.proposal_at).length, signed = c.filter((e) => e.signed_at).length;
  return { enquiries: c.length, assessed, qualified, proposals, signed, assessedPct: pct(assessed, c.length), qualifiedPct: pct(qualified, c.length), proposalToSignedPct: pct(signed, proposals), signedPct: pct(signed, c.length) };
}

/** Monthly cohorts with a maturity flag (cohort conversion is incomplete until `matureDays` have passed). */
export function funnelByMonth(es: EnquiryRow[], months: string[], today: string, matureDays = 60) {
  return months.map((m) => ({ month: m, ...funnel(es, m, m), mature: daysBetween(addMonthsIso(m, 1), today) >= matureDays }));
}

/** Last closed month whose enquiry cohort has had `matureDays` to convert. */
export const lastMatureCohort = (lastMonth: string, today: string, matureDays = 60) => {
  let m = lastMonth; while (daysBetween(addMonthsIso(m, 1), today) < matureDays) m = addMonthsIso(m, -1); return m;
};

export interface ChannelPerf {
  channel: string; sessions: number; engagedPct: number | null; forms: number; formRatePct: number | null; enquiries: number; qualified: number; signed: number;
  qualifiedPct: number | null; signedPct: number | null; spendPence: number | null; costPerEnquiryPence: number | null; costPerSalePence: number | null;
}
/** Lead generation by channel over [from,to]: GA4 traffic, enquiries, sales, spend and unit costs. */
export function channelPerformance(web: WebRow[], spend: SpendRow[], es: EnquiryRow[], from: string, to: string): ChannelPerf[] {
  const keys = new Set<string>([...web.filter((w) => w.month >= from && w.month <= to).map((w) => w.channel), ...es.filter((e) => inMonths(e.received_at, from, to)).map((e) => e.channel)]);
  return [...keys].sort().map((channel) => {
    const w = web.filter((r) => r.channel === channel && r.month >= from && r.month <= to);
    const s = spend.filter((r) => r.channel === channel && r.month >= from && r.month <= to);
    const e = es.filter((r) => r.channel === channel && inMonths(r.received_at, from, to));
    const sessions = w.reduce((a, r) => a + r.sessions, 0), engaged = w.reduce((a, r) => a + r.engaged_sessions, 0), forms = w.reduce((a, r) => a + r.enquiry_forms, 0);
    const signed = e.filter((r) => r.signed_at).length, qualified = e.filter(isQualified).length;
    const spendPence = s.length ? s.reduce((a, r) => a + r.amount_pence, 0) : null;
    return {
      channel, sessions, engagedPct: pct(engaged, sessions), forms, formRatePct: pct(forms, sessions), enquiries: e.length, qualified, signed,
      qualifiedPct: pct(qualified, e.length), signedPct: pct(signed, e.length), spendPence,
      costPerEnquiryPence: spendPence !== null && e.length ? Math.round(spendPence / e.length) : null,
      costPerSalePence: spendPence !== null && signed ? Math.round(spendPence / signed) : null,
    };
  });
}

/** Landing pages: sessions and enquiry-form rate now vs a prior window, largest absolute change in forms first. */
export function landingPages(web: WebRow[], from: string, to: string, priorFrom: string, priorTo: string) {
  const agg = (a: string, b: string) => { const m = new Map<string, { sessions: number; forms: number }>();
    for (const r of web) if (r.month >= a && r.month <= b) { const x = m.get(r.landing_page) ?? { sessions: 0, forms: 0 }; x.sessions += r.sessions; x.forms += r.enquiry_forms; m.set(r.landing_page, x); }
    return m; };
  const now = agg(from, to), prior = agg(priorFrom, priorTo);
  const months = (a: string, b: string) => { let n = 0; for (let m = a; m <= b; m = addMonthsIso(m, 1)) n++; return n; };
  const nNow = months(from, to), nPrior = months(priorFrom, priorTo);
  return [...new Set([...now.keys(), ...prior.keys()])].map((page) => {
    const a = now.get(page) ?? { sessions: 0, forms: 0 }, p = prior.get(page) ?? { sessions: 0, forms: 0 };
    const rate = pct(a.forms, a.sessions), priorRate = pct(p.forms, p.sessions);
    return { page, sessions: a.sessions, forms: a.forms, formRatePct: rate, priorSessionsPerMonth: Math.round(p.sessions / nPrior), sessionsPerMonth: Math.round(a.sessions / nNow),
      priorFormRatePct: priorRate, rateChangePts: rate !== null && priorRate !== null ? Math.round((rate - priorRate) * 10) / 10 : null,
      formsPerMonthChange: Math.round(a.forms / nNow - p.forms / nPrior) };
  }).sort((x, y) => Math.abs(y.formsPerMonthChange) - Math.abs(x.formsPerMonthChange));
}

/** Open stages and their ageing against target days; decisions and turnaround over [from,to]. */
export function stagePipeline(stages: StageRow[], defs: StageDef[], today: string, from: string, to: string) {
  return [...defs].sort((a, b) => a.order - b.order).map((d) => {
    const rows = stages.filter((s) => s.stage === d.key);
    const open = rows.filter((s) => !s.submitted_at && s.outcome !== "withdrawn");
    const awaitingDecision = rows.filter((s) => s.submitted_at && !s.decided_at && s.outcome !== "withdrawn");
    const overdue = open.filter((s) => daysBetween(s.sold_at, today) > d.targetDays);
    const waiting: Record<string, number> = {};
    for (const s of open) waiting[s.waiting_on ?? "in_progress"] = (waiting[s.waiting_on ?? "in_progress"] ?? 0) + 1;
    const submitted = rows.filter((s) => s.submitted_at && inMonths(s.submitted_at, from, to));
    const decided = rows.filter((s) => s.decided_at && inMonths(s.decided_at, from, to) && s.outcome !== "withdrawn");
    const positive = decided.filter((s) => s.outcome === "eligible" || s.outcome === "partial" || s.outcome === "refund_awarded").length;
    return {
      stage: d.key, name: d.name, targetDays: d.targetDays, sold: rows.filter((s) => inMonths(s.sold_at, from, to)).length,
      open: open.length, overdue: overdue.length, overduePct: pct(overdue.length, open.length), waiting, awaitingDecision: awaitingDecision.length,
      submitted: submitted.length, medianDaysToSubmit: median(submitted.map((s) => daysBetween(s.sold_at, s.submitted_at!))),
      decided: decided.length, successPct: pct(positive, decided.length),
      withdrawn: rows.filter((s) => s.outcome === "withdrawn" && s.decided_at && inMonths(s.decided_at, from, to)).length,
    };
  });
}

/** Share of `base`-stage sales in [from,to] that went on to buy `next` within `withinDays`. */
export function attachRate(stages: StageRow[], base: string, next: string, from: string, to: string, withinDays = 90) {
  const byCase = new Map<string, StageRow[]>();
  for (const s of stages) byCase.set(s.case_id, [...(byCase.get(s.case_id) ?? []), s]);
  const cohort = stages.filter((s) => s.stage === base && inMonths(s.sold_at, from, to));
  const took = cohort.filter((s) => (byCase.get(s.case_id) ?? []).some((x) => x.stage === next && daysBetween(s.sold_at, x.sold_at) <= withinDays)).length;
  return { n: cohort.length, took, pct: pct(took, cohort.length) };
}

/** Of `stage` decisions with `outcome` in [from,to], the share that bought `next` (e.g. ineligible → appeal). */
export function followOnRate(stages: StageRow[], stage: string, outcome: string, next: string, from: string, to: string) {
  const sold = new Set(stages.filter((s) => s.stage === next).map((s) => s.case_id));
  const base = stages.filter((s) => s.stage === stage && s.outcome === outcome && s.decided_at && inMonths(s.decided_at, from, to));
  const took = base.filter((s) => sold.has(s.case_id)).length;
  return { n: base.length, took, pct: pct(took, base.length) };
}

/** Order intake (fees on stages sold) by month and stage. */
export function orderIntake(stages: StageRow[], months: string[]) {
  return months.map((m) => {
    const rows = stages.filter((s) => monthOf(s.sold_at) === m);
    const byStage: Record<string, number> = {};
    for (const s of rows) byStage[s.stage] = (byStage[s.stage] ?? 0) + s.fee_pence;
    return { month: m, totalPence: rows.reduce((a, s) => a + s.fee_pence, 0), count: rows.length, byStage };
  });
}

/** Cases active at the end of a month. */
export const activeCasesAt = (cases: CaseRow[], month: string) => {
  const end = addMonthsIso(month, 1);
  return cases.filter((c) => c.opened_at < end && (!c.closed_at || c.closed_at >= end)).length;
};

export function complaintsRate(complaints: ComplaintRow[], cases: CaseRow[], month: string) {
  const n = complaints.filter((c) => monthOf(c.opened_at) === month).length;
  const active = activeCasesAt(cases, month);
  return { complaints: n, activeCases: active, per100: active ? Math.round((1000 * n * 100) / active) / 1000 : null, upheld: complaints.filter((c) => monthOf(c.opened_at) === month && c.upheld).length };
}

export function utilisation(cap: CapacityRow[], month: string) {
  return cap.filter((c) => c.month === month).map((c) => ({ team: c.team, fte: Number(c.fte), utilisationPct: pct(Number(c.productive_hours), Number(c.available_hours)) }));
}
