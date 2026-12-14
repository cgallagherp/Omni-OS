// Display formatting for Intelligence screens (pure; safe in server and client components).
// Money is integer pence; percentages are already ×100 (98.5 means 98.5%).
export type Unit = "pence" | "pct" | "count" | "fte" | "days" | "ratio";

export function fmt(v: number | null | undefined, unit: Unit, opts: { signed?: boolean; precise?: boolean; decimals?: number } = {}): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  const sign = opts.signed && v > 0 ? "+" : v < 0 ? "−" : "";
  const a = Math.abs(v);
  if (unit === "pence") {
    const p = a / 100;
    if (opts.precise) return `${sign}£${Math.round(p).toLocaleString("en-GB")}`;
    if (p >= 1e6) return `${sign}£${(p / 1e6).toFixed(p >= 1e7 ? 1 : 2)}m`;
    if (p >= 1e4) return `${sign}£${Math.round(p / 1e3).toLocaleString("en-GB")}k`;
    return `${sign}£${Math.round(p).toLocaleString("en-GB")}`;
  }
  if (unit === "pct") return `${sign}${a.toFixed(opts.decimals ?? 1)}%`;
  if (unit === "days") return `${sign}${Math.round(a).toLocaleString("en-GB")} d`;
  if (unit === "ratio") return `${sign}${a.toFixed(opts.decimals ?? 2)}`;
  if (unit === "fte") return `${sign}${a.toLocaleString("en-GB", { maximumFractionDigits: 1 })}`;
  return `${sign}${a.toLocaleString("en-GB", { maximumFractionDigits: opts.decimals ?? 0 })}`;
}

/** Change from `prev` to `cur`: percentage for money/counts, points for percentages. */
export function delta(cur: number | null | undefined, prev: number | null | undefined, unit: Unit): { value: number; text: string } | null {
  if (cur === null || cur === undefined || prev === null || prev === undefined) return null;
  if (unit === "pct") { const d = Math.round((cur - prev) * 10) / 10; return { value: d, text: `${d > 0 ? "+" : d < 0 ? "−" : ""}${Math.abs(d).toFixed(1)} pts` }; }
  if (prev === 0) return null;
  const d = Math.round(((cur - prev) / Math.abs(prev)) * 1000) / 10;
  return { value: d, text: `${d > 0 ? "+" : d < 0 ? "−" : ""}${Math.abs(d).toFixed(1)}%` };
}

/** Axis ticks. */
export function tick(v: number, unit: Unit): string {
  if (unit === "pct") return `${Math.round(v)}%`;
  if (unit === "pence") {
    const p = Math.abs(v) / 100, s = v < 0 ? "−" : "";
    if (p >= 1e6) return `${s}£${(p / 1e6).toFixed(1)}m`;
    if (p >= 1e3) return `${s}£${Math.round(p / 1e3)}k`;
    return `${s}£${Math.round(p)}`;
  }
  return v.toLocaleString("en-GB", { maximumFractionDigits: 1 });
}

export const words = (s: string) => s.replace(/_/g, " ");
export const cap = (s: string) => { const w = words(s); return w.charAt(0).toUpperCase() + w.slice(1); };
