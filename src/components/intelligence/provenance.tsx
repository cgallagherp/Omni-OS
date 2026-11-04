"use client";
import Link from "next/link";
import { Info } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { DataStatusBadge, type DataStatus } from "./status";

export interface Provenance { name: string; definition: string; formula: string; period: string; source: string; calc: string; status: DataStatus; synthetic: boolean; drill?: string }

/** Definition, period, source, calculation and data status for a figure. */
export function MetricInfo({ p }: { p: Provenance }) {
  return (
    <Popover>
      <PopoverTrigger aria-label={`About ${p.name}`} className="inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground">
        <Info className="size-3.5" />
      </PopoverTrigger>
      <PopoverContent className="w-80 space-y-2 text-xs" align="end">
        <div className="flex items-start justify-between gap-2">
          <p className="text-[13px] font-semibold">{p.name}</p>
          <DataStatusBadge status={p.status} synthetic={p.synthetic} />
        </div>
        <p className="text-muted-foreground">{p.definition}</p>
        <p className="rounded bg-muted px-2 py-1 font-mono text-[11px]">{p.formula}</p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 border-t pt-2 text-[11.5px]">
          <dt className="text-muted-foreground">Period</dt>
          <dd>{p.period}</dd>
          <dt className="text-muted-foreground">Source</dt>
          <dd className="font-mono text-[11px]">{p.source}</dd>
          <dt className="text-muted-foreground">Calculation</dt>
          <dd className="font-mono text-[11px]">{p.calc}</dd>
        </dl>
        {p.drill && (
          <Link href={p.drill} className="inline-block text-brand-ink hover:underline">
            Underlying records →
          </Link>
        )}
      </PopoverContent>
    </Popover>
  );
}
