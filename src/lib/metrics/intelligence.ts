// Deterministic analyses behind the Revenue and Cost Intelligence screens. Pure functions over the
// governed rows (integer pence throughout), built on the reference calculations in revenue.ts and
// operating.ts. No price/volume/mix estimates, nothing is reallocated to make a figure reconcile.
import { addMonths, arrAt, bridge, classifyMovements, monthsBetween, retention12m, MOVEMENT_TYPES, type ArrRow, type Bridge, type Movement, type MovementType } from "./revenue";
import { costVariance, type BudgetRow, type LedgerRow } from "./operating";

const round1 = (x: number) => Math.round(x * 10) / 10;
const pct = (num: number, den: number) => (den === 0 ? null : round1((num / den) * 100));

// ---------------------------------------------------------------------------
// Periods
// ---------------------------------------------------------------------------
export type Grain = "month" | "quarter" | "year" | "ltm";
export const GRAINS: Grain[] = ["month", "quarter", "year", "ltm"];
export interface Period { grain: Grain; from: string; to: string; months: string[]; label: string; short: string; partial: boolean }

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Sep 26" or, with `long`, "Sep 2026". */
export function monthLabel(month: string, long = false): string {
  const m = MON[Number(month.slice(5, 7)) - 1];
  return long ? `${m} ${month.slice(0, 4)}` : `${m} ${month.slice(2, 4)}`;
}

/** The reporting period of a grain ending at `end` (calendar quarter / year to date when partial). */
export function periodFor(grain: Grain, end: string): Period {
  const y = Number(end.slice(0, 4)), mo = Number(end.slice(5, 7));
  let from: string, label: string, short: string, partial = false;
  if (grain === "month") { from = end; label = monthLabel(end, true); short = monthLabel(end); }
  else if (grain === "quarter") {
    const qStart = Math.floor((mo - 1) / 3) * 3 + 1;
    from = `${y}-${String(qStart).padStart(2, "0")}-01`;
    partial = mo !== qStart + 2;
    const q = `Q${(qStart + 2) / 3} ${y}`;
    label = partial ? `${q} to ${monthLabel(end, true)}` : q; short = partial ? `${q.replace(` ${y}`, ` ${String(y).slice(2)}`)} QTD` : q.replace(` ${y}`, ` ${String(y).slice(2)}`);
  } else if (grain === "year") {
    from = `${y}-01-01`; partial = mo !== 12;
    label = partial ? `${y} to ${monthLabel(end, true)}` : String(y); short = partial ? `${y} YTD` : String(y);
  } else { from = addMonths(end, -11); label = `12 months to ${monthLabel(end, true)}`; short = `LTM ${monthLabel(end)}`; }
  return { grain, from, to: end, months: monthsBetween(from, end), label, short, partial };
}

/**
 * Restricts a period so its opening month (the month before `from`) is inside the data. Returns
 * null when nothing of the period is covered.
 */
export function clampPeriod(p: Period, firstMonth: string): Period | null {
  const minFrom = addMonths(firstMonth, 1);
  if (p.to < minFrom) return null;
  if (p.from >= minFrom) return p;
  return { ...p, from: minFrom, months: monthsBetween(minFrom, p.to), partial: true, label: `${p.label} (from ${monthLabel(minFrom, true)})` };
}

/** `n` consecutive periods of a grain ending at `end`, oldest first (LTM history uses months). */
export function periodsBack(grain: Grain, end: string, n: number): Period[] {
  const g: Grain = grain === "ltm" ? "month" : grain;
  const out: Period[] = [];
  let cur = periodFor(g, end);
  for (let i = 0; i < n; i++) {
    out.unshift(cur);
    cur = periodFor(g, addMonths(cur.from, -1));
  }
  return out;
}

/** The previous period of the same length, and the same period a year earlier. */
export function priorMonths(p: Period, basis: "prior" | "year"): string[] {
  const shift = basis === "year" ? -12 : -p.months.length;
  return p.months.map((m) => addMonths(m, shift));
}

// ---------------------------------------------------------------------------
// ARR: bridges, movements, origin
// ---------------------------------------------------------------------------
export const MOVEMENT_LABEL: Record<MovementType, string> = {
  new: "New ARR", expansion: "Expansion", contraction: "Contraction", churn: "Churned ARR", reactivation: "Reactivation",
  acquired: "Acquired ARR", disposed: "Disposed ARR", unclassified: "Unclassified",
};
export const ORGANIC_TYPES: MovementType[] = ["new", "expansion", "contraction", "churn", "reactivation"];

export interface BridgeView extends Bridge { organic: number; inorganic: number; unclassified: number; computed: number; organicGrowthPct: number | null }

export function bridgeView(b: Bridge): BridgeView {
  const organic = ORGANIC_TYPES.reduce((s, t) => s + b.byType[t], 0);
  const inorganic = b.byType.acquired + b.byType.disposed;
  const unclassified = b.byType.unclassified;
  return { ...b, organic, inorganic, unclassified, computed: b.opening + organic + inorganic + unclassified, organicGrowthPct: pct(organic, b.opening) };
}

/** A bridge for each value of a grouping key (classified within the group's own rows). */
export function bridgeByGroup(rows: ArrRow[], from: string, to: string, key: (r: ArrRow) => string): { key: string; bridge: BridgeView }[] {
  const open = addMonths(from, -1);
  const keys = new Set<string>();
  for (const r of rows) if (r.month >= open && r.month <= to && r.arr_pence !== 0) keys.add(key(r));
  return [...keys].map((k) => ({ key: k, bridge: bridgeView(bridge(rows, from, to, (r) => key(r) === k)) }))
    .sort((a, b) => b.bridge.closing - a.bridge.closing);
}

/** Totals of each movement type for each month in [from, to]. */
export function movementsByMonth(rows: ArrRow[], from: string, to: string): ({ month: string } & Record<MovementType, number>)[] {
  const zero = () => Object.fromEntries(MOVEMENT_TYPES.map((t) => [t, 0])) as Record<MovementType, number>;
  const by = new Map(monthsBetween(from, to).map((m) => [m, zero()]));
  for (const mv of classifyMovements(rows, from, to)) by.get(mv.month)![mv.type] += mv.amount;
  return [...by.entries()].map(([month, v]) => ({ month, ...v }));
}

/** Customers behind one movement type in a period, largest absolute amount first. */
export function movementCustomers(rows: ArrRow[], from: string, to: string, type: MovementType) {
  const by = new Map<string, { customer_id: string; amount: number; months: Set<string>; products: Set<string> }>();
  for (const mv of classifyMovements(rows, from, to)) {
    if (mv.type !== type) continue;
    const e = by.get(mv.customer_id) ?? { customer_id: mv.customer_id, amount: 0, months: new Set(), products: new Set() };
    e.amount += mv.amount; e.months.add(mv.month); e.products.add(mv.product_key);
    by.set(mv.customer_id, e);
  }
  return [...by.values()].map((e) => ({ customer_id: e.customer_id, amount: e.amount, months: e.months.size, products: [...e.products].sort() }))
    .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
}

/** Customer × product pairs whose first ARR arrived with an acquisition reason code. */
export function acquiredPairs(rows: ArrRow[]): Set<string> {
  const first = new Map<string, ArrRow>();
  for (const r of rows) {
    if (r.arr_pence <= 0) continue;
    const k = `${r.customer_id}|${r.product_key}`;
    const f = first.get(k);
    if (!f || r.month < f.month) first.set(k, r);
  }
  return new Set([...first.entries()].filter(([, r]) => r.change_reason === "acquisition").map(([k]) => k));
}

/** Month-end ARR split into organic and acquired (by the origin of each customer × product). */
export function arrSeries(rows: ArrRow[], months: string[]) {
  const acq = acquiredPairs(rows);
  const set = new Set(months);
  const out = new Map(months.map((m) => [m, { month: m, organic: 0, acquired: 0, total: 0 }]));
  for (const r of rows) {
    if (!set.has(r.month)) continue;
    const e = out.get(r.month)!;
    if (acq.has(`${r.customer_id}|${r.product_key}`)) e.acquired += r.arr_pence; else e.organic += r.arr_pence;
    e.total += r.arr_pence;
  }
  return [...out.values()];
}

/** ARR per group per month, with each group's customer count at `month`. */
export function arrMix(rows: ArrRow[], months: string[], key: (r: ArrRow) => string) {
  const set = new Set(months);
  const by = new Map<string, Map<string, number>>();
  for (const r of rows) {
    if (!set.has(r.month)) continue;
    const k = key(r);
    let m = by.get(k);
    if (!m) by.set(k, (m = new Map()));
    m.set(r.month, (m.get(r.month) ?? 0) + r.arr_pence);
  }
  return [...by.entries()].map(([k, m]) => ({ key: k, values: months.map((mo) => m.get(mo) ?? 0) }));
}

export function customersWithArr(rows: ArrRow[], month: string, filter?: (r: ArrRow) => boolean): Set<string> {
  const tot = new Map<string, number>();
  for (const r of rows) if (r.month === month && (!filter || filter(r))) tot.set(r.customer_id, (tot.get(r.customer_id) ?? 0) + r.arr_pence);
  return new Set([...tot.entries()].filter(([, v]) => v > 0).map(([k]) => k));
}

// ---------------------------------------------------------------------------
// Retention
// ---------------------------------------------------------------------------
export interface RetentionDetail { month: string; start: string; nrr: number | null; grr: number | null; logo: number | null; basePence: number; customers: number; retained: number; expansion: number; contraction: number; churn: number }

/**
 * retention12m plus the components behind it (same cohort, same acquisition exclusion):
 * base + expansion − contraction − churn = the cohort's ARR at the end.
 */
export function retentionDetail(rows: ArrRow[], month: string, filter?: (r: ArrRow) => boolean): RetentionDetail {
  const r = retention12m(rows, month, filter);
  const scoped = filter ? rows.filter(filter) : rows;
  const startBy = new Map<string, number>(), endBy = new Map<string, number>();
  for (const x of scoped) {
    if (x.month === r.start) startBy.set(x.customer_id, (startBy.get(x.customer_id) ?? 0) + x.arr_pence);
    if (x.month === month && x.change_reason !== "acquisition") endBy.set(x.customer_id, (endBy.get(x.customer_id) ?? 0) + x.arr_pence);
  }
  let expansion = 0, contraction = 0, churn = 0, customers = 0, retained = 0;
  for (const [cid, s] of startBy) {
    if (s <= 0) continue;
    customers++;
    const e = endBy.get(cid) ?? 0;
    if (e > 0) retained++;
    if (e === 0) churn += s; else if (e < s) contraction += s - e; else expansion += e - s;
  }
  return { month, start: r.start, nrr: r.nrr, grr: r.grr, logo: pct(retained, customers), basePence: r.basePence, customers, retained, expansion, contraction, churn };
}

/** Retention for every month whose 12-month window lies inside the data. */
export function retentionSeries(rows: ArrRow[], months: string[], firstMonth: string, filter?: (r: ArrRow) => boolean): RetentionDetail[] {
  return months.filter((m) => addMonths(m, -12) >= firstMonth).map((m) => retentionDetail(rows, m, filter));
}

// ---------------------------------------------------------------------------
// Cohorts
// ---------------------------------------------------------------------------
export type CohortGrain = "month" | "quarter" | "year";
export interface CohortCell { age: number; month: string | null; members: number; reached: number; arr: number; initial: number; active: number; revenuePct: number | null; logoPct: number | null; partial: boolean }
export interface CohortRow { key: string; label: string; members: string[]; initial: number; cells: CohortCell[] }

export function cohortKey(month: string, grain: CohortGrain): string {
  if (grain === "month") return month.slice(0, 7);
  if (grain === "year") return month.slice(0, 4);
  return `${month.slice(0, 4)}-Q${Math.floor((Number(month.slice(5, 7)) - 1) / 3) + 1}`;
}
export function cohortLabel(key: string, grain: CohortGrain): string {
  if (grain === "month") return monthLabel(`${key}-01`, true);
  if (grain === "year") return key;
  return `${key.slice(5)} ${key.slice(0, 4)}`;
}

/**
 * Customers grouped by the month they first held ARR. Age is measured from each customer's own
 * first month, in steps of `ageStep` months. Customers already holding ARR in the first month of
 * the data pre-date the history and are excluded from start-date cohorts (with `groupBy` they are
 * included, aged from the first month of the data, and counted as left-censored); acquired
 * customers are always excluded. Cells whose age not every member has reached are partial.
 */
export function cohortMatrix(rows: ArrRow[], opts: { firstMonth: string; end: string; grain: CohortGrain; ageStep: number; maxAge?: number; groupBy?: (customerId: string) => string }) {
  const tot = new Map<string, Map<string, number>>();
  const acquiredCust = new Set<string>();
  for (const r of rows) {
    if (r.month > opts.end) continue;
    let m = tot.get(r.customer_id);
    if (!m) tot.set(r.customer_id, (m = new Map()));
    m.set(r.month, (m.get(r.month) ?? 0) + r.arr_pence);
  }
  const acq = acquiredPairs(rows);
  for (const k of acq) acquiredCust.add(k.split("|")[0]);
  const first = new Map<string, string>();
  for (const [cid, m] of tot) {
    const months = [...m.entries()].filter(([, v]) => v > 0).map(([mo]) => mo).sort();
    if (months.length) first.set(cid, months[0]);
  }
  let preHistory = 0, acquired = 0;
  const groups = new Map<string, string[]>();
  for (const [cid, f] of first) {
    if (acquiredCust.has(cid)) { acquired++; continue; }
    if (f <= opts.firstMonth) { preHistory++; if (!opts.groupBy) continue; }
    const k = opts.groupBy ? opts.groupBy(cid) : cohortKey(f, opts.grain);
    groups.set(k, [...(groups.get(k) ?? []), cid]);
  }
  const at = (cid: string, m: string) => tot.get(cid)?.get(m) ?? 0;
  const out: CohortRow[] = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, members]) => {
    members.sort();
    const initial = members.reduce((s, c) => s + at(c, first.get(c)!), 0);
    const cells: CohortCell[] = [];
    for (let age = 0; opts.maxAge === undefined || age <= opts.maxAge; age++) {
      const reached = members.filter((c) => addMonths(first.get(c)!, age * opts.ageStep) <= opts.end);
      if (!reached.length) break;
      let arr = 0, init = 0, active = 0;
      for (const c of reached) {
        const v = at(c, addMonths(first.get(c)!, age * opts.ageStep));
        arr += v; init += at(c, first.get(c)!); if (v > 0) active++;
      }
      cells.push({ age, month: opts.grain === "month" ? addMonths(first.get(members[0])!, age * opts.ageStep) : null, members: members.length, reached: reached.length, arr, initial: init, active,
        revenuePct: pct(arr, init), logoPct: pct(active, reached.length), partial: reached.length < members.length });
    }
    return { key: k, label: opts.groupBy ? k : cohortLabel(k, opts.grain), members, initial, cells };
  });
  return { rows: out, excluded: { preHistory, acquired } };
}

// ---------------------------------------------------------------------------
// Customers
// ---------------------------------------------------------------------------
export function customerArr(rows: ArrRow[], month: string, compare: string) {
  const a = new Map<string, number>(), b = new Map<string, number>(), first = new Map<string, string>();
  for (const r of rows) {
    if (r.month === month) a.set(r.customer_id, (a.get(r.customer_id) ?? 0) + r.arr_pence);
    if (r.month === compare) b.set(r.customer_id, (b.get(r.customer_id) ?? 0) + r.arr_pence);
    if (r.arr_pence > 0 && (!first.has(r.customer_id) || r.month < first.get(r.customer_id)!)) first.set(r.customer_id, r.month);
  }
  return [...new Set([...a.keys(), ...b.keys()])].map((cid) => {
    const arr = a.get(cid) ?? 0, prev = b.get(cid) ?? 0;
    return { customer_id: cid, arr, compare: prev, change: arr - prev, changePct: prev ? round1(((arr - prev) / prev) * 100) : null, since: first.get(cid) ?? null };
  }).filter((r) => r.arr || r.compare);
}

/** One customer's ARR by product for each month (pence), and its classified movements. */
export function customerHistory(rows: ArrRow[], customerId: string, months: string[]) {
  const own = rows.filter((r) => r.customer_id === customerId);
  const products = [...new Set(own.filter((r) => r.arr_pence > 0).map((r) => r.product_key))].sort();
  const series = months.map((m) => ({ month: m, ...Object.fromEntries(products.map((p) => [p, arrAt(own, m, (r) => r.product_key === p)])) })) as ({ month: string } & Record<string, number>)[];
  const movements: Movement[] = months.length > 1 ? classifyMovements(own, months[1], months[months.length - 1]) : [];
  return { products, series, movements };
}

// ---------------------------------------------------------------------------
// Cost
// ---------------------------------------------------------------------------
export type CostKey = "category" | "cost_centre" | "supplier";
export const costKeyFn = (k: CostKey) => (r: { cost_centre: string; category: string; supplier?: string | null }) =>
  k === "supplier" ? r.supplier ?? "(no supplier)" : r[k];

export interface VarianceLine { key: string; actual: number; budget: number; variance: number; variancePct: number | null; prior: number; changePct: number | null; share: number | null; favourable: boolean | null }

/** costVariance for a period plus the prior comparison and share of the total. */
export function varianceLines(ledger: LedgerRow[], budgets: BudgetRow[], months: string[], prior: string[], key: CostKey): VarianceLine[] {
  const fn = costKeyFn(key);
  const v = key === "supplier"
    ? costVariance(ledger.map((l) => ({ ...l, cost_centre: fn(l), category: "" })), [], months, (r) => r.cost_centre)
    : costVariance(ledger, budgets, months, fn);
  const priorBy = new Map<string, number>();
  for (const r of ledger) if (prior.includes(r.month)) priorBy.set(fn(r), (priorBy.get(fn(r)) ?? 0) + r.amount_pence);
  const total = v.reduce((s, x) => s + x.actual, 0);
  return v.map((x) => {
    const p = priorBy.get(x.key) ?? 0;
    return { ...x, prior: p, changePct: p ? round1(((x.actual - p) / p) * 100) : null, share: pct(x.actual, total),
      favourable: x.budget === 0 ? null : x.variance <= 0 };
  });
}

/** Monthly actual by group and total budget (pence). */
export function costByMonth(ledger: LedgerRow[], budgets: BudgetRow[], months: string[], key: CostKey, filter?: (r: LedgerRow | BudgetRow) => boolean) {
  const fn = costKeyFn(key);
  const keys = new Set<string>();
  const rows = months.map((m) => ({ month: m, actual: 0, budget: 0, by: new Map<string, number>() }));
  const idx = new Map(months.map((m, i) => [m, i]));
  for (const l of ledger) {
    const i = idx.get(l.month);
    if (i === undefined || (filter && !filter(l))) continue;
    const k = fn(l); keys.add(k);
    rows[i].actual += l.amount_pence; rows[i].by.set(k, (rows[i].by.get(k) ?? 0) + l.amount_pence);
  }
  for (const b of budgets) {
    const i = idx.get(b.month);
    if (i === undefined || (filter && !filter(b))) continue;
    rows[i].budget += b.amount_pence;
  }
  return { keys: [...keys].sort(), rows: rows.map((r) => ({ month: r.month, actual: r.actual, budget: r.budget, ...Object.fromEntries(r.by) })) as ({ month: string; actual: number; budget: number } & Record<string, number>)[] };
}

export interface ValueStep { key: string; amount: number }
export interface ValueBridge { from: number; to: number; steps: ValueStep[]; reconciles: boolean; difference: number }

/** Base cost + Σ change per group = current cost. Every ledger row lands in exactly one step. */
export function costBridge(ledger: LedgerRow[], baseMonths: string[], curMonths: string[], key: CostKey): ValueBridge {
  const fn = costKeyFn(key);
  const a = new Map<string, number>(), b = new Map<string, number>();
  let from = 0, to = 0;
  for (const r of ledger) {
    if (baseMonths.includes(r.month)) { a.set(fn(r), (a.get(fn(r)) ?? 0) + r.amount_pence); from += r.amount_pence; }
    if (curMonths.includes(r.month)) { b.set(fn(r), (b.get(fn(r)) ?? 0) + r.amount_pence); to += r.amount_pence; }
  }
  const steps = [...new Set([...a.keys(), ...b.keys()])].map((k) => ({ key: k, amount: (b.get(k) ?? 0) - (a.get(k) ?? 0) }))
    .filter((s) => s.amount !== 0).sort((x, y) => y.amount - x.amount);
  const sum = from + steps.reduce((s, x) => s + x.amount, 0);
  return { from, to, steps, reconciles: sum === to, difference: to - sum };
}

/** Budget + Σ variance per group = actual. */
export function budgetBridge(ledger: LedgerRow[], budgets: BudgetRow[], months: string[], key: Exclude<CostKey, "supplier">): ValueBridge {
  const v = costVariance(ledger, budgets, months, costKeyFn(key));
  const from = v.reduce((s, x) => s + x.budget, 0), to = v.reduce((s, x) => s + x.actual, 0);
  const steps = v.filter((x) => x.variance !== 0).map((x) => ({ key: x.key, amount: x.variance })).sort((a, b) => b.amount - a.amount);
  const sum = from + steps.reduce((s, x) => s + x.amount, 0);
  return { from, to, steps, reconciles: sum === to, difference: to - sum };
}

/** Spend by supplier for a period against the prior period. */
export function supplierSpend(ledger: LedgerRow[], months: string[], prior: string[]) {
  const by = new Map<string, { supplier: string; categories: Set<string>; amount: number; prior: number; lines: number }>();
  let total = 0;
  for (const r of ledger) {
    if (!r.supplier) continue;
    const cur = months.includes(r.month), pr = prior.includes(r.month);
    if (!cur && !pr) continue;
    const e = by.get(r.supplier) ?? { supplier: r.supplier, categories: new Set(), amount: 0, prior: 0, lines: 0 };
    if (cur) { e.amount += r.amount_pence; e.lines++; total += r.amount_pence; e.categories.add(r.category); }
    if (pr) e.prior += r.amount_pence;
    by.set(r.supplier, e);
  }
  const rows = [...by.values()].map((e) => ({ supplier: e.supplier, categories: [...e.categories].sort(), amount: e.amount, prior: e.prior, lines: e.lines,
    change: e.amount - e.prior, changePct: e.prior ? round1(((e.amount - e.prior) / e.prior) * 100) : null, share: pct(e.amount, total) }))
    .sort((a, b) => b.amount - a.amount);
  const shares = rows.map((r) => (total ? r.amount / total : 0));
  return { rows, total, top1: rows.length ? pct(rows[0].amount, total) : null, top5: pct(rows.slice(0, 5).reduce((s, r) => s + r.amount, 0), total), hhi: total ? Math.round(shares.reduce((s, x) => s + (x * 100) ** 2, 0)) : null };
}

// ---------------------------------------------------------------------------
// People & productivity (department aggregates only)
// ---------------------------------------------------------------------------
export interface HeadcountRow { month: string; department: string; fte: number; employment_cost_pence: number; open_roles: number }

/** FTE, employment cost, open roles, ARR per FTE and annualised cost per FTE for each month. */
export function productivitySeries(headcount: HeadcountRow[], arr: ArrRow[], ledger: LedgerRow[], months: string[]) {
  return months.map((m) => {
    const hc = headcount.filter((h) => h.month === m);
    const fte = round1(hc.reduce((s, h) => s + h.fte, 0));
    const employment = hc.reduce((s, h) => s + h.employment_cost_pence, 0);
    const a = arrAt(arr, m);
    const opex = ledger.filter((l) => l.month === m).reduce((s, l) => s + l.amount_pence, 0);
    return { month: m, fte, employment, openRoles: hc.reduce((s, h) => s + h.open_roles, 0), arr: a, opex, hasHeadcount: hc.length > 0,
      arrPerFte: fte ? Math.round(a / fte) : null, costPerFte: fte ? Math.round((employment * 12) / fte) : null,
      opexToArrPct: a ? pct(opex * 12, a) : null };
  });
}

export function departmentView(headcount: HeadcountRow[], months: string[], prior: string[]) {
  const deps = [...new Set(headcount.map((h) => h.department))].sort();
  const end = months[months.length - 1], priorEnd = prior[prior.length - 1];
  return deps.map((d) => {
    const cur = headcount.filter((h) => h.department === d && months.includes(h.month));
    const at = (m: string) => headcount.find((h) => h.department === d && h.month === m);
    const avgFte = cur.length ? round1(cur.reduce((s, h) => s + h.fte, 0) / cur.length) : null;
    const employment = cur.reduce((s, h) => s + h.employment_cost_pence, 0);
    const fteEnd = at(end)?.fte ?? null, ftePrior = priorEnd ? at(priorEnd)?.fte ?? null : null;
    return { department: d, avgFte, fteEnd, ftePrior, fteChange: fteEnd !== null && ftePrior !== null ? round1(fteEnd - ftePrior) : null, employment,
      costPerFte: avgFte ? Math.round((employment / cur.length) * 12 / avgFte) : null, openRoles: at(end)?.open_roles ?? 0 };
  });
}

// ---------------------------------------------------------------------------
// Data quality
// ---------------------------------------------------------------------------
export interface DqCheck { key: string; title: string; status: "pass" | "warn" | "fail"; affected: number; amount?: number; detail: string; sample: string[]; source: string; remediation: string }

export function revenueChecks(i: {
  arr: ArrRow[]; customers: { id: string; name: string; renewal_date?: string | null; account_owner_id?: string | null; synthetic: boolean }[];
  products: { key: string }[]; usage: { month: string; customer_id: string }[]; firstMonth: string; lastMonth: string; today: string;
}): DqCheck[] {
  const custIds = new Set(i.customers.map((c) => c.id)), prodKeys = new Set(i.products.map((p) => p.key));
  const name = (id: string) => i.customers.find((c) => c.id === id)?.name ?? id;
  const months = monthsBetween(addMonths(i.firstMonth, 1), i.lastMonth);
  const notRec = months.map((m) => ({ m, b: bridge(i.arr, m, m) })).filter((x) => !x.b.reconciles);
  const unclassified = classifyMovements(i.arr, addMonths(i.firstMonth, 1), i.lastMonth).filter((m) => m.type === "unclassified");
  const orphanCust = i.arr.filter((r) => !custIds.has(r.customer_id));
  const orphanProd = i.arr.filter((r) => !prodKeys.has(r.product_key));
  const negative = i.arr.filter((r) => r.arr_pence < 0);
  const live = customersWithArr(i.arr, i.lastMonth);
  const liveCust = i.customers.filter((c) => live.has(c.id));
  const noRenewal = liveCust.filter((c) => !c.renewal_date);
  const lapsed = liveCust.filter((c) => c.renewal_date && c.renewal_date < i.today);
  const noOwner = liveCust.filter((c) => !c.account_owner_id);
  const usageNow = new Set(i.usage.filter((u) => u.month === i.lastMonth).map((u) => u.customer_id));
  const noUsage = liveCust.filter((c) => !usageNow.has(c.id));
  const synthetic = i.customers.filter((c) => c.synthetic).length;
  const lag = monthsBetween(i.lastMonth, `${i.today.slice(0, 7)}-01`).length - 1;
  const st = (n: number, bad: "warn" | "fail") => (n ? bad : "pass") as DqCheck["status"];
  return [
    { key: "bridge_reconciles", title: "Monthly ARR bridge reconciles", status: st(notRec.length, "fail"), affected: notRec.length, detail: notRec.length ? `${notRec.length} of ${months.length} months do not reconcile` : `All ${months.length} months: opening + movements = closing`, sample: notRec.slice(0, 3).map((x) => monthLabel(x.m, true)), source: "arr_monthly", remediation: "Correct the billing extract; figures are never adjusted to force a reconciliation." },
    { key: "unclassified", title: "Unclassified ARR movements", status: st(unclassified.length, "warn"), affected: unclassified.length, amount: unclassified.reduce((s, m) => s + m.amount, 0), detail: "Movements whose billing reason code is not recognised. Shown as unclassified, never reallocated.", sample: unclassified.slice(0, 3).map((m) => `${name(m.customer_id)} ${monthLabel(m.month)} (${m.rule})`), source: "arr_monthly.change_reason", remediation: "Billing records a valid reason code." },
    { key: "orphan_customer", title: "ARR rows without a known customer", status: st(orphanCust.length, "fail"), affected: orphanCust.length, detail: "ARR rows whose customer id is not in the customer master.", sample: [...new Set(orphanCust.map((r) => r.customer_id))].slice(0, 3), source: "arr_monthly → customers", remediation: "Add the customer to the CRM/billing master." },
    { key: "orphan_product", title: "ARR rows without a known product", status: st(orphanProd.length, "fail"), affected: orphanProd.length, detail: "ARR rows whose product key is not in the product catalogue.", sample: [...new Set(orphanProd.map((r) => r.product_key))].slice(0, 3), source: "arr_monthly → products", remediation: "Map the billing SKU to a product." },
    { key: "negative_arr", title: "Negative ARR values", status: st(negative.length, "fail"), affected: negative.length, detail: "ARR snapshots below zero.", sample: negative.slice(0, 3).map((r) => `${name(r.customer_id)} ${monthLabel(r.month)}`), source: "arr_monthly", remediation: "Credits belong in billing adjustments, not ARR." },
    { key: "no_renewal", title: "Live customers without a renewal date", status: st(noRenewal.length, "warn"), affected: noRenewal.length, detail: "Renewal risk cannot weigh renewal proximity; the date is not inferred.", sample: noRenewal.slice(0, 3).map((c) => c.name), source: "customers.renewal_date", remediation: "Record the contract renewal date in the CRM." },
    { key: "lapsed_renewal", title: "Live customers with a renewal date in the past", status: st(lapsed.length, "warn"), affected: lapsed.length, detail: "The recorded renewal date has passed but ARR continues — the date is probably stale.", sample: lapsed.slice(0, 3).map((c) => c.name), source: "customers.renewal_date", remediation: "Update the renewal date after each renewal." },
    { key: "no_owner", title: "Live customers without an account owner", status: st(noOwner.length, "warn"), affected: noOwner.length, detail: "No named owner in the CRM.", sample: noOwner.slice(0, 3).map((c) => c.name), source: "customers.account_owner_id", remediation: "Assign an account owner." },
    { key: "no_usage", title: "Live customers without usage data", status: st(noUsage.length, "warn"), affected: noUsage.length, detail: `No product usage recorded for ${monthLabel(i.lastMonth, true)}; renewal risk ignores usage for them.`, sample: noUsage.slice(0, 3).map((c) => c.name), source: "usage_monthly", remediation: "Check the product telemetry feed." },
    { key: "freshness", title: "Data freshness", status: lag > 1 ? "warn" : "pass", affected: lag > 1 ? 1 : 0, detail: `Last closed month with ARR: ${monthLabel(i.lastMonth, true)}`, sample: [], source: "arr_monthly", remediation: "The billing connector should deliver each month after close." },
    { key: "synthetic", title: "Simulated data", status: synthetic ? "warn" : "pass", affected: synthetic, detail: synthetic ? `${synthetic} of ${i.customers.length} customers are flagged synthetic. Figures are simulated, not validated.` : "No records are flagged synthetic.", sample: [], source: "customers.synthetic", remediation: "Connect the company's billing and CRM systems." },
  ];
}

export function costChecks(i: { ledger: LedgerRow[]; budgets: BudgetRow[]; headcount: HeadcountRow[]; months: string[]; synthetic: boolean }): DqCheck[] {
  const inMonths = (r: { month: string }) => i.months.includes(r.month);
  const noSupplier = i.ledger.filter((l) => inMonths(l) && !l.supplier && l.category !== "people");
  const sig = (r: { cost_centre: string; category: string }) => `${r.cost_centre} · ${r.category}`;
  const budSig = new Set(i.budgets.filter(inMonths).map(sig)), actSig = new Set(i.ledger.filter(inMonths).map(sig));
  const unbudgeted = [...actSig].filter((s) => !budSig.has(s));
  const unused = [...budSig].filter((s) => !actSig.has(s));
  const unbudgetedAmount = i.ledger.filter((l) => inMonths(l) && !budSig.has(sig(l))).reduce((s, l) => s + l.amount_pence, 0);
  const ledgerMonths = new Set(i.ledger.map((l) => l.month)), budgetMonths = new Set(i.budgets.map((b) => b.month)), hcMonths = new Set(i.headcount.map((h) => h.month));
  const noBudgetMonth = i.months.filter((m) => ledgerMonths.has(m) && !budgetMonths.has(m));
  const noLedgerMonth = i.months.filter((m) => !ledgerMonths.has(m));
  const noHc = i.months.filter((m) => ledgerMonths.has(m) && !hcMonths.has(m));
  const credits = i.ledger.filter((l) => inMonths(l) && l.amount_pence < 0);
  const st = (n: number, bad: "warn" | "fail") => (n ? bad : "pass") as DqCheck["status"];
  return [
    { key: "missing_months", title: "Months without ledger data", status: st(noLedgerMonth.length, "fail"), affected: noLedgerMonth.length, detail: "Months in the period with no cost postings.", sample: noLedgerMonth.slice(0, 3).map((m) => monthLabel(m, true)), source: "cost_ledger", remediation: "Finance completes the month-end extract." },
    { key: "no_budget_month", title: "Months without a budget", status: st(noBudgetMonth.length, "warn"), affected: noBudgetMonth.length, detail: "Actuals cannot be compared with budget for these months.", sample: noBudgetMonth.slice(0, 3).map((m) => monthLabel(m, true)), source: "budgets", remediation: "Load the approved budget phasing." },
    { key: "unbudgeted", title: "Spend with no budget line", status: st(unbudgeted.length, "warn"), affected: unbudgeted.length, amount: unbudgetedAmount, detail: "Cost centre × category combinations with actuals but no budget.", sample: unbudgeted.slice(0, 3), source: "cost_ledger vs budgets", remediation: "Budget owner confirms the line or Finance recodes it." },
    { key: "unused_budget", title: "Budget lines with no spend", status: st(unused.length, "warn"), affected: unused.length, detail: "Budgeted cost centre × category combinations with no actuals in the period.", sample: unused.slice(0, 3), source: "budgets vs cost_ledger", remediation: "Check for miscoding or timing." },
    { key: "no_supplier", title: "Non-payroll lines without a supplier", status: st(noSupplier.length, "warn"), affected: noSupplier.length, amount: noSupplier.reduce((s, l) => s + l.amount_pence, 0), detail: "Supplier analysis excludes these lines.", sample: noSupplier.slice(0, 3).map((l) => `${l.cost_centre} · ${l.category} ${monthLabel(l.month)}`), source: "cost_ledger.supplier", remediation: "Finance records the supplier on the purchase ledger." },
    { key: "credits", title: "Credit (negative) postings", status: st(credits.length, "warn"), affected: credits.length, amount: credits.reduce((s, l) => s + l.amount_pence, 0), detail: "Negative cost lines reduce totals; they are shown as posted.", sample: credits.slice(0, 3).map((l) => `${l.supplier ?? l.cost_centre} ${monthLabel(l.month)}`), source: "cost_ledger", remediation: "Confirm the credit notes with Finance." },
    { key: "no_headcount", title: "Months without headcount data", status: st(noHc.length, "warn"), affected: noHc.length, detail: "Productivity measures are not reported for these months.", sample: noHc.slice(0, 3).map((m) => monthLabel(m, true)), source: "headcount_monthly", remediation: "HR delivers the departmental headcount aggregate." },
    { key: "synthetic", title: "Simulated data", status: i.synthetic ? "warn" : "pass", affected: i.synthetic ? 1 : 0, detail: i.synthetic ? "The governed dataset is flagged synthetic. Figures are simulated, not validated." : "No records are flagged synthetic.", sample: [], source: "customers.synthetic", remediation: "Connect the company's finance and HR systems." },
  ];
}

/** ARR at a month cross-tabulated by two keys (e.g. segment × product). */
export function arrCrossTab(rows: ArrRow[], month: string, rowKey: (r: ArrRow) => string, colKey: (r: ArrRow) => string) {
  const cells = new Map<string, number>(), rowsT = new Map<string, number>(), colsT = new Map<string, number>();
  let total = 0;
  for (const r of rows) {
    if (r.month !== month || r.arr_pence === 0) continue;
    const a = rowKey(r), b = colKey(r);
    cells.set(`${a}|${b}`, (cells.get(`${a}|${b}`) ?? 0) + r.arr_pence);
    rowsT.set(a, (rowsT.get(a) ?? 0) + r.arr_pence); colsT.set(b, (colsT.get(b) ?? 0) + r.arr_pence); total += r.arr_pence;
  }
  const sort = (m: Map<string, number>) => [...m.entries()].sort((x, y) => y[1] - x[1]).map(([k]) => k);
  return { rows: sort(rowsT), cols: sort(colsT), at: (a: string, b: string) => cells.get(`${a}|${b}`) ?? 0, rowTotal: (a: string) => rowsT.get(a) ?? 0, colTotal: (b: string) => colsT.get(b) ?? 0, total };
}

/** Annualised run-rate from the last three monthly values (null with fewer than three). */
export function runRate(monthly: number[]): number | null {
  if (monthly.length < 3) return null;
  const last = monthly.slice(-3);
  return Math.round((last.reduce((s, v) => s + v, 0) / 3) * 12);
}
