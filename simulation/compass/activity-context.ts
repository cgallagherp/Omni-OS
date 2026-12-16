// Shared context for the SIMULATED Compass CHC management activity (see activity.ts).
// Loads what the activity is built on — people, KPIs and their values, the Flight Plan — and
// provides date helpers relative to "today", so every record is dated relative to when the
// demonstration is set up and nothing is dated in the future unless it is scheduled.
import type pg from "pg";
import { buildMetricView, type MetricView } from "../../src/lib/domain/metric-view";
import { lastCompletedPeriod } from "../../src/lib/domain/metrics";
import { weekStartOf } from "../../src/lib/domain/weekly-scorecard";

export interface MetricRow {
  id: string;
  key: string;
  name: string;
  unit: "currency" | "percent" | "number" | "days" | "ratio" | "score";
  decimals: number;
  direction: "higher_is_better" | "lower_is_better" | "range";
  frequency: "weekly" | "monthly";
  target_value: number | null;
  target_min: number | null;
  target_max: number | null;
  tolerance_pct: number;
  owner_id: string;
  is_key: boolean;
  in_weekly_scorecard: boolean;
  sort_order: number;
  comparable_key: string | null;
}
export interface ValueRow { id: string; metric_id: string; period_start: string; value: number | null; target: number | null; note: string | null }
export interface PriorityRow { id: string; key: string | null; title: string; status: string; progress: number; owner_id: string; due_date: string | null; outcome: string | null; quarter_id: string; annual_goal_id: string }
export interface QuarterRow { id: string; year: number; quarter: number; start_date: string; end_date: string; status: string; approved_at: string | null }

/** A record whose audit entries are dated when the event happened, not when the demo was loaded. */
export interface Backdate { entityId: string; at: string }

export interface Ctx {
  db: pg.ClientBase;
  today: string;
  company: { id: string; name: string; currency: string; fyStartMonth: number; brandColor: string | null };
  person: (key: string) => string;
  name: (crewId: string) => string;
  userOf: (crewId: string) => string | null;
  user: (personKey: string) => string;
  leadership: string[];
  metric: (key: string) => MetricRow;
  metrics: MetricRow[];
  values: ValueRow[];
  priority: (key: string) => PriorityRow;
  activePriorities: PriorityRow[];
  milestone: (key: string) => { id: string; title: string; status: string; due_date: string | null; priority_id: string };
  goal: (key: string) => string;
  outcome: (key: string) => string;
  activeQuarter: QuarterRow;
  /** Weekly ELT dates: index 0 is the latest held meeting, 1 the next (scheduled) one. */
  week: (k: number) => string;
  firstWeek: number;
  /** The offsite that approved the active quarter, and the start of the operating system (completion). */
  offsite: string;
  opStart: string;
  backdates: Backdate[];
  log: (m: string) => void;
}

export const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
export const addMonthsIso = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1)).toISOString().slice(0, 10);
};
export const monthStart = (iso: string) => `${iso.slice(0, 7)}-01`;
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
/** A UK local time on a date, as a timestamptz literal Postgres understands. */
export const at = (date: string, time = "09:00") => `${date} ${time}:00 Europe/London`;
/** The weekday (0 = Sunday … 4 = Thursday) on or after `iso`. */
export const onOrAfter = (iso: string, dow: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  return addDays(iso, (dow - d.getUTCDay() + 7) % 7);
};
/** The n-th weekday of a month (e.g. the third Thursday). */
export const nthWeekday = (month: string, dow: number, n: number) => addDays(onOrAfter(monthStart(month), dow), 7 * (n - 1));
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const monthName = (iso: string) => `${MONTH_NAMES[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}`;
export const shortMonth = (iso: string) => MONTH_NAMES[+iso.slice(5, 7) - 1].slice(0, 3);

export function money(n: number | null | undefined): string {
  if (n === null || n === undefined) return "not reported";
  const a = Math.abs(n);
  const s = a >= 1_000_000 ? `£${(a / 1_000_000).toFixed(2)}m` : a >= 1000 ? `£${Math.round(a / 1000)}k` : `£${Math.round(a)}`;
  return n < 0 ? `−${s}` : s;
}

/** Insert a row and return its id. JSON values are passed as JSON. */
export async function ins(db: pg.ClientBase, table: string, row: Record<string, unknown>): Promise<string> {
  const cols = Object.keys(row).filter((k) => row[k] !== undefined);
  const vals = cols.map((k) => {
    const v = row[k];
    return v !== null && typeof v === "object" && !(v instanceof Date) ? JSON.stringify(v) : v;
  });
  const res = await db.query(`insert into ${table} (${cols.join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")}) returning id`, vals);
  return res.rows[0]?.id as string;
}

export async function count(db: pg.ClientBase, sql: string, params: unknown[] = []): Promise<number> {
  return Number((await db.query(sql, params)).rows[0]?.n ?? 0);
}

export async function loadCtx(db: pg.ClientBase, personId: Map<string, string>, today: string): Promise<Ctx | null> {
  const company = (await db.query(`select c.id, c.name, c.currency, c.fiscal_year_start_month fy, c.is_demo, b.primary_color
    from companies c left join company_branding b on true limit 1`)).rows[0];
  if (!company?.is_demo) return null;
  const crew = (await db.query("select id, full_name, is_leadership, is_open_seat, active from crew_members order by sort_order")).rows as { id: string; full_name: string; is_leadership: boolean; is_open_seat: boolean; active: boolean }[];
  const users = (await db.query("select id, person_id from users where person_id is not null")).rows as { id: string; person_id: string }[];
  const metrics = (await db.query(`select id, key, name, unit, decimals, direction, frequency, target_value::float8, target_min::float8, target_max::float8,
    tolerance_pct::float8, owner_id, is_key, in_weekly_scorecard, sort_order, comparable_key from metrics where not archived order by sort_order`)).rows as MetricRow[];
  const values = (await db.query(`select id, metric_id, to_char(period_start, 'YYYY-MM-DD') period_start, value::float8, target::float8, note from metric_values order by period_start`)).rows as ValueRow[];
  const quarter = (await db.query(`select id, year, quarter, to_char(start_date,'YYYY-MM-DD') start_date, to_char(end_date,'YYYY-MM-DD') end_date, status, approved_at
    from quarters where status = 'active' order by start_date desc limit 1`)).rows[0] as QuarterRow | undefined;
  if (!quarter) return null;
  const priorities = (await db.query(`select id, key, title, status, progress, owner_id, to_char(due_date,'YYYY-MM-DD') due_date, outcome, quarter_id, annual_goal_id
    from quarterly_priorities order by sort_order`)).rows as PriorityRow[];
  const milestones = (await db.query(`select id, key, title, status, to_char(due_date,'YYYY-MM-DD') due_date, priority_id from priority_milestones`)).rows;
  const goals = (await db.query("select id, key from annual_goals")).rows as { id: string; key: string }[];
  const outcomes = (await db.query("select id, key from winning_moves")).rows as { id: string; key: string }[];

  const must = <T,>(v: T | undefined, what: string): T => {
    if (v === undefined || v === null) throw new Error(`demo activity: ${what} not found`);
    return v;
  };
  const byId = new Map(crew.map((c) => [c.id, c]));
  const w0 = weekStartOf(new Date(`${today}T12:00:00Z`));
  const latestHeld = w0 < today ? w0 : addDays(w0, -7);
  // The offsite that approved the active quarter is held in its first week; the operating system
  // started 13 weeks earlier, and the weekly ELT runs from week 1.
  const offsite = [onOrAfter(addDays(quarter.start_date, 5), 4), addDays(today, -1)].sort()[0];
  const opStart = addDays(offsite, -91);
  const firstMonday = onOrAfter(addDays(opStart, 7), 1);
  const firstWeek = -Math.floor(daysBetween(firstMonday, latestHeld) / 7);

  return {
    db,
    today,
    company: { id: company.id, name: company.name, currency: company.currency ?? "GBP", fyStartMonth: company.fy ?? 1, brandColor: company.primary_color ?? null },
    person: (k) => must(personId.get(k), `person ${k}`),
    name: (id) => byId.get(id)?.full_name ?? "—",
    userOf: (id) => users.find((u) => u.person_id === id)?.id ?? null,
    user: (k) => must(users.find((u) => u.person_id === personId.get(k))?.id, `user for ${k}`),
    leadership: crew.filter((c) => c.is_leadership && !c.is_open_seat && c.active !== false).map((c) => c.id),
    metric: (k) => must(metrics.find((m) => m.key === k), `KPI ${k}`),
    metrics,
    values,
    priority: (k) => must(priorities.find((p) => p.key === k), `priority ${k}`),
    activePriorities: priorities.filter((p) => p.quarter_id === quarter.id),
    milestone: (k) => must(milestones.find((m) => m.key === k), `milestone ${k}`),
    goal: (k) => must(goals.find((g) => g.key === k)?.id, `objective ${k}`),
    outcome: (k) => must(outcomes.find((o) => o.key === k)?.id, `outcome ${k}`),
    activeQuarter: quarter,
    week: (k) => addDays(latestHeld, 7 * k),
    firstWeek,
    offsite,
    opStart,
    backdates: [],
    log: (m) => console.log(`[demo-activity] ${m}`),
  };
}

/**
 * KPI views as they stood on `date`: monthly results are available once their month has closed;
 * a month's point-in-time result (recorded during the month) only counts for the current week.
 */
export function viewsAsOf(c: Ctx, date: string): MetricView<MetricRow>[] {
  const live = date >= weekStartOf(new Date(`${c.today}T12:00:00Z`));
  const now = new Date(`${date}T12:00:00Z`);
  return c.metrics.map((m) => {
    const last = lastCompletedPeriod(now, m.frequency);
    const vals = c.values.filter((v) => v.metric_id === m.id && (live || v.period_start <= last));
    return buildMetricView(m, vals, now);
  });
}
