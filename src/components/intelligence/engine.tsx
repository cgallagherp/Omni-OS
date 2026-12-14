// Presentation pieces for the Revenue Engine screens (server components; no calculations).
import Link from "next/link";
import { ArrowDownRight, ArrowUpRight, Database, Hourglass } from "lucide-react";
import { Card } from "@/components/ui/card";
import { StatusBadge } from "@/components/os/status";
import { cn } from "@/lib/utils";
import { delta, fmt, type Unit } from "./format";
import { MetricInfo, type Provenance } from "./provenance";
import { DataStatusBadge } from "./status";

export const unitOf = (u: string): Unit => (u === "gbp" ? "pence" : u === "pct" ? "pct" : u === "days" ? "days" : u === "ratio" ? "ratio" : "count");

/** Where a figure comes from, e.g. "Google Analytics 4 (simulated)". */
export function SourceChip({ label, simulated, className }: { label: string; simulated?: boolean; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] whitespace-nowrap text-muted-foreground", simulated && "border-dashed", className)}>
      <Database className="size-3" aria-hidden /> {label}
    </span>
  );
}

/** An immature cohort: still inside its conversion window, so its rates will rise. */
export function Maturing({ days, of, className }: { days?: number; of?: number; className?: string }) {
  return (
    <span title={days !== undefined && of ? `${days} of ${of} days observed — still converting` : "Still converting"} className={cn("inline-flex items-center gap-0.5 rounded bg-muted px-1 py-px text-[10px] font-medium whitespace-nowrap text-muted-foreground", className)}>
      <Hourglass className="size-2.5" aria-hidden /> maturing{days !== undefined && of ? ` ${Math.min(days, of)}/${of}d` : ""}
    </span>
  );
}

/** A rate with its sample, or "too few" below the minimum sample. */
export function Rate({ value, n, min, unit = "pct", className }: { value: number | null; n: number; min: number; unit?: Unit; className?: string }) {
  if (value === null) return <span className={cn("text-muted-foreground", className)} title={`n = ${n}; at least ${min} needed`}>{n < min ? "too few" : "—"}<span className="ml-1 text-[10.5px]">n={n}</span></span>;
  return <span className={className}>{fmt(value, unit)}<span className="ml-1 text-[10.5px] text-muted-foreground">n={n.toLocaleString("en-GB")}</span></span>;
}

/** Headline KPI: value for the month, prior three-month average, target and the deterministic status. */
export function EngineKpi({ label, value, unit, prior, target, direction, status, provenance, href }: { label: string; value: number | null; unit: Unit; prior: number | null; target: number | null; direction: "higher" | "lower"; status: "on_track" | "at_risk" | "off_track" | "not_reported"; provenance: Provenance; href?: string }) {
  const d = delta(value, prior, unit);
  const good = d ? (direction === "higher" ? d.value > 0 : d.value < 0) : null;
  return (
    <Card className="p-3">
      <div className="flex items-start justify-between gap-1">
        {href ? <Link href={href} className="text-xs font-medium text-muted-foreground hover:text-foreground hover:underline">{label}</Link> : <p className="text-xs font-medium text-muted-foreground">{label}</p>}
        <MetricInfo p={provenance} />
      </div>
      <p className="mt-1 text-[22px] leading-tight font-semibold tracking-tight tabular">{value === null ? <span className="text-base text-muted-foreground">Not reported</span> : fmt(value, unit)}</p>
      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px]">
        {d && (
          <span className={cn("inline-flex items-center gap-0.5 font-medium", good ? "text-[var(--status-on-ink)]" : "text-[var(--status-off-ink)]")}>
            {d.value >= 0 ? <ArrowUpRight className="size-3" /> : <ArrowDownRight className="size-3" />}
            {d.text}<span className="font-normal text-muted-foreground">vs prior 3-mo avg</span>
          </span>
        )}
        {target !== null && <span className="text-muted-foreground">Target {direction === "higher" ? "≥" : "≤"} {fmt(target, unit)}</span>}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <StatusBadge status={status === "not_reported" ? "no_data" : status} />
        <DataStatusBadge status={value === null ? "missing" : provenance.status} synthetic={provenance.synthetic} />
      </div>
    </Card>
  );
}

/** Cell background for a 0–100 coverage or rate value: brand tint, never a status colour. */
export const heat = (v: number | null, lo = 30, hi = 100) => (v === null ? undefined : `color-mix(in oklab, var(--brand) ${Math.round(8 + Math.max(0, Math.min(1, (v - lo) / (hi - lo))) * 52)}%, var(--card))`);

export const th = "px-2 py-1.5 text-right font-medium";
export const thL = "px-4 py-1.5 text-left font-medium";
export const tdL = "px-4 py-1.5";
export const td = "px-2 py-1.5 text-right";

export function Signed({ v, unit, invert, suffix, className }: { v: number | null; unit: Unit; invert?: boolean; suffix?: string; className?: string }) {
  if (v === null) return <span className="text-muted-foreground">—</span>;
  const bad = invert ? v > 0 : v < 0;
  return <span className={cn(v === 0 ? "text-muted-foreground" : bad ? "text-[var(--status-off-ink)]" : "text-[var(--status-on-ink)]", className)}>{unit === "pct" ? `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)}${suffix ?? " pts"}` : fmt(v, unit, { signed: true })}</span>;
}

/** Series colours for server components (charts.tsx's SERIES is a client-module export). Brand-derived chart tokens. */
export const PALETTE = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--brand-accent)", "var(--brand-secondary)", "var(--chart-muted)"];
