import { FlaskConical } from "lucide-react";
import { cn } from "@/lib/utils";

export type DataStatus = "complete" | "reconciled" | "incomplete" | "unreconciled" | "missing";
const TONE: Record<DataStatus, string> = {
  complete: "bg-[var(--status-none-bg)] text-[var(--status-none-ink)]",
  reconciled: "bg-[var(--status-none-bg)] text-[var(--status-none-ink)]",
  incomplete: "bg-[var(--status-risk-bg)] text-[var(--status-risk-ink)]",
  unreconciled: "bg-[var(--status-off-bg)] text-[var(--status-off-ink)]",
  missing: "bg-[var(--status-none-bg)] text-[var(--status-none-ink)]",
};
const LABEL: Record<DataStatus, string> = { complete: "complete", reconciled: "reconciles", incomplete: "incomplete", unreconciled: "does not reconcile", missing: "not reported" };

/** Simulated data is always labelled "Synthetic" — never "validated". */
export function DataStatusBadge({ status, synthetic, className, title }: { status: DataStatus; synthetic: boolean; className?: string; title?: string }) {
  return (
    <span title={title} className={cn("inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium whitespace-nowrap", TONE[status], className)}>
      {synthetic && <FlaskConical className="size-3" aria-hidden />}
      {synthetic ? "Synthetic · " : ""}{LABEL[status]}
    </span>
  );
}

export function SyntheticBanner({ what }: { what: string }) {
  return (
    <div className="mb-4 flex items-start gap-2 rounded-md border border-dashed bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
      <FlaskConical className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <p>
        <span className="font-medium text-foreground">Simulated data.</span> {what} are flagged synthetic: generated for demonstration, not the company&apos;s actual performance, and never validated. Connecting the company&apos;s own systems replaces them without changes to this module.
      </p>
    </div>
  );
}
