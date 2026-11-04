"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

export function Nav({ items }: { items: { href: string; label: string; badge?: number; urgent?: boolean }[] }) {
  const path = usePathname();
  return (
    <nav className="flex md:flex-col gap-0.5 overflow-x-auto">
      {items.map((i) => {
        const active = i.href === "/" ? path === "/" : path.startsWith(i.href);
        return (
          <Link key={i.href} href={i.href} aria-current={active ? "page" : undefined}
            className={cn("flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-sm whitespace-nowrap", active ? "bg-brand-subtle text-brand-ink font-medium" : "hover:bg-accent")}>
            {i.label}
            {i.badge ? <span className={cn("text-[11px] rounded-full px-1.5 min-w-5 text-center", i.urgent ? "bg-brand text-brand-foreground" : "bg-muted text-muted-foreground")}>{i.badge}</span> : null}
          </Link>
        );
      })}
    </nav>
  );
}
