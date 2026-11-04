// Deterministic recurring-revenue calculations. Integer pence throughout; every number an agent
// or a page shows about revenue comes from here (adapted from Omni OS v1's reference calcs).
export interface ArrRow { month: string; customer_id: string; product_key: string; arr_pence: number; change_reason?: string | null }
export interface CustomerAttrs { id: string; name: string; segment: string; renewal_date?: string | null }

export const MOVEMENT_TYPES = ["new", "expansion", "contraction", "churn", "reactivation", "acquired", "disposed", "unclassified"] as const;
export type MovementType = (typeof MOVEMENT_TYPES)[number];
const REASON: Record<string, MovementType> = { acquisition: "acquired", disposal: "disposed" };

export function addMonths(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 10);
}
export function monthOf(date: string | Date): string {
  const s = typeof date === "string" ? date : date.toISOString();
  return `${s.slice(0, 7)}-01`;
}
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = from; m <= to; m = addMonths(m, 1)) out.push(m);
  return out;
}

/** ARR in pence at a month, optionally grouped. */
export function arrAt(rows: ArrRow[], month: string, filter?: (r: ArrRow) => boolean): number {
  let s = 0;
  for (const r of rows) if (r.month === month && (!filter || filter(r))) s += r.arr_pence;
  return s;
}

export function arrBy(rows: ArrRow[], month: string, key: (r: ArrRow) => string): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) if (r.month === month) out.set(key(r), (out.get(key(r)) ?? 0) + r.arr_pence);
  return out;
}

export interface Movement { month: string; customer_id: string; product_key: string; type: MovementType; amount: number; rule: string }

/**
 * Month-on-month movements at customer × product grain. A billing reason code decides the type
 * when present (unknown codes are "unclassified", never guessed); otherwise churn/new/reactivation
 * are customer-level events and other changes are expansion or contraction.
 */
export function classifyMovements(rows: ArrRow[], from: string, to: string): Movement[] {
  const byCust = new Map<string, Map<string, Map<string, { arr: number; reason: string | null }>>>();
  for (const r of rows) {
    let m = byCust.get(r.customer_id);
    if (!m) byCust.set(r.customer_id, (m = new Map()));
    let pm = m.get(r.month);
    if (!pm) m.set(r.month, (pm = new Map()));
    pm.set(r.product_key, { arr: r.arr_pence, reason: r.change_reason ?? null });
  }
  const out: Movement[] = [];
  for (const [cid, months] of byCust) {
    const ordered = [...months.keys()].sort();
    let everHad = ordered.some((m) => m < from && [...months.get(m)!.values()].some((v) => v.arr > 0));
    for (let m = from; m <= to; m = addMonths(m, 1)) {
      const prev = months.get(addMonths(m, -1)) ?? new Map();
      const cur = months.get(m) ?? new Map();
      const P = [...prev.values()].reduce((s, v) => s + v.arr, 0);
      const C = [...cur.values()].reduce((s, v) => s + v.arr, 0);
      for (const prod of [...new Set([...prev.keys(), ...cur.keys()])].sort()) {
        const d = (cur.get(prod)?.arr ?? 0) - (prev.get(prod)?.arr ?? 0);
        if (d === 0) continue;
        const reason = cur.get(prod)?.reason ?? null;
        let type: MovementType;
        let rule: string;
        if (reason && REASON[reason]) { type = REASON[reason]; rule = `reason:${reason}`; }
        else if (reason) { type = "unclassified"; rule = `unknown_reason:${reason}`; }
        else if (P === 0 && C > 0) { type = everHad ? "reactivation" : "new"; rule = everHad ? "customer_returns" : "customer_first_arr"; }
        else if (P > 0 && C === 0) { type = "churn"; rule = "customer_total_to_zero"; }
        else { type = d > 0 ? "expansion" : "contraction"; rule = d > 0 ? "existing_increase" : "existing_decrease"; }
        out.push({ month: m, customer_id: cid, product_key: prod, type, amount: d, rule });
      }
      if (C > 0) everHad = true;
    }
  }
  return out;
}

export interface Bridge { from: string; to: string; opening: number; closing: number; byType: Record<MovementType, number>; reconciles: boolean; difference: number }

/** Opening (month before `from`) + Σ movements = Closing (`to`). */
export function bridge(rows: ArrRow[], from: string, to: string, filter?: (r: ArrRow) => boolean): Bridge {
  const scoped = filter ? rows.filter(filter) : rows;
  const opening = arrAt(scoped, addMonths(from, -1));
  const closing = arrAt(scoped, to);
  const byType = Object.fromEntries(MOVEMENT_TYPES.map((t) => [t, 0])) as Record<MovementType, number>;
  // customer-level classification must see the customer's whole ARR, so classify on all rows
  // for the scoped customers, then keep the scoped product rows
  for (const mv of classifyMovements(scoped, from, to)) byType[mv.type] += mv.amount;
  const computed = opening + Object.values(byType).reduce((s, v) => s + v, 0);
  return { from, to, opening, closing, byType, reconciles: computed === closing, difference: closing - computed };
}

/**
 * Net and gross revenue retention over 12 months to `month`, at customer grain over the opening
 * cohort (customers with ARR 12 months earlier). Acquired ARR (reason code) is excluded from both.
 * Returns basis points-free percentages with one decimal.
 */
export function retention12m(rows: ArrRow[], month: string, filter?: (r: ArrRow) => boolean) {
  const start = addMonths(month, -12);
  const scoped = filter ? rows.filter(filter) : rows;
  const startBy = arrBy(scoped, start, (r) => r.customer_id);
  const endBy = arrBy(scoped.filter((r) => r.change_reason !== "acquisition"), month, (r) => r.customer_id);
  let base = 0, net = 0, gross = 0;
  for (const [cid, s] of startBy) {
    if (s <= 0) continue;
    const e = endBy.get(cid) ?? 0;
    base += s;
    net += e;
    gross += Math.min(e, s);
  }
  const pct = (x: number) => (base === 0 ? null : Math.round((x / base) * 1000) / 10);
  return { start, month, cohortCustomers: [...startBy.values()].filter((v) => v > 0).length, basePence: base, nrr: pct(net), grr: pct(gross) };
}

export interface SegmentTrend { key: string; months: { month: string; arr: number }[]; change3m: number; change3mPct: number | null }

export function trendBy(rows: ArrRow[], month: string, key: (r: ArrRow) => string, months = 6): SegmentTrend[] {
  const span = monthsBetween(addMonths(month, -(months - 1)), month);
  const keys = new Set(rows.filter((r) => span.includes(r.month)).map(key));
  return [...keys].sort().map((k) => {
    const series = span.map((m) => ({ month: m, arr: arrAt(rows, m, (r) => key(r) === k) }));
    const before = arrAt(rows, addMonths(month, -3), (r) => key(r) === k);
    const now = series[series.length - 1].arr;
    return { key: k, months: series, change3m: now - before, change3mPct: before === 0 ? null : Math.round(((now - before) / before) * 1000) / 10 };
  });
}

/** Customers whose ARR fell over the window, largest decline first. */
export function decliningCustomers(rows: ArrRow[], from: string, to: string, filter?: (r: ArrRow) => boolean) {
  const scoped = filter ? rows.filter(filter) : rows;
  const a = arrBy(scoped, addMonths(from, -1), (r) => r.customer_id);
  const b = arrBy(scoped, to, (r) => r.customer_id);
  const out: { customer_id: string; before: number; after: number; change: number }[] = [];
  for (const cid of new Set([...a.keys(), ...b.keys()])) {
    const before = a.get(cid) ?? 0, after = b.get(cid) ?? 0;
    if (after < before) out.push({ customer_id: cid, before, after, change: after - before });
  }
  return out.sort((x, y) => x.change - y.change);
}
