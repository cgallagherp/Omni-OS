// Presentational building blocks (server components).
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { tone, words } from "@/lib/format";
import { cn } from "@/lib/utils";

export function Status({ value, label }: { value: string | null | undefined; label?: string }) {
  return <Badge variant={tone(value)} className="capitalize whitespace-nowrap">{label ?? words(value ?? "unknown")}</Badge>;
}

export function PageHeader({ title, subtitle, children }: { title: string; subtitle?: string; children?: React.ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-3 border-b pb-4 mb-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {subtitle ? <p className="text-sm text-muted-foreground mt-1 max-w-3xl">{subtitle}</p> : null}
      </div>
      {children}
    </header>
  );
}

export function Section({ title, children, action, className }: { title: string; children: React.ReactNode; action?: React.ReactNode; className?: string }) {
  return (
    <section className={cn("mb-8", className)}>
      <div className="flex items-center justify-between mb-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Panel({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn("rounded-lg border bg-card", className)}>{children}</div>;
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className="text-sm text-muted-foreground px-4 py-6">{children}</p>;
}

export function Stat({ label, value, href, toneValue }: { label: string; value: React.ReactNode; href?: string; toneValue?: "off" | "risk" | "on" }) {
  const body = (
    <div className="rounded-lg border bg-card px-4 py-3 hover:bg-accent/40 transition-colors">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={cn("text-2xl font-semibold mt-1", toneValue === "off" && "text-off-ink", toneValue === "risk" && "text-risk-ink", toneValue === "on" && "text-on-ink")}>{value}</div>
    </div>
  );
  return href ? <Link href={href}>{body}</Link> : body;
}
