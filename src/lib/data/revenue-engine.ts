// Server-side read model for the Revenue Engine screens (claims-services business model, e.g.
// Compass CHC). Reads governed data with the web role (os_app, select only) through the shared
// business snapshot and composes the pure metric functions in src/lib/metrics/claims*.ts and
// calls.ts. The small helpers below only group or slice rows for display — every rate, lift,
// significance test and KPI value comes from the metric layer, never from a model.
import "server-only";
import { cache } from "react";
import { notFound, redirect } from "next/navigation";
import { pool, q, one } from "@/lib/db";
import { loadIntel, str, type SearchParams } from "@/lib/data/intelligence";
import type { Business } from "@/lib/data/business";
import {
  addMonthsIso, attachRate, daysBetween, followOnRate, funnelByMonth, lastMatureCohort, median, monthOf, stagePipeline,
  type CaseRow, type StageDef, type StageRow,
} from "@/lib/metrics/claims";
import { callConverted, type CallLabels, type LabelledCall, type Script, type Turn } from "@/lib/metrics/calls";
import { enquiriesAsOf, stagesAsOf } from "@/lib/metrics/claims-kpis";
import { computeKpi, type KpiDef } from "@/lib/metrics/kpis";
import { kpiStatus } from "@/lib/metrics/operating";
import { revenueMonth } from "@/lib/metrics/finance";
import { monthLabel } from "@/lib/metrics/intelligence";
import { monthsBetween } from "@/lib/metrics/revenue";

export const ENGINE_PATH = "revenue-engine";
export const isClaims = (b: Pick<Business, "kind">) => b.kind === "claims_services";

/** Business snapshot "as of" the close of `month`: same rule the KPI history backfill uses. */
export function asOfMonth(b: Business, month: string): Business {
  if (month >= b.lastMonth) return b;
  const next = addMonthsIso(month, 1);
  const today = b.today < next ? b.today : `${next.slice(0, 8)}10`;
  return {
    ...b, lastMonth: month, today,
    ledger: b.ledger.filter((l) => l.month <= month), headcount: b.headcount.filter((h) => h.month <= month),
    finance: b.finance.filter((f) => f.month <= month || f.scenario === "budget"),
    claims: { ...b.claims, web: b.claims.web.filter((w) => w.month <= month), spend: b.claims.spend.filter((s) => s.month <= month), capacity: b.claims.capacity.filter((c) => c.month <= month) },
  };
}

export interface SourceInfo { key: string; name: string; mode: string; last_sync_at: string | null }

/** Data-source label for a figure: "Google Analytics 4 (simulated)" while the source is simulated. */
export function sourceLabel(sources: SourceInfo[], key: string, fallback: string) {
  const s = sources.find((x) => x.key === key);
  if (!s) return { label: `${fallback} (not connected)`, simulated: false, mode: "missing" };
  const simulated = s.mode === "simulated";
  return { label: simulated ? `${s.name} (simulated)` : s.mode === "disabled" ? `${s.name} (disabled)` : s.name, simulated, mode: s.mode };
}

/**
 * The Revenue Engine context for a page: auth, snapshot, months with data and the selected month
 * (?end=YYYY-MM, default the last closed month). Non-claims companies are sent to Revenue Intelligence.
 */
export const loadEngine = cache(async (slug: string) => {
  const i = await loadIntel(slug);
  const b = i.b;
  if (!isClaims(b)) redirect(`/c/${slug}/revenue`);
  const engine = b.claims.engine;
  if (!engine) notFound();
  const sources = await q<SourceInfo>(pool("app"), "select key, name, mode, last_sync_at::text from data_sources order by key");
  const fy = await one<{ fiscal_year_start_month: number | null }>(pool("app"), "select fiscal_year_start_month from companies");
  const webMonths = [...new Set(b.claims.web.map((w) => w.month))].sort();
  const firstMonth = webMonths[0] ?? monthOf(b.claims.enquiries[0]?.received_at ?? b.lastMonth);
  const months = monthsBetween(firstMonth, b.lastMonth);
  const stageDefs: StageDef[] = [...engine.stages].sort((a, z) => a.order - z.order);
  const channelName = (k: string | null) => (k ? engine.channels.find((c) => c.key === k)?.name ?? k.replace(/_/g, " ") : "Unknown");
  const stageName = (k: string) => stageDefs.find((s) => s.key === k)?.name ?? k.replace(/_/g, " ");
  const teamName = (k: string | null) => (k ? engine.teams.find((t) => t.key === k)?.name ?? k.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()) : "Unknown");
  return {
    ...i, engine, sources, months, firstMonth, stageDefs, channelName, stageName, teamName,
    path: `${i.base}/${ENGINE_PATH}`,
    fiscalStartMonth: fy?.fiscal_year_start_month ?? 1,
    enquiries: enquiriesAsOf(b), stages: stagesAsOf(b),
    synthetic: b.synthetic,
    minSample: b.thresholds.minSample,
    windowDays: engine.conversionWindowDays,
  };
});
export type Engine = Awaited<ReturnType<typeof loadEngine>>;

/** Selected month (?end=YYYY-MM) and the three months before it. */
export function engineMonth(e: Engine, sp: SearchParams) {
  const choices = e.months.slice(3).reverse();
  const want = str(sp.end);
  const m = want && choices.includes(`${want}-01`) ? `${want}-01` : choices[0] ?? e.b.lastMonth;
  const prior = [addMonthsIso(m, -3), addMonthsIso(m, -2), addMonthsIso(m, -1)];
  const snap = asOfMonth(e.b, m);
  return { m, prior, choices, snap, label: monthLabel(m, true), priorLabel: `${monthLabel(prior[0])}–${monthLabel(prior[2])}` };
}

const avg = (xs: (number | null)[]) => { const v = xs.filter((x): x is number => x !== null); return v.length ? Math.round((v.reduce((a, x) => a + x, 0) / v.length) * 10) / 10 : null; };

// ---------------------------------------------------------------------------
// Headline KPIs (definitions and targets from the metrics table; values from the KPI calcs)
// ---------------------------------------------------------------------------
const DEFS_SQL = `select key, name,
    case unit when 'currency' then 'gbp' when 'percent' then 'pct' when 'number' then 'count' else unit::text end unit,
    case direction when 'lower_is_better' then 'lower' else 'higher' end direction, calc,
    target_value * case when unit = 'currency' then 100 else 1 end target, tolerance_pct, frequency::text frequency
  from metrics where calc is not null and not archived order by sort_order`;

/** The revenue engine's headline measures, in display order (by calc, so keys may differ per company). */
export const HEADLINE_CALCS = [
  "leads.enquiries_month", "leads.cost_per_enquiry", "sales.enquiry_to_signed", "sales.stage1_sales_month",
  "sales.advocacy_attach", "sales.order_intake_month", "finance.revenue_month", "clients.success_rate",
];

export async function headlineKpis(e: Engine, m: string, prior: string[], calcs = HEADLINE_CALCS) {
  const defs = (await q<KpiDef>(pool("app"), DEFS_SQL)).filter((d) => calcs.includes(d.calc)).sort((a, z) => calcs.indexOf(a.calc) - calcs.indexOf(z.calc));
  const cur = asOfMonth(e.b, m);
  const before = prior.map((p) => asOfMonth(e.b, p));
  return defs.map((d) => {
    const v = computeKpi(d, cur);
    return { ...d, actual: v.actual, target: v.target, status: kpiStatus(v.actual, v.target, d.direction, d.tolerance_pct), priorAvg: avg(before.map((x) => computeKpi(d, x).actual)) };
  });
}

// ---------------------------------------------------------------------------
// Funnel cohorts
// ---------------------------------------------------------------------------
export function funnelCohorts(e: Engine, months: string[], today: string) {
  const es = e.enquiries.filter((x) => x.received_at.slice(0, 10) <= today).map((x) => ({
    ...x, assessed_at: x.assessed_at && x.assessed_at.slice(0, 10) <= today ? x.assessed_at : null,
    proposal_at: x.proposal_at && x.proposal_at.slice(0, 10) <= today ? x.proposal_at : null,
    signed_at: x.signed_at && x.signed_at.slice(0, 10) <= today ? x.signed_at : null,
  }));
  return funnelByMonth(es, months, today, e.windowDays).map((r) => ({ ...r, daysObserved: Math.max(0, daysBetween(addMonthsIso(r.month, 1), today)) }));
}
export { lastMatureCohort };

// ---------------------------------------------------------------------------
// Pipeline
// ---------------------------------------------------------------------------
/** Snapshot date for open-stage measures in month `m`: today for the latest month, else month end. */
export function snapshotDate(e: Engine, m: string) {
  if (m >= e.b.lastMonth) return e.b.today;
  const end = new Date(Date.parse(addMonthsIso(m, 1)) - 86_400_000).toISOString().slice(0, 10);
  return end;
}

/** Stages as they stood at `date` (later events ignored). */
export function stagesAt(e: Engine, date: string): StageRow[] {
  return stagesAsOf({ ...e.b, today: date });
}

/** Cases and their ICB region as they stood at `date`. */
export function casesAt(e: Engine, date: string): CaseRow[] {
  return e.b.claims.cases.filter((c) => c.opened_at <= date).map((c) => ({ ...c, closed_at: c.closed_at && c.closed_at <= date ? c.closed_at : null }));
}

/** stagePipeline per ICB region, summed over stages, with the advocacy (DST) stage picked out. */
export function regionPipeline(e: Engine, stages: StageRow[], date: string, from: string, to: string) {
  const region = new Map(e.b.claims.cases.map((c) => [c.id, c.region ?? "Unknown"]));
  const regions = [...new Set(stages.map((s) => region.get(s.case_id) ?? "Unknown"))].sort();
  const dstStage = e.stageDefs.find((s) => s.key === "advocacy") ?? e.stageDefs[1] ?? e.stageDefs[0];
  return regions.map((r) => {
    const p = stagePipeline(stages.filter((s) => (region.get(s.case_id) ?? "Unknown") === r), e.stageDefs, date, from, to);
    const sum = (k: "open" | "overdue" | "awaitingDecision" | "decided" | "sold") => p.reduce((a, x) => a + x[k], 0);
    const decided = sum("decided");
    const positive = p.reduce((a, x) => a + (x.successPct !== null ? Math.round((x.successPct * x.decided) / 100) : 0), 0);
    const dst = p.find((x) => x.stage === dstStage?.key);
    return {
      region: r, open: sum("open"), overdue: sum("overdue"), overduePct: sum("open") ? Math.round((1000 * sum("overdue")) / sum("open")) / 10 : null,
      awaitingDecision: sum("awaitingDecision"), sold: sum("sold"), decided, successPct: decided ? Math.round((1000 * positive) / decided) / 10 : null,
      dstOpen: dst?.open ?? 0, dstOverdue: dst?.overdue ?? 0, dstOverduePct: dst?.overduePct ?? null, dstMedianDays: dst?.medianDaysToSubmit ?? null, dstSubmitted: dst?.submitted ?? 0,
    };
  }).sort((a, z) => (z.overduePct ?? -1) - (a.overduePct ?? -1));
}
export const DST_STAGE_HINT = "advocacy";

export const AGE_BANDS = [
  { key: "0-30", label: "0–30 d", min: 0, max: 30 }, { key: "31-60", label: "31–60 d", min: 31, max: 60 },
  { key: "61-90", label: "61–90 d", min: 61, max: 90 }, { key: "91-150", label: "91–150 d", min: 91, max: 150 },
  { key: "151-240", label: "151–240 d", min: 151, max: 240 }, { key: "241+", label: "Over 240 d", min: 241, max: Infinity },
] as const;

/** Open (not yet submitted, not withdrawn) stages by days since sold, per stage. */
export function ageing(e: Engine, stages: StageRow[], date: string) {
  return e.stageDefs.map((d) => {
    const open = stages.filter((s) => s.stage === d.key && !s.submitted_at && s.outcome !== "withdrawn");
    const ages = open.map((s) => daysBetween(s.sold_at, date));
    return {
      stage: d.key, name: d.name, targetDays: d.targetDays, open: open.length, medianAge: median(ages),
      bands: AGE_BANDS.map((band) => ({ ...band, n: ages.filter((a) => a >= band.min && a <= band.max).length, pastTarget: band.min > d.targetDays })),
    };
  });
}

/** Attach and follow-on rates: stage 1 → advocacy by monthly cohort, and every configured follow-on (ineligible → appeal). */
export function upsell(e: Engine, stages: StageRow[], date: string, months: string[], within = 90) {
  const base = e.stageDefs[0]?.key ?? "stage1_report", next = e.stageDefs.find((s) => s.key === "advocacy")?.key ?? e.stageDefs[1]?.key ?? base;
  const attach = months.map((m) => ({ month: m, ...attachRate(stages, base, next, m, m, within), mature: daysBetween(addMonthsIso(m, 1), date) >= within }));
  const follows = e.stageDefs.filter((s) => s.follows && s.follows.outcome !== "any").map((s) => ({
    from: s.follows!.stage, outcome: s.follows!.outcome, to: s.key,
    label: `${e.stageName(s.follows!.stage)} ${s.follows!.outcome} → ${s.name}`,
    byMonth: months.map((m) => ({ month: m, ...followOnRate(stages, s.follows!.stage, s.follows!.outcome, s.key, m, m) })),
  }));
  return { base, next, within, attach, follows };
}

// ---------------------------------------------------------------------------
// Fee income (finance system) and order intake
// ---------------------------------------------------------------------------
export function financeLines(b: Business) {
  const order = ["stage1_fees", "advocacy_fees", "appeal_fees", "retrospective_fees"];
  return [...new Set(b.finance.map((f) => f.line))].sort((a, z) => (order.indexOf(a) < 0 ? 99 : order.indexOf(a)) - (order.indexOf(z) < 0 ? 99 : order.indexOf(z)) || a.localeCompare(z));
}
const LINE_LABEL: Record<string, string> = { stage1_fees: "Stage 1 fees", advocacy_fees: "Advocacy fees", appeal_fees: "Appeal fees", retrospective_fees: "Retrospective fees" };
/** Display name of a finance revenue line. */
export const lineLabel = (l: string) => LINE_LABEL[l] ?? l.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
const sumLine = (b: Business, line: string, months: string[], scenario: "actual" | "budget") => {
  const rows = b.finance.filter((f) => f.line === line && f.scenario === scenario && months.includes(f.month));
  return rows.length ? rows.reduce((a, f) => a + f.amount_pence, 0) : null;
};
/** Actual vs budget by finance line for the month and the fiscal year to date. */
export function feeIncome(b: Business, m: string, fiscalStartMonth = 1) {
  const fyStart = `${Number(m.slice(5, 7)) >= fiscalStartMonth ? m.slice(0, 4) : Number(m.slice(0, 4)) - 1}-${String(fiscalStartMonth).padStart(2, "0")}-01`;
  const ytd = monthsBetween(fyStart, m);
  const lines = financeLines(b).map((line) => {
    const a = sumLine(b, line, [m], "actual"), bu = sumLine(b, line, [m], "budget");
    const ya = sumLine(b, line, ytd, "actual"), yb = sumLine(b, line, ytd, "budget");
    return { line, actual: a, budget: bu, variance: a !== null && bu !== null ? a - bu : null, variancePct: a !== null && bu ? Math.round((1000 * (a - bu)) / bu) / 10 : null,
      ytdActual: ya, ytdBudget: yb, ytdVariance: ya !== null && yb !== null ? ya - yb : null, ytdVariancePct: ya !== null && yb ? Math.round((1000 * (ya - yb)) / yb) / 10 : null };
  });
  const tot = (k: "actual" | "budget" | "ytdActual" | "ytdBudget") => (lines.some((l) => l[k] !== null) ? lines.reduce((a, l) => a + (l[k] ?? 0), 0) : null);
  return { ytdLabel: `${monthLabel(fyStart)}–${monthLabel(m)}`, lines, total: { actual: tot("actual"), budget: tot("budget"), ytdActual: tot("ytdActual"), ytdBudget: tot("ytdBudget") } };
}
export function feeIncomeSeries(b: Business, months: string[]) {
  const lines = financeLines(b);
  return months.map((m) => {
    const row: Record<string, number | null | string> = { month: m, budget: revenueMonth(b.finance, m, "budget"), total: revenueMonth(b.finance, m, "actual") };
    for (const l of lines) row[l] = sumLine(b, l, [m], "actual");
    return row;
  });
}

/** Fee income per FTE (annualised) and operating cost to fee income — the claims-model productivity ratios. */
export function incomeProductivity(b: Business, months: string[]) {
  return months.map((m) => {
    const income = revenueMonth(b.finance, m, "actual");
    const fte = b.headcount.filter((h) => h.month === m).reduce((a, h) => a + Number(h.fte), 0);
    const cost = b.ledger.filter((l) => l.month === m).reduce((a, l) => a + l.amount_pence, 0);
    return { month: m, income, fte, incomePerFte: income !== null && fte ? Math.round((income * 12) / fte) : null, costToIncomePct: income ? Math.round((1000 * cost) / income) / 10 : null };
  });
}

// ---------------------------------------------------------------------------
// Calls
// ---------------------------------------------------------------------------
export function pickScript(e: Engine, sp: SearchParams): (Script & { id: string }) | null {
  const want = str(sp.script);
  return e.b.claims.scripts.find((s) => s.key === want) ?? e.b.claims.scripts.find((s) => s.callType === "first_call") ?? e.b.claims.scripts[0] ?? null;
}
/** Labelled calls started by `date`, with conversion re-evaluated as it stood then (no hindsight for past months). */
export function callsAsOf(e: Engine, date: string): LabelledCall[] {
  if (date >= e.b.today) return e.b.claims.calls;
  const signed = new Map(e.b.claims.enquiries.map((x) => [x.id, x.signed_at]));
  return e.b.claims.calls.filter((c) => c.started_at.slice(0, 10) <= date).map((c) => {
    const s = c.enquiry_id ? signed.get(c.enquiry_id) ?? null : null;
    return { ...c, converted: callConverted(c.started_at, s && s.slice(0, 10) <= date ? s : null, date, e.windowDays) };
  });
}
export const callsIn = (calls: LabelledCall[], from: string, to: string) => calls.filter((c) => { const mo = monthOf(c.started_at); return mo >= from && mo <= to; });

export interface CallDetail {
  id: string; started_at: string; call_type: string; team: string | null; duration_s: number; direction: string; outcome: string | null;
  channel: string | null; converted: boolean | null; transcript: Turn[] | null; redacted: boolean | null; synthetic: boolean;
  labels: CallLabels | null; labeller: string | null; assessed_at: string | null; script: (Script & { id: string }) | null;
}

/** One call with its redacted transcript and its labels against the active script. No advisor identity is held. */
export async function loadCall(e: Engine, id: string): Promise<CallDetail | null> {
  const r = await one<{ id: string; started_at: Date; call_type: string; team: string | null; duration_s: number; direction: string; outcome: string | null; channel: string | null; signed_at: Date | null;
    transcript: Turn[] | null; redacted: boolean | null; synthetic: boolean; steps: CallLabels["steps"] | null; features: CallLabels["features"] | null; labeller: string | null; assessed_at: Date | null; script_id: string | null }>(pool("app"),
    `select c.id, c.started_at, c.call_type, c.team, c.duration_s, c.direction, c.outcome, e.channel, e.signed_at, t.transcript, t.redacted, c.synthetic,
            a.steps, a.features, a.labeller, a.assessed_at, a.script_id
       from calls c left join enquiries e on e.id = c.enquiry_id left join call_transcripts t on t.call_id = c.id
       left join lateral (select a.* from call_assessments a join call_scripts s on s.id = a.script_id and s.active and s.call_type = c.call_type
                          where a.call_id = c.id order by s.version desc limit 1) a on true
      where c.id = $1 and c.started_at <= $2::date + 1`, [id, e.b.today]);
  if (!r) return null;
  const started = r.started_at.toISOString();
  return {
    id: r.id, started_at: started, call_type: r.call_type, team: r.team, duration_s: r.duration_s, direction: r.direction, outcome: r.outcome, channel: r.channel,
    converted: callConverted(started, r.signed_at ? r.signed_at.toISOString() : null, e.b.today, e.windowDays),
    transcript: r.transcript, redacted: r.redacted, synthetic: r.synthetic,
    labels: r.steps ? { steps: r.steps, features: r.features ?? {} } : null, labeller: r.labeller, assessed_at: r.assessed_at ? r.assessed_at.toISOString() : null,
    script: e.b.claims.scripts.find((s) => s.id === r.script_id) ?? e.b.claims.scripts.find((s) => s.callType === r.call_type) ?? null,
  };
}

const norm = (s: string) => s.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, " ");
/** For display only: the first advisor turn that contains one of a step's cues (where the label was evidenced). */
export function evidenceTurns(turns: Turn[], script: Script): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of script.steps) {
    const i = turns.findIndex((t) => t.speaker === "advisor" && s.cues.some((c) => norm(t.text).includes(norm(c))));
    if (i >= 0) out[s.key] = i;
  }
  return out;
}

export { avg };
