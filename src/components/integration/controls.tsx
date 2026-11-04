"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { CheckCircle2, Loader2, RotateCcw, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useQuickAction } from "@/components/os/forms";
import { approvePlaybook, updateIntegrationItem } from "@/lib/actions/integration";
import { cn } from "@/lib/utils";

export function IntegrationTabs({ base }: { base: string }) {
  const pathname = usePathname();
  const tabs = [
    { href: base, label: "Integrations", active: pathname === base || new RegExp(`^${base}/(?!playbooks|documents)[^/]+`).test(pathname) },
    { href: `${base}/playbooks`, label: "Playbooks", active: pathname.startsWith(`${base}/playbooks`) },
    { href: `${base}/documents`, label: "Documents", active: pathname.startsWith(`${base}/documents`) },
  ];
  return (
    <nav className="mb-5 flex gap-1 overflow-x-auto border-b" aria-label="Integrations">
      {tabs.map((t) => (
        <Link key={t.href} href={t.href} aria-current={t.active ? "page" : undefined} className={cn("-mb-px shrink-0 border-b-2 px-3 py-2 text-[13px] font-medium", t.active ? "border-brand text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
          {t.label}
        </Link>
      ))}
    </nav>
  );
}

/** Progress an item and verify its completion criteria. Done is not complete until verified. */
export function ItemActions({ companyId, item }: { companyId: string; item: { id: string; status: string; criteria_verified: boolean; completion_criteria: string | null; title: string } }) {
  const q = useQuickAction();
  const go = (change: "start" | "done" | "verify" | "reopen") => q.run(() => updateIntegrationItem(companyId, { itemId: item.id, change }));
  if (item.status === "cancelled") return null;
  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-1" data-testid={`item-actions-${item.id}`}>
      {q.pending && <Loader2 className="size-3.5 animate-spin text-muted-foreground" />}
      {item.status === "not_started" && <Button size="xs" variant="ghost" disabled={q.pending} onClick={() => go("start")}>Start</Button>}
      {item.status !== "done" && <Button size="xs" variant="outline" disabled={q.pending} onClick={() => go("done")} aria-label={`Mark "${item.title}" done`}><CheckCircle2 /> Mark done</Button>}
      {item.status === "done" && !item.criteria_verified && item.completion_criteria && (
        <Button size="xs" variant="brand" disabled={q.pending} aria-label={`Verify criteria for "${item.title}"`}
          onClick={() => { if (confirm(`Confirm the completion criteria are met?\n\n${item.completion_criteria}`)) go("verify"); }}>
          <ShieldCheck /> Verify criteria
        </Button>
      )}
      {item.status === "done" && <Button size="xs" variant="ghost" disabled={q.pending} onClick={() => go("reopen")} title="Reopen (clears verification)"><RotateCcw /> Reopen</Button>}
    </span>
  );
}

export function ApprovePlaybookButton({ companyId, playbookId, version, items }: { companyId: string; playbookId: string; version: number; items: number }) {
  const q = useQuickAction();
  return (
    <Button variant="brand" size="sm" disabled={q.pending}
      onClick={() => { if (confirm(`Approve playbook v${version}? Its ${items} items become the integration plan and any previously approved version is superseded.`)) q.run(() => approvePlaybook(companyId, playbookId)); }}>
      {q.pending ? <Loader2 className="animate-spin" /> : <ShieldCheck />} Approve playbook
    </Button>
  );
}
