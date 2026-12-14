// KPI calcs for the claims-services model. Each is evaluated "as of" b.today with b.lastMonth as
// the last closed month, so the same function produces honest history when backfilled (events
// after the as-of date are ignored, never assumed).
import type { Business } from "../data/business";
import { activeCasesAt, addMonthsIso, attachRate, funnel, lastMatureCohort, median, daysBetween, monthOf, stagePipeline, type EnquiryRow, type StageRow } from "./claims";
import { scriptAdherence } from "./calls";

const after = (d: string | null, asOf: string) => (d && d.slice(0, 10) > asOf ? null : d);
export function enquiriesAsOf(b: Business): EnquiryRow[] {
  return b.claims.enquiries.filter((e) => e.received_at.slice(0, 10) <= b.today)
    .map((e) => ({ ...e, assessed_at: after(e.assessed_at, b.today), proposal_at: after(e.proposal_at, b.today), signed_at: after(e.signed_at, b.today) }));
}
export function stagesAsOf(b: Business): StageRow[] {
  return b.claims.stages.filter((s) => s.sold_at <= b.today).map((s) => {
    const submitted_at = after(s.submitted_at, b.today), decided_at = after(s.decided_at, b.today);
    return { ...s, started_at: after(s.started_at, b.today), submitted_at, decided_at, outcome: decided_at ? s.outcome : null };
  });
}

const inMonth = (d: string | null, m: string) => !!d && monthOf(d) === m;

export const CLAIMS_CALCS: Record<string, (b: Business) => number | null> = {
  "leads.enquiries_month": (b) => (b.claims.engine ? b.claims.enquiries.filter((e) => inMonth(e.received_at, b.lastMonth)).length || null : null),
  "leads.cost_per_enquiry": (b) => {
    const spend = b.claims.spend.filter((s) => s.month === b.lastMonth);
    const n = b.claims.enquiries.filter((e) => inMonth(e.received_at, b.lastMonth)).length;
    return spend.length && n ? Math.round(spend.reduce((a, s) => a + s.amount_pence, 0) / n) : null;
  },
  "sales.enquiry_to_signed": (b) => {
    if (!b.claims.engine) return null;
    const m = lastMatureCohort(b.lastMonth, b.today, b.claims.engine.conversionWindowDays);
    return funnel(enquiriesAsOf(b), m, m).signedPct;
  },
  "sales.stage1_sales_month": (b) => (b.claims.engine ? b.claims.stages.filter((s) => s.stage === "stage1_report" && inMonth(s.sold_at, b.lastMonth)).length || null : null),
  "sales.advocacy_attach": (b) => {
    if (!b.claims.engine) return null;
    // cohorts need 90 days to show their attach; use the three latest that have had them
    let to = b.lastMonth; while (daysBetween(addMonthsIso(to, 1), b.today) < 90) to = addMonthsIso(to, -1);
    const r = attachRate(stagesAsOf(b), "stage1_report", "advocacy", addMonthsIso(to, -2), to, 90);
    return r.n >= b.thresholds.minSample ? r.pct : null;
  },
  "sales.script_adherence": (b) => {
    const script = b.claims.scripts.find((s) => s.callType === "first_call") ?? b.claims.scripts[0];
    if (!script) return null;
    const row = scriptAdherence(b.claims.calls.filter((c) => c.started_at.slice(0, 10) <= b.today), script, [b.lastMonth])[0];
    return row.calls >= b.thresholds.minSample ? row.requiredCoveragePct : null;
  },
  "sales.order_intake_month": (b) => {
    const rows = b.claims.stages.filter((s) => inMonth(s.sold_at, b.lastMonth));
    return rows.length ? rows.reduce((a, s) => a + s.fee_pence, 0) : null;
  },
  "delivery.stage1_days": (b) => median(stagesAsOf(b).filter((s) => s.stage === "stage1_report" && inMonth(s.submitted_at, b.lastMonth)).map((s) => daysBetween(s.sold_at, s.submitted_at!))),
  "delivery.overdue_stages_pct": (b) => {
    const defs = b.claims.engine?.stages ?? [];
    if (!defs.length) return null;
    const p = stagePipeline(stagesAsOf(b), defs, b.today, b.lastMonth, b.lastMonth);
    const open = p.reduce((a, s) => a + s.open, 0), overdue = p.reduce((a, s) => a + s.overdue, 0);
    return open ? Math.round((1000 * overdue) / open) / 10 : null;
  },
  "delivery.utilisation": (b) => {
    const rows = b.claims.capacity.filter((c) => c.month === b.lastMonth && c.team !== "management");
    const avail = rows.reduce((a, c) => a + Number(c.available_hours), 0);
    return avail ? Math.round((1000 * rows.reduce((a, c) => a + Number(c.productive_hours), 0)) / avail) / 10 : null;
  },
  "clients.success_rate": (b) => {
    if (!b.claims.engine) return null;
    const from = addMonthsIso(b.lastMonth, -2);
    const d = stagesAsOf(b).filter((s) => s.stage === "stage1_report" && s.decided_at && monthOf(s.decided_at) >= from && monthOf(s.decided_at) <= b.lastMonth && (s.outcome === "eligible" || s.outcome === "ineligible"));
    return d.length >= b.thresholds.minSample ? Math.round((1000 * d.filter((s) => s.outcome === "eligible").length) / d.length) / 10 : null;
  },
  "clients.complaints_per_100": (b) => {
    if (!b.claims.engine) return null;
    const n = b.claims.complaints.filter((c) => inMonth(c.opened_at, b.lastMonth)).length;
    const active = activeCasesAt(b.claims.cases.filter((c) => c.opened_at <= b.today).map((c) => ({ ...c, closed_at: after(c.closed_at, b.today) })), b.lastMonth);
    return active ? Math.round((100 * n * 100) / active) / 100 : null;
  },
};

/** Claims calcs that are meaningful for past months (backfill). */
export const CLAIMS_HISTORIC = new Set(Object.keys(CLAIMS_CALCS).filter((k) => k !== "delivery.overdue_stages_pct"));
