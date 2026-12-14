// Server-side loader for the Revenue and Cost Intelligence screens: the governed business snapshot
// (read with the web role), the signed-in company context, URL-driven period and filters, and the
// agents' open investigations. All figures come from src/lib/metrics/*.
import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { getCompanyContext } from "@/lib/auth";
import { pool, q } from "@/lib/db";
import { loadBusiness, type Business } from "@/lib/data/business";
import type { ArrRow } from "@/lib/metrics/revenue";
import { clampPeriod, GRAINS, monthLabel, periodFor, type Grain, type Period } from "@/lib/metrics/intelligence";

export type SearchParams = Record<string, string | string[] | undefined>;
export const str = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

const business = cache(async () => loadBusiness(pool("app"), new Date().toISOString().slice(0, 10)));

export const loadIntel = cache(async (slug: string) => {
  const ctx = await getCompanyContext(slug);
  const b = await business();
  const arrMonths = [...new Set(b.arr.map((r) => r.month))].sort();
  const costMonths = [...new Set(b.ledger.map((r) => r.month))].sort();
  return {
    ctx, b, slug,
    base: `/c/${slug}`,
    firstMonth: arrMonths[0] ?? b.lastMonth,
    arrMonths,
    costMonths,
    segmentName: (k: string) => b.company.business_model.segments.find((s) => s.key === k)?.name ?? k.replace(/_/g, " "),
    productName: (k: string) => b.products.find((p) => p.key === k)?.name ?? k,
    customerName: (id: string) => b.customers.find((c) => c.id === id)?.name ?? id,
    personName: (id: string | null | undefined) => (id ? b.people.find((p) => p.id === id)?.name ?? "—" : "Unassigned"),
  };
});
export type Intel = Awaited<ReturnType<typeof loadIntel>>;

/** Revenue Intelligence (ARR) context; claims-services companies are sent to their Revenue Engine instead. */
export async function loadRevenueIntel(slug: string): Promise<Intel> {
  const i = await loadIntel(slug);
  if (i.b.kind === "claims_services") redirect(`/c/${slug}/revenue-engine`);
  return i;
}

/** Period from ?g=&end=YYYY-MM, limited to months with data (and an opening month when `needsOpening`). */
export function viewPeriod(sp: SearchParams, months: string[], fallback: Grain, needsOpening = true): { grain: Grain; end: string; period: Period; ends: string[] } {
  const g = str(sp.g);
  const grain = (GRAINS as string[]).includes(g ?? "") ? (g as Grain) : fallback;
  const ends = [...(needsOpening ? months.slice(1) : months)].reverse();
  const e = str(sp.end);
  const end = e && ends.includes(`${e}-01`) ? `${e}-01` : ends[0] ?? months[months.length - 1];
  const p = periodFor(grain, end);
  const first = months[0] ?? end;
  const period = needsOpening ? clampPeriod(p, first) ?? p : p.from < first ? { ...p, from: first, months: p.months.filter((m) => m >= first), partial: true, label: `${p.label} (from ${monthLabel(first, true)})` } : p;
  return { grain, end, period, ends };
}

// ---------------------------------------------------------------------------
// Revenue filters (?f_segment=a,b&f_region=…&f_product=…)
// ---------------------------------------------------------------------------
export const REVENUE_DIMS = ["segment", "region", "product"] as const;
export type RevenueDim = (typeof REVENUE_DIMS)[number];

export function revenueFilters(i: Intel, sp: SearchParams) {
  const pick = (k: RevenueDim) => (str(sp[`f_${k}`]) ?? "").split(",").filter(Boolean);
  const f = { segment: pick("segment"), region: pick("region"), product: pick("product") };
  const cust = new Map(i.b.customers.map((c) => [c.id, c]));
  const active = f.segment.length || f.region.length || f.product.length;
  const filter = active
    ? (r: ArrRow) => {
        const c = cust.get(r.customer_id);
        return (!f.segment.length || f.segment.includes(c?.segment ?? "")) && (!f.region.length || f.region.includes(c?.region ?? "")) && (!f.product.length || f.product.includes(r.product_key));
      }
    : undefined;
  const dims = [
    { key: "segment", label: "Segment", values: [...new Set(i.b.customers.map((c) => c.segment))].sort().map((v) => ({ key: v, label: i.segmentName(v) })) },
    { key: "region", label: "Region", values: [...new Set(i.b.customers.map((c) => c.region).filter((x): x is string => !!x))].sort().map((v) => ({ key: v, label: v })) },
    { key: "product", label: "Product", values: i.b.products.map((p) => ({ key: p.key, label: p.name })) },
  ];
  const chips = dims.map((d) => ({ key: d.key, label: d.label, values: d.values.filter((v) => f[d.key as RevenueDim].includes(v.key)) })).filter((c) => c.values.length);
  return { filter, rows: filter ? i.b.arr.filter(filter) : i.b.arr, dims, chips, active: !!active };
}

/** Grouping functions for revenue rows. */
export function revenueGroup(i: Intel, group: string): { key: (r: ArrRow) => string; label: (k: string) => string } {
  const cust = new Map(i.b.customers.map((c) => [c.id, c]));
  if (group === "product") return { key: (r) => r.product_key, label: i.productName };
  if (group === "region") return { key: (r) => cust.get(r.customer_id)?.region ?? "(none)", label: (k) => k };
  return { key: (r) => cust.get(r.customer_id)?.segment ?? "(none)", label: i.segmentName };
}

/** Query string carrying the period and filters to another tab. */
export function keepParams(sp: SearchParams, drop: string[] = []): URLSearchParams {
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    const s = str(v);
    if (s && !drop.includes(k) && (k === "g" || k === "end" || k.startsWith("f_"))) out.set(k, s);
  }
  return out;
}
export function withParams(path: string, base: URLSearchParams, extra: Record<string, string | null> = {}) {
  const q2 = new URLSearchParams(base);
  for (const [k, v] of Object.entries(extra)) if (v === null) q2.delete(k); else q2.set(k, v);
  const s = q2.toString();
  return s ? `${path}?${s}` : path;
}

// ---------------------------------------------------------------------------
// Agents
// ---------------------------------------------------------------------------
export interface OpenInvestigation { id: string; title: string; status: string; summary: string | null; domain: string }

/** The agents' open investigations in these domains (read with the web role). */
export async function openInvestigations(domains: string[]): Promise<OpenInvestigation[]> {
  return q<OpenInvestigation>(pool("app"),
    "select id, title, status, summary, domain from investigations where domain = any($1) and status not in ('resolved','dismissed') order by opened_at desc limit 8", [domains]);
}

export type { Business };
