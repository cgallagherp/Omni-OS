// Deterministic retention, cost, execution, commercial and integration calculations.
import { addMonths, monthOf } from "./revenue";

const DAY = 86_400_000;
export const daysBetween = (a: string | Date, b: string | Date) =>
  Math.round((new Date(b).getTime() - new Date(a).getTime()) / DAY);
export const isoDay = (d: Date) => d.toISOString().slice(0, 10);

// ---------------------------------------------------------------------------
// Renewal risk — transparent, additive score (0–100) with named components
// ---------------------------------------------------------------------------
export interface UsageRow { month: string; customer_id: string; product_key: string; licensed_users: number; active_users: number; sessions: number }
export interface TicketRow { id: string; customer_id: string; opened_at: string; closed_at: string | null; priority: string; csat: number | null; escalated: boolean }

export interface RiskInputs { customerId: string; renewalDate: string | null; arrPence: number; usage: UsageRow[]; tickets: TicketRow[]; today: string; lastMonth: string }
export interface RiskScore {
  customerId: string; score: number; daysToRenewal: number | null; arrPence: number;
  components: { usageDecline: number; ticketTrend: number; serviceQuality: number; renewalProximity: number };
  signals: { activeUsersNow: number; activeUsersBefore: number; usageChangePct: number | null; severeTicketsRecent: number; severeTicketsPrior: number; escalations: number; lowCsat: number };
}

export function renewalRisk(i: RiskInputs): RiskScore {
  const sumActive = (m: string) => i.usage.filter((u) => u.month === m).reduce((s, u) => s + u.active_users, 0);
  const now = sumActive(i.lastMonth);
  const prior = [addMonths(i.lastMonth, -3), addMonths(i.lastMonth, -4), addMonths(i.lastMonth, -5)].map(sumActive);
  const before = prior.some((v) => v > 0) ? Math.round(prior.reduce((s, v) => s + v, 0) / prior.filter((v) => v > 0).length) : 0;
  const usageChangePct = before > 0 ? Math.round(((now - before) / before) * 1000) / 10 : null;
  // usage decline: 0 pts at ≥0%, 40 pts at ≤ −50%
  const usageDecline = usageChangePct === null ? 0 : Math.round(Math.min(40, Math.max(0, (-usageChangePct / 50) * 40)));

  const t = new Date(i.today).getTime();
  const within = (from: number, to: number) => (x: TicketRow) => { const o = new Date(x.opened_at).getTime(); return o > t - from * DAY && o <= t - to * DAY; };
  const severe = (x: TicketRow) => x.priority === "p1" || x.priority === "p2";
  const recent = i.tickets.filter(within(90, 0)).filter(severe).length;
  const prior90 = i.tickets.filter(within(180, 90)).filter(severe).length;
  const ticketTrend = Math.min(30, Math.max(0, (recent - prior90) * 6));
  const recentAll = i.tickets.filter(within(90, 0));
  const escalations = recentAll.filter((x) => x.escalated).length;
  const lowCsat = recentAll.filter((x) => x.csat !== null && x.csat <= 2).length;
  const serviceQuality = Math.min(15, escalations * 5 + lowCsat * 3);

  const daysToRenewal = i.renewalDate ? daysBetween(i.today, i.renewalDate) : null;
  const renewalProximity = daysToRenewal === null || daysToRenewal < 0 ? 0 : daysToRenewal <= 60 ? 15 : daysToRenewal <= 120 ? 10 : daysToRenewal <= 180 ? 5 : 0;

  const score = usageDecline + ticketTrend + serviceQuality + renewalProximity;
  return {
    customerId: i.customerId, score, daysToRenewal, arrPence: i.arrPence,
    components: { usageDecline, ticketTrend, serviceQuality, renewalProximity },
    signals: { activeUsersNow: now, activeUsersBefore: before, usageChangePct, severeTicketsRecent: recent, severeTicketsPrior: prior90, escalations, lowCsat },
  };
}

// ---------------------------------------------------------------------------
// Cost
// ---------------------------------------------------------------------------
export interface LedgerRow { month: string; cost_centre: string; category: string; supplier: string | null; amount_pence: number; description?: string | null }
export interface BudgetRow { month: string; cost_centre: string; category: string; amount_pence: number }

export interface Variance { key: string; actual: number; budget: number; variance: number; variancePct: number | null }

export function costVariance(ledger: LedgerRow[], budgets: BudgetRow[], months: string[], key: (r: { cost_centre: string; category: string }) => string): Variance[] {
  const act = new Map<string, number>(), bud = new Map<string, number>();
  for (const r of ledger) if (months.includes(r.month)) act.set(key(r), (act.get(key(r)) ?? 0) + r.amount_pence);
  for (const r of budgets) if (months.includes(r.month)) bud.set(key(r), (bud.get(key(r)) ?? 0) + r.amount_pence);
  return [...new Set([...act.keys(), ...bud.keys()])].map((k) => {
    const actual = act.get(k) ?? 0, budget = bud.get(k) ?? 0;
    return { key: k, actual, budget, variance: actual - budget, variancePct: budget === 0 ? null : Math.round(((actual - budget) / budget) * 1000) / 10 };
  }).sort((a, b) => b.variance - a.variance);
}

export function supplierChange(ledger: LedgerRow[], category: string, recent: string[], base: string[]) {
  const sum = (ms: string[]) => {
    const m = new Map<string, number>();
    for (const r of ledger) if (r.category === category && ms.includes(r.month)) m.set(r.supplier ?? "(none)", (m.get(r.supplier ?? "(none)") ?? 0) + r.amount_pence);
    return m;
  };
  const a = sum(base), b = sum(recent);
  return [...new Set([...a.keys(), ...b.keys()])].map((s) => {
    const before = Math.round((a.get(s) ?? 0) / Math.max(1, base.length));
    const after = Math.round((b.get(s) ?? 0) / Math.max(1, recent.length));
    return { supplier: s, monthlyBefore: before, monthlyAfter: after, change: after - before };
  }).sort((x, y) => y.change - x.change);
}

/** Ledger lines in the recent months that have no counterpart in the base months (new spend lines). */
export function newSpendLines(ledger: LedgerRow[], category: string, recent: string[], base: string[]) {
  const sig = (r: LedgerRow) => `${r.cost_centre}|${r.supplier}|${r.description ?? ""}`;
  const seen = new Set(ledger.filter((r) => r.category === category && base.includes(r.month)).map(sig));
  const m = new Map<string, { cost_centre: string; supplier: string | null; description: string | null; total: number; months: number }>();
  for (const r of ledger) {
    if (r.category !== category || !recent.includes(r.month) || seen.has(sig(r))) continue;
    const e = m.get(sig(r)) ?? { cost_centre: r.cost_centre, supplier: r.supplier, description: r.description ?? null, total: 0, months: 0 };
    e.total += r.amount_pence; e.months += 1; m.set(sig(r), e);
  }
  return [...m.values()].sort((a, b) => b.total - a.total);
}

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------
export interface MilestoneRow {
  id: string; key: string | null; item_id: string; title: string; owner_id: string | null; due_date: string; status: string;
  progress_pct: number; blocker: string | null; last_update_at: string | null; completed_at: string | null; original_due_date?: string | null;
}
export interface DependencyRow { milestone_id: string; depends_on: string }

export interface MilestoneHealth {
  id: string; title: string; daysLate: number; stale: boolean; daysSinceUpdate: number | null; blocked: boolean;
  blockedBy: { id: string; title: string; status: string; daysLate: number }[];
  downstream: { id: string; title: string; due_date: string }[];
  risk: "late" | "blocked" | "dependency_risk" | "stale" | "ok" | "done";
}

export function milestoneHealth(ms: MilestoneRow[], deps: DependencyRow[], today: string, staleDays: number): MilestoneHealth[] {
  const byId = new Map(ms.map((m) => [m.id, m]));
  const late = (m: MilestoneRow) => (m.status === "done" || m.status === "cancelled" ? 0 : Math.max(0, daysBetween(m.due_date, today)));
  return ms.map((m) => {
    const blockedBy = deps.filter((d) => d.milestone_id === m.id).map((d) => byId.get(d.depends_on)!).filter(Boolean)
      .filter((u) => u.status !== "done" && (u.status === "blocked" || late(u) > 0 || u.due_date > m.due_date))
      .map((u) => ({ id: u.id, title: u.title, status: u.status, daysLate: late(u) }));
    const downstream = deps.filter((d) => d.depends_on === m.id).map((d) => byId.get(d.milestone_id)!).filter(Boolean)
      .map((d) => ({ id: d.id, title: d.title, due_date: d.due_date }));
    const daysSinceUpdate = m.last_update_at ? daysBetween(m.last_update_at.slice(0, 10), today) : null;
    const open = m.status !== "done" && m.status !== "cancelled";
    const stale = open && (daysSinceUpdate === null || daysSinceUpdate > staleDays);
    const daysLate = late(m);
    const risk: MilestoneHealth["risk"] = !open ? "done" : daysLate > 0 ? "late" : m.status === "blocked" ? "blocked" : blockedBy.length ? "dependency_risk" : stale ? "stale" : "ok";
    return { id: m.id, title: m.title, daysLate, stale, daysSinceUpdate, blocked: m.status === "blocked", blockedBy, downstream, risk };
  });
}

export function milestonesOnTimePct(ms: MilestoneRow[], today: string, lookbackDays = 90): number | null {
  const relevant = ms.filter((m) => m.status !== "cancelled" && daysBetween(m.due_date, today) <= lookbackDays);
  if (!relevant.length) return null;
  const ok = relevant.filter((m) => m.status === "done" ? (!m.completed_at || m.completed_at <= m.due_date) : m.due_date >= today);
  return Math.round((ok.length / relevant.length) * 1000) / 10;
}

// ---------------------------------------------------------------------------
// Commercial
// ---------------------------------------------------------------------------
export interface DealRow { id: string; customer_id: string | null; name: string; kind: string; stage: string; amount_pence: number; close_date: string | null; owner_id: string | null; last_activity_at: string | null; closed: boolean; won: boolean | null }

export function pipelineCoverage(deals: DealRow[], today: string, quarterlyTargetPence: number) {
  const horizon = isoDay(new Date(new Date(today).getTime() + 90 * DAY));
  const open = deals.filter((d) => !d.closed && d.kind !== "renewal" && d.close_date && d.close_date >= today && d.close_date <= horizon);
  const total = open.reduce((s, d) => s + d.amount_pence, 0);
  return { openDeals: open.length, pipelinePence: total, targetPence: quarterlyTargetPence, coverage: quarterlyTargetPence ? Math.round((total / quarterlyTargetPence) * 100) / 100 : null };
}

export function staleDeals(deals: DealRow[], today: string, staleDays: number) {
  return deals.filter((d) => !d.closed && (!d.last_activity_at || daysBetween(d.last_activity_at.slice(0, 10), today) > staleDays))
    .map((d) => ({ ...d, daysSinceActivity: d.last_activity_at ? daysBetween(d.last_activity_at.slice(0, 10), today) : null }))
    .sort((a, b) => b.amount_pence - a.amount_pence);
}

// ---------------------------------------------------------------------------
// Integration (done ≠ complete; synergies count verified actuals only)
// ---------------------------------------------------------------------------
export interface IntegrationItemRow { id: string; acquisition_id: string; key: string; workstream: string; title: string; owner_id: string | null; due_date: string; status: string; criteria_verified: boolean; human_only: boolean; depends_on: string[] }

export function integrationHealth(items: IntegrationItemRow[], today: string) {
  const byKey = new Map(items.map((i) => [i.key, i]));
  const open = (i: IntegrationItemRow) => i.status !== "done" && i.status !== "cancelled";
  const overdue = items.filter((i) => open(i) && i.due_date < today).map((i) => ({ ...i, daysLate: daysBetween(i.due_date, today) }));
  const unverified = items.filter((i) => i.status === "done" && !i.criteria_verified);
  const dependencyRisk = items.filter((i) => open(i) && i.depends_on.some((k) => { const u = byKey.get(k); return u && open(u) && (u.due_date < today || u.due_date > i.due_date || u.status === "blocked"); }));
  const complete = items.filter((i) => i.status === "done" && i.criteria_verified).length;
  return { total: items.length, complete, completePct: items.length ? Math.round((complete / items.length) * 1000) / 10 : null, overdue, unverified, dependencyRisk };
}

// ---------------------------------------------------------------------------
// KPI status. Missing data is "not reported", never on track.
// ---------------------------------------------------------------------------
export type KpiStatus = "on_track" | "at_risk" | "off_track" | "not_reported";
export function kpiStatus(actual: number | null | undefined, target: number | null | undefined, direction: "higher" | "lower", tolerancePct: number): KpiStatus {
  if (actual === null || actual === undefined || Number.isNaN(actual)) return "not_reported";
  if (target === null || target === undefined) return "on_track";
  if (target === 0) {
    // absolute tolerance when the target is zero
    const over = direction === "lower" ? actual : -actual;
    return over <= 0 ? "on_track" : over <= tolerancePct ? "at_risk" : "off_track";
  }
  const gap = direction === "higher" ? (target - actual) / Math.abs(target) : (actual - target) / Math.abs(target);
  if (gap <= 0) return "on_track";
  return gap * 100 <= tolerancePct ? "at_risk" : "off_track";
}

export { monthOf };
