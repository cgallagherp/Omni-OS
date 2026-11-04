// Shared Integrations views (server-safe). Status uses the fixed status tokens, never brand
// colours; the basis badge keeps stated, inferred and AI-recommended items apart.
import Link from "next/link";
import { FileText, Hand, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { HEALTH_LABEL, HEALTH_TONE, type Health } from "@/lib/domain/integration";
import { formatMoney } from "@/lib/domain/format";
import { BASIS_HELP, BASIS_LABEL, ITEM_STATUS_LABEL, SYNERGY_LABEL, SYNERGY_TONE, type Citation, type CitedPassage, type SynergyStatus } from "@/lib/data/integration";
import { cn } from "@/lib/utils";

/** Money held in integer pence, shown compactly in pounds. */
export const pence = (v: number | null | undefined) => (v === null || v === undefined ? "—" : formatMoney(v / 100));

export function HealthBadge({ health, className }: { health: Health; className?: string }) {
  return <Badge variant={HEALTH_TONE[health]} className={className}>{HEALTH_LABEL[health]}</Badge>;
}

export function SynergyBadge({ status }: { status: SynergyStatus }) {
  return <Badge variant={SYNERGY_TONE[status]}>{SYNERGY_LABEL[status]}</Badge>;
}

export function ItemStatusBadge({ status }: { status: string }) {
  const v = status === "done" ? "done" : status === "blocked" ? "off" : status === "in_progress" ? "on" : "none";
  return <Badge variant={v}>{ITEM_STATUS_LABEL[status] ?? status}</Badge>;
}

export function PlaybookStatus({ status }: { status: string }) {
  return <Badge variant={status === "approved" ? "on" : status === "draft" ? "risk" : status === "rejected" ? "off" : "none"} className="capitalize">{status === "draft" ? "Draft — awaiting approval" : status}</Badge>;
}

export function BasisBadge({ basis }: { basis: string | null | undefined }) {
  if (!basis) return null;
  return (
    <Badge variant={basis === "stated" ? "brand" : basis === "inferred" ? "outline" : "default"} title={BASIS_HELP[basis]} className={cn(basis === "recommendation" && "border-dashed border-foreground/30 bg-transparent text-foreground/80")}>
      {basis === "recommendation" && <Sparkles />}
      {BASIS_LABEL[basis] ?? basis}
    </Badge>
  );
}

export function HumanOnlyBadge() {
  return <Badge variant="outline" title="Contracts, people, pricing or consent: people do this work; the agent never actions it."><Hand /> People only</Badge>;
}

export function Synthetic() {
  return <Badge variant="none" title="Simulated data, not live company records">Simulated</Badge>;
}

/** Evidence: the exact passages an item rests on, linked to the source document passage. */
export function Citations({ citations, cited, slug, className }: { citations: Citation[]; cited: Map<string, CitedPassage>; slug: string; className?: string }) {
  if (!citations.length) return <p className={cn("text-xs text-muted-foreground", className)}>No supporting passage — an AI recommendation needing an explicit decision.</p>;
  return (
    <ul className={cn("space-y-1.5", className)}>
      {citations.map((c, i) => {
        const p = cited.get(c.passage_id);
        return (
          <li key={`${c.passage_id}-${i}`} className="rounded-md border-l-2 border-brand/50 bg-muted/40 px-2.5 py-1.5">
            <p className="text-[12.5px] text-foreground/85 italic">“{c.quote}”</p>
            {p ? (
              <Link href={`/c/${slug}/integrations/documents/${p.document_id}#p-${p.id}`} className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground">
                <FileText className="size-3" /> {p.document_title}{p.heading ? ` · ${p.heading}` : ""}
              </Link>
            ) : (
              <span className="mt-0.5 block text-[11px] text-off-ink">Cited passage not found</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Progress that means something: items whose completion criteria are verified. */
export function CompletionMeter({ complete, unverified, overdue, total, className }: { complete: number; unverified: number; overdue: number; total: number; className?: string }) {
  const t = Math.max(1, total);
  return (
    <div className={cn("min-w-32", className)}>
      <div className="flex h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
        <div className="bg-on" style={{ width: `${(complete / t) * 100}%` }} />
        <div className="bg-risk" style={{ width: `${(unverified / t) * 100}%` }} />
        <div className="bg-off/70" style={{ width: `${(overdue / t) * 100}%` }} />
      </div>
      <p className="mt-1 text-[11px] text-muted-foreground tabular-nums">
        {complete}/{total} verified complete{unverified ? ` · ${unverified} done, not verified` : ""}{overdue ? ` · ${overdue} overdue` : ""}
      </p>
    </div>
  );
}

/** Target vs verified actual. Forecasts are never counted. */
export function SynergyBar({ target, verified, className }: { target: number; verified: number; className?: string }) {
  const pct = target > 0 ? Math.min(100, (verified / target) * 100) : 0;
  return (
    <div className={cn("min-w-28", className)}>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden><div className="h-full bg-on" style={{ width: `${pct}%` }} /></div>
      <p className="mt-1 text-[11px] text-muted-foreground tabular-nums">{pence(verified)} of {pence(target)} verified</p>
    </div>
  );
}

export function Tile({ label, value, hint, tone }: { label: string; value: React.ReactNode; hint?: React.ReactNode; tone?: "off" | "risk" | "on" }) {
  return (
    <div className="rounded-lg border bg-card p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={cn("mt-1 text-lg font-semibold tabular-nums", tone === "off" && "text-off-ink", tone === "risk" && "text-risk-ink", tone === "on" && "text-on-ink")}>{value}</p>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
