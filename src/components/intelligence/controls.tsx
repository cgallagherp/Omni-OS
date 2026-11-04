"use client";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState, useTransition } from "react";
import { ChevronDown, Download, Filter, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

function useUrl() {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const [pending, start] = useTransition();
  const set = (patch: Record<string, string | null>, drop: string[] = ["page"]) => {
    const q = new URLSearchParams(sp.toString());
    for (const k of drop) q.delete(k);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === "") q.delete(k);
      else q.set(k, v);
    }
    start(() => router.push(`${pathname}${q.size ? `?${q}` : ""}`, { scroll: false }));
  };
  return { sp, set, pending };
}

const sel = "h-8 rounded-md border bg-card px-2 text-[13px] font-medium shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring";
const GRAIN_LABEL: Record<string, string> = { month: "Month", quarter: "Quarter", year: "Year", ltm: "LTM" };
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const label = (m: string) => `${MON[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

/** Reporting period: grain (month / quarter / year / LTM) and the month it ends. */
export function PeriodControls({ grains, grain, end, months }: { grains: string[]; grain: string; end: string; months: string[] }) {
  const { set, pending } = useUrl();
  return (
    <div className="flex flex-wrap items-center gap-2">
      {grains.length > 1 && (
        <div role="radiogroup" aria-label="Period" className="flex rounded-md border bg-card p-0.5 shadow-xs">
          {grains.map((g) => (
            <button key={g} role="radio" aria-checked={g === grain} onClick={() => set({ g })} className={cn("h-7 rounded px-2.5 text-[12.5px] font-medium", g === grain ? "bg-brand-subtle text-brand-ink" : "text-muted-foreground hover:text-foreground")}>
              {GRAIN_LABEL[g] ?? g}
            </button>
          ))}
        </div>
      )}
      <label className="sr-only" htmlFor="period-end">Period ending</label>
      <select id="period-end" className={sel} value={end.slice(0, 7)} onChange={(e) => set({ end: e.target.value })}>
        {months.map((m) => (
          <option key={m} value={m.slice(0, 7)}>
            {grain === "month" ? label(m) : `to ${label(m)}`}
          </option>
        ))}
      </select>
      {pending && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Loading" />}
    </div>
  );
}

export interface DimOption { key: string; label: string; values: Array<{ key: string; label: string }> }

/** Multi-dimension filters held in the URL (?f_<dimension>=a,b). */
export function FilterBar({ dims, active }: { dims: DimOption[]; active: Array<{ key: string; label: string; values: Array<{ key: string; label: string }> }> }) {
  const { sp, set } = useUrl();
  const [open, setOpen] = useState<string | null>(null);
  const current = (k: string) => (sp.get(`f_${k}`) ?? "").split(",").filter(Boolean);
  const toggle = (k: string, v: string) => {
    const cur = current(k);
    const next = cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v];
    set({ [`f_${k}`]: next.join(",") || null });
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="outline" size="sm">
            <Filter /> Filters{active.length ? ` (${active.reduce((s, a) => s + a.values.length, 0)})` : ""}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="max-h-[70vh] w-72 overflow-y-auto p-0">
          {dims.filter((d) => d.values.length).map((d) => (
            <div key={d.key} className="border-b last:border-0">
              <button className="flex w-full items-center justify-between px-3 py-2 text-left text-[13px] font-medium hover:bg-accent" onClick={() => setOpen(open === d.key ? null : d.key)} aria-expanded={open === d.key}>
                {d.label}
                <span className="flex items-center gap-1 text-xs text-muted-foreground">
                  {current(d.key).length || ""}
                  <ChevronDown className={cn("size-3.5 transition-transform", open === d.key && "rotate-180")} />
                </span>
              </button>
              {open === d.key && (
                <ul className="space-y-1 px-3 pb-2">
                  {d.values.map((v) => (
                    <li key={v.key}>
                      <label className="flex cursor-pointer items-center gap-2 text-[13px]">
                        <Checkbox checked={current(d.key).includes(v.key)} onCheckedChange={() => toggle(d.key, v.key)} />
                        {v.label}
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </PopoverContent>
      </Popover>
      {active.map((c) => (
        <span key={c.key} className="inline-flex h-7 items-center gap-1 rounded-md border bg-brand-subtle px-2 text-xs text-brand-ink">
          <span className="font-medium">{c.label}:</span> {c.values.map((v) => v.label).join(", ")}
          <button aria-label={`Clear ${c.label}`} className="rounded hover:bg-background/60" onClick={() => set({ [`f_${c.key}`]: null })}>
            <X className="size-3" />
          </button>
        </span>
      ))}
    </div>
  );
}

/** A select that sets one URL parameter (grouping, basis…). */
export function ParamSelect({ name, value, options, label: text }: { name: string; value: string; options: Array<{ value: string; label: string }>; label: string }) {
  const { set } = useUrl();
  return (
    <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
      {text}
      <select className={sel} value={value} onChange={(e) => set({ [name]: e.target.value }, ["page", "key", "drill"])}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function SearchBox({ placeholder }: { placeholder: string }) {
  const { sp, set } = useUrl();
  const [q, setQ] = useState(sp.get("q") ?? "");
  return (
    <form onSubmit={(e) => { e.preventDefault(); set({ q: q.trim() || null }); }} className="flex items-center gap-1.5">
      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} className="h-8 w-56" aria-label={placeholder} />
    </form>
  );
}

export function ExportButton({ href, label: text = "Export CSV" }: { href: string; label?: string }) {
  return (
    <Button variant="ghost" size="sm" asChild>
      <a href={href} download>
        <Download /> {text}
      </a>
    </Button>
  );
}

/** Switch between a chart and the table behind it. */
export function ChartOrTable({ chart, table, initial = "chart" }: { chart: React.ReactNode; table: React.ReactNode; initial?: "chart" | "table" }) {
  const [view, setView] = useState(initial);
  return (
    <div>
      <div role="radiogroup" aria-label="Display" className="mb-2 flex justify-end">
        <div className="flex rounded-md border p-0.5">
          {(["chart", "table"] as const).map((v) => (
            <button key={v} role="radio" aria-checked={view === v} onClick={() => setView(v)} className={cn("h-6 rounded px-2 text-[11.5px] font-medium capitalize", view === v ? "bg-accent text-foreground" : "text-muted-foreground")}>
              {v}
            </button>
          ))}
        </div>
      </div>
      {view === "chart" ? chart : table}
    </div>
  );
}
