// Display formatting shared by pages (pure; safe in server and client components).
export const gbp = (pence: number | null | undefined, opts: { compact?: boolean } = {}) => {
  if (pence === null || pence === undefined) return "—";
  const v = pence / 100;
  if (opts.compact && Math.abs(v) >= 1_000_000) return `£${(v / 1_000_000).toFixed(2)}m`;
  if (opts.compact && Math.abs(v) >= 10_000) return `£${Math.round(v / 1000).toLocaleString("en-GB")}k`;
  return `£${Math.round(v).toLocaleString("en-GB")}`;
};
export function kpiValue(unit: string, v: number | null | undefined) {
  if (v === null || v === undefined) return "Not reported";
  switch (unit) {
    case "gbp": return gbp(v, { compact: true });
    case "pct": return `${v.toFixed(1)}%`;
    case "ratio": return `${v.toFixed(2)}x`;
    case "days": return `${v} days`;
    default: return v.toLocaleString("en-GB");
  }
}
export const date = (d: Date | string | null | undefined) => (d ? new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—");
export const dateTime = (d: Date | string | null | undefined) => (d ? new Date(d).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
export const words = (s: string) => s.replace(/_/g, " ");
export const AGENT_NAMES: Record<string, string> = {
  principal: "Principal", ceo: "CEO Agent", commercial: "Commercial", execution: "Execution", ma: "M&A", integration: "M&A Integration",
  retention: "Retention", revenue: "Revenue Intelligence", cost: "Cost Intelligence",
  leadgen: "Lead Generation", conversion: "Conversion", delivery: "Case Delivery", outcomes: "Client Outcomes",
};
export const agentName = (k: string | null | undefined) => (k ? AGENT_NAMES[k] ?? k : "Management");

export type Tone = "on" | "risk" | "off" | "done" | "none" | "brand" | "outline";
export function tone(status: string | null | undefined): Tone {
  switch (status) {
    case "on_track": case "achieved": case "succeeded": case "executed": case "resolved": case "done": case "approved": case "authorised": return "on";
    case "at_risk": case "improving": case "awaiting_approval": case "investigating": case "reviewing": case "deciding": case "acting": case "monitoring": case "in_progress": case "active": return "risk";
    case "off_track": case "failed": case "worse": case "rejected": case "blocked": case "escalated": return "off";
    case "no_change": case "not_reported": case "not_measurable": case "stale": case "dismissed": case "abandoned": case "cancelled": return "none";
    default: return "outline";
  }
}

const PCT_MEASURES = ["landing_page_form_rate", "script_step_coverage", "enquiry_to_signed", "attach_rate"];
const MONEY_MEASURES = ["arr_segment", "arr_product", "category_cost_month", "channel_cost_per_enquiry"];
/** Format an outcome measure value: money measures are held in pence. */
export function measureValue(measure: string | undefined, v: number | null | undefined) {
  if (v === null || v === undefined) return "n/a";
  if (measure && MONEY_MEASURES.includes(measure)) return gbp(v, { compact: true });
  if (measure === "pipeline_coverage") return `${v}x`;
  if (measure && PCT_MEASURES.includes(measure)) return `${v}%`;
  return String(v);
}
