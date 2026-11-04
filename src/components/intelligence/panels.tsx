import Link from "next/link";
import { AlertTriangle, ArrowDownRight, ArrowUpRight, Bot, CheckCircle2, XCircle } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { DqCheck } from "@/lib/metrics/intelligence";
import { delta, fmt, words, type Unit } from "./format";
import { MetricInfo, type Provenance } from "./provenance";
import { DataStatusBadge } from "./status";

/** A headline figure with its comparison, target and provenance. */
export function KpiTile({ label, value, unit, compare, target, direction, provenance, href, className }: { label: string; value: number | null; unit: Unit; compare?: { label: string; value: number | null } | null; target?: { label: string; value: number | null } | null; direction: "higher" | "lower" | "neutral"; provenance?: Provenance; href?: string; className?: string }) {
  const d = compare ? delta(value, compare.value, unit) : null;
  const good = d && direction !== "neutral" ? (direction === "higher" ? d.value > 0 : d.value < 0) : null;
  const vsTarget = target?.value !== null && target?.value !== undefined && value !== null ? (direction === "lower" ? value <= target.value : value >= target.value) : null;
  return (
    <Card className={cn("relative p-3", className)}>
      <div className="flex items-start justify-between gap-1">
        {href ? <Link href={href} className="text-xs font-medium text-muted-foreground hover:text-foreground hover:underline">{label}</Link> : <p className="text-xs font-medium text-muted-foreground">{label}</p>}
        {provenance && <MetricInfo p={provenance} />}
      </div>
      <p className="mt-1 text-[22px] leading-tight font-semibold tracking-tight tabular">{value === null ? <span className="text-base text-muted-foreground">Not reported</span> : fmt(value, unit)}</p>
      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px]">
        {d && (
          <span className={cn("inline-flex items-center gap-0.5 font-medium", good === null ? "text-muted-foreground" : good ? "text-[var(--status-on-ink)]" : "text-[var(--status-off-ink)]")}>
            {d.value >= 0 ? <ArrowUpRight className="size-3" /> : <ArrowDownRight className="size-3" />}
            {d.text}
            <span className="font-normal text-muted-foreground">{compare!.label.toLowerCase()}</span>
          </span>
        )}
        {target && target.value !== null && target.value !== undefined && (
          <span className={cn(vsTarget === false ? "text-[var(--status-off-ink)]" : "text-muted-foreground")}>
            {target.label} {fmt(target.value, unit)}
          </span>
        )}
      </div>
      {provenance && (
        <div className="mt-2">
          <DataStatusBadge status={provenance.status} synthetic={provenance.synthetic} />
        </div>
      )}
    </Card>
  );
}

/** The agents' open investigations in this module's domains. */
export function InvestigationsPanel({ slug, items, agents }: { slug: string; items: Array<{ id: string; title: string; status: string; summary: string | null; domain: string }>; agents: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-1.5"><Bot className="size-3.5" /> Open agent investigations</CardTitle>
        <span className="text-xs text-muted-foreground">{agents}</span>
      </CardHeader>
      {items.length === 0 ? (
        <CardContent className="text-[13px] text-muted-foreground">No open investigations. The agents open one when a deviation crosses a threshold.</CardContent>
      ) : (
        <ul className="divide-y">
          {items.map((v) => (
            <li key={v.id} className="px-4 py-2.5">
              <div className="flex items-start justify-between gap-2">
                <Link href={`/c/${slug}/agents/investigations/${v.id}`} className="min-w-0 text-[13px] font-medium hover:underline">{v.title}</Link>
                <span className={cn("shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-medium", v.status === "awaiting_approval" || v.status === "escalated" ? "bg-[var(--status-risk-bg)] text-[var(--status-risk-ink)]" : "bg-muted text-muted-foreground")}>{words(v.status)}</span>
              </div>
              {v.summary && <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{v.summary}</p>}
              <p className="mt-0.5 text-[11px] text-muted-foreground capitalize">{words(v.domain)}</p>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** Revenue or logo retention by cohort and age. Cells are coloured by value relative to 100%; partial cells are marked. */
export function CohortHeatmap({ rows, ages, basis, ageLabel, drill }: { rows: Array<{ key: string; label: string; members: number; initial: number; cells: Array<{ age: number; value: number | null; reached: number; partial: boolean }> }>; ages: number[]; basis: "revenue" | "logo"; ageLabel: string; drill: (cohort: string, age: number) => string }) {
  const color = (v: number | null) => {
    if (v === null) return undefined;
    // revenue retention can exceed 100%: brand tint above, neutral-to-warm below
    if (v >= 100) return `color-mix(in oklab, var(--brand) ${Math.min(80, 18 + (v - 100) * 1.6)}%, var(--card))`;
    return `color-mix(in oklab, var(--status-off) ${Math.min(70, (100 - v) * 1.4)}%, var(--card))`;
  };
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-separate border-spacing-0.5 text-[11.5px] tabular">
        <thead>
          <tr className="text-muted-foreground">
            <th className="sticky left-0 bg-card px-2 py-1 text-left font-medium">Cohort</th>
            <th className="px-2 py-1 text-right font-medium">Customers</th>
            <th className="px-2 py-1 text-right font-medium">Initial ARR</th>
            {ages.map((a) => <th key={a} className="px-1 py-1 text-center font-medium">{ageLabel}{a}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td className="sticky left-0 bg-card px-2 py-1 font-medium whitespace-nowrap">{r.label}</td>
              <td className="px-2 py-1 text-right">{r.members}</td>
              <td className="px-2 py-1 text-right">{fmt(r.initial, "pence")}</td>
              {ages.map((a) => {
                const c = r.cells.find((x) => x.age === a);
                if (!c || c.value === null) return <td key={a} />;
                return (
                  <td key={a} className="p-0">
                    <Link
                      href={drill(r.key, a)}
                      title={`${r.label}, ${ageLabel}${a}: ${fmt(c.value, "pct")} ${basis === "revenue" ? "of initial ARR" : "of customers active"}${c.partial ? ` (${c.reached} of ${r.members} customers have reached this age)` : ""}`}
                      className={cn("block min-w-12 rounded px-1 py-1 text-center hover:ring-2 hover:ring-ring", c.partial && "bg-[repeating-linear-gradient(135deg,transparent,transparent_3px,rgba(0,0,0,0.06)_3px,rgba(0,0,0,0.06)_5px)] italic")}
                      style={{ backgroundColor: color(c.value) }}
                    >
                      {Math.round(c.value)}%
                    </Link>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Deterministic data-quality checks: what failed, where to fix it. */
export function DqChecks({ rows }: { rows: DqCheck[] }) {
  const order = { fail: 0, warn: 1, pass: 2 };
  const sorted = [...rows].sort((a, b) => order[a.status] - order[b.status]);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Data-quality checks</CardTitle>
        <span className="text-xs text-muted-foreground">{rows.filter((r) => r.status === "fail").length} failing · {rows.filter((r) => r.status === "warn").length} warnings · {rows.filter((r) => r.status === "pass").length} passing</span>
      </CardHeader>
      <ul className="divide-y">
        {sorted.map((r) => (
          <li key={r.key} className="grid gap-1 px-4 py-2.5 text-[13px] md:grid-cols-[1.4fr_0.8fr_1.6fr]">
            <div className="flex items-start gap-2">
              {r.status === "pass" ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-[var(--status-on)]" /> : r.status === "fail" ? <XCircle className="mt-0.5 size-4 shrink-0 text-[var(--status-off)]" /> : <AlertTriangle className="mt-0.5 size-4 shrink-0 text-[var(--status-risk-ink)]" />}
              <div>
                <p className="font-medium">{r.title}</p>
                <p className="text-xs text-muted-foreground">
                  {r.detail}
                  {r.amount ? ` · ${fmt(r.amount, "pence", { precise: true })}` : ""}
                </p>
              </div>
            </div>
            <p className="font-mono text-[11px] text-muted-foreground">{r.source}</p>
            <div className="text-xs">
              <p className={cn(r.status === "pass" ? "text-muted-foreground" : "text-foreground")}>{r.remediation}</p>
              {r.sample.length > 0 && <p className="mt-0.5 truncate text-[11px] text-muted-foreground" title={r.sample.join("; ")}>e.g. {r.sample.join("; ")}</p>}
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export interface Definition { key: string; name: string; unit: string; definition: string; formula: string; source: string; calc: string; notes?: string }

export function DefinitionsList({ defs }: { defs: Definition[] }) {
  return (
    <Card>
      <ul className="divide-y">
        {defs.map((d) => (
          <li key={d.key} className="grid gap-2 px-4 py-3 text-[13px] lg:grid-cols-[1fr_1.6fr_1fr]">
            <div>
              <p className="font-semibold">{d.name}</p>
              <p className="font-mono text-[11px] text-muted-foreground">{d.key} · {d.unit}</p>
            </div>
            <div>
              <p>{d.definition}</p>
              <p className="mt-1 rounded bg-muted px-2 py-1 font-mono text-[11px]">{d.formula}</p>
              {d.notes && <p className="mt-1 text-xs text-muted-foreground">{d.notes}</p>}
            </div>
            <div className="text-xs text-muted-foreground">
              <p>Source: <span className="font-mono">{d.source}</span></p>
              <p>Calculation: <span className="font-mono">{d.calc}</span></p>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}
