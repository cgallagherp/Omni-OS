import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, FileText } from "lucide-react";
import { getCompanyContext } from "@/lib/auth";
import { loadPlaybook } from "@/lib/data/integration";
import { formatDate, formatDateTime } from "@/lib/domain/format";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Owner } from "@/components/os/avatar";
import { ApprovePlaybookButton } from "@/components/integration/controls";
import { BasisBadge, Citations, HumanOnlyBadge, PlaybookStatus } from "@/components/integration/ui";

export const metadata: Metadata = { title: "Integration playbook" };

export default async function PlaybookPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const ctx = await getCompanyContext(slug);
  const d = await loadPlaybook(ctx.supabase, id);
  if (!d) notFound();
  const { pb, parsed } = d;
  const base = `/c/${slug}/integrations`;
  const canApprove = ctx.viewer.permissions.has("approve_integration");
  const content = parsed.ok ? parsed.content : null;
  const byKey = new Map(content?.items.map((i) => [i.key, i]) ?? []);
  const count = (b: string) => content?.items.filter((i) => i.basis === b).length ?? 0;
  const citations = content?.items.reduce((n, i) => n + i.citations.length, 0) ?? 0;
  const [agent, reasoner] = pb.generated_by.split(":");

  return (
    <div className="space-y-4">
      <Link href={d.a ? `${base}/${d.a.id}?tab=playbooks` : `${base}/playbooks`} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-3.5" /> {d.a?.name ?? "Playbooks"}</Link>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <PlaybookStatus status={pb.status} />
            <Badge variant="outline">Version {pb.version}</Badge>
            <Badge variant="outline">{reasoner === "claude" ? "AI-drafted" : reasoner === "rules" ? "Rule-based draft (no AI provider)" : reasoner ?? "Drafted"} · {agent === "integration" ? "M&A Integration Agent" : agent}</Badge>
          </div>
          <h1 className="mt-1.5 text-xl font-semibold tracking-tight">Integration playbook — {d.a?.name ?? "acquisition"}</h1>
          {content && <p className="mt-1 max-w-3xl text-[13px] text-muted-foreground">{content.summary}</p>}
          {pb.status === "approved" && <p className="mt-1 text-[13px] text-on-ink">Approved by {d.approverName ?? "management"} on {formatDate(pb.approved_at)}. This version is the integration plan.</p>}
          {pb.status === "superseded" && <p className="mt-1 text-[13px] text-muted-foreground">Superseded by a later approved version.</p>}
        </div>
      </div>

      {!content && <Card className="border-off/50 p-4 text-[13px] text-off-ink">This draft&apos;s content did not pass validation and cannot be approved: {parsed.ok ? "" : parsed.error}</Card>}

      {content && (
        <>
          <Card className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]">
              <span><b className="tabular-nums">{content.workstreams.length}</b> workstreams</span>
              <span><b className="tabular-nums">{content.items.length}</b> items</span>
              <span className="flex items-center gap-1"><BasisBadge basis="stated" /> <span className="tabular-nums">{count("stated")}</span></span>
              <span className="flex items-center gap-1"><BasisBadge basis="inferred" /> <span className="tabular-nums">{count("inferred")}</span></span>
              <span className="flex items-center gap-1"><BasisBadge basis="recommendation" /> <span className="tabular-nums">{count("recommendation")}</span></span>
              <span className="text-muted-foreground"><span className="tabular-nums">{citations}</span> citations verified · <span className="tabular-nums">{content.items.filter((i) => i.human_only).length}</span> people-only</span>
            </div>
            {pb.status === "draft" && (canApprove
              ? <ApprovePlaybookButton companyId={ctx.company.companyId} playbookId={pb.id} version={pb.version} items={content.items.length} />
              : <span className="text-xs text-muted-foreground">Awaiting approval by the CEO or an administrator</span>)}
          </Card>

          <div className="grid gap-4 lg:grid-cols-[200px_1fr]">
            <nav className="hidden space-y-0.5 text-[13px] lg:block">
              <p className="mb-1 text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">Workstreams</p>
              {content.workstreams.map((w) => (
                <a key={w} href={`#ws-${encodeURIComponent(w)}`} className="flex items-center justify-between rounded-md px-2 py-1 text-muted-foreground hover:bg-accent hover:text-foreground">
                  {w}<span className="text-xs tabular-nums">{content.items.filter((i) => i.workstream === w).length}</span>
                </a>
              ))}
              {content.risks.length > 0 && <a href="#risks" className="block rounded-md px-2 py-1 text-muted-foreground hover:bg-accent hover:text-foreground">Risks</a>}
            </nav>
            <div className="min-w-0 space-y-4">
              {content.workstreams.map((w) => (
                <Card key={w} id={`ws-${encodeURIComponent(w)}`} className="scroll-mt-20 overflow-hidden">
                  <div className="border-b bg-muted/30 px-4 py-2.5"><h3 className="text-[14px] font-semibold">{w}</h3></div>
                  <ul className="divide-y">
                    {content.items.filter((i) => i.workstream === w).map((it) => (
                      <li key={it.key} className="grid gap-3 px-4 py-3 md:grid-cols-[1fr_minmax(0,340px)]">
                        <div className="min-w-0 text-[13px]">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <p className="font-medium">{it.title}</p>
                            <span className="flex flex-wrap gap-1">{it.human_only && <HumanOnlyBadge />}<BasisBadge basis={it.basis} /></span>
                          </div>
                          <dl className="mt-1.5 grid grid-cols-[110px_1fr] gap-x-2 gap-y-1 text-xs">
                            <dt className="text-muted-foreground">Due</dt><dd className="tabular-nums">{formatDate(it.due_date)}</dd>
                            <dt className="text-muted-foreground">Owner</dt><dd className="flex items-center gap-1.5"><Owner person={it.owner_id ? d.crew.get(it.owner_id) : undefined} /><span className="text-muted-foreground">{it.owner_role}</span></dd>
                            <dt className="text-muted-foreground">Completion criteria</dt><dd>{it.completion_criteria}</dd>
                            {it.depends_on.length > 0 && <><dt className="text-muted-foreground">Depends on</dt><dd>{it.depends_on.map((k) => byKey.get(k)?.title ?? k).join("; ")}</dd></>}
                          </dl>
                        </div>
                        <div className="min-w-0">
                          <p className="mb-1 text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">Why it is included</p>
                          <Citations citations={it.citations} cited={d.cited} slug={slug} />
                        </div>
                      </li>
                    ))}
                  </ul>
                </Card>
              ))}
              {content.risks.length > 0 && (
                <Card id="risks" className="scroll-mt-20 p-4">
                  <p className="mb-2 text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">Risks</p>
                  <ul className="space-y-2 text-[13px]">{content.risks.map((r, i) => <li key={i}><p>{r.risk}</p><Citations className="mt-1" citations={r.citations} cited={d.cited} slug={slug} /></li>)}</ul>
                </Card>
              )}
            </div>
          </div>
        </>
      )}

      <Card className="p-4">
        <p className="mb-2 text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">Version history</p>
        <ul className="divide-y text-[13px]">
          {d.versions.map((v) => (
            <li key={v.id} className="flex items-center justify-between gap-2 py-1.5">
              <Link href={`${base}/playbooks/${v.id}`} className={v.id === pb.id ? "font-semibold" : "hover:underline"}>Version {v.version}</Link>
              <span className="text-xs text-muted-foreground">{v.status}{v.approved_at ? ` · approved ${formatDate(v.approved_at)}` : ` · ${formatDateTime(v.created_at)}`}</span>
            </li>
          ))}
        </ul>
        {d.a && <Link href={`${base}/${d.a.id}?tab=documents`} className="mt-2 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><FileText className="size-3.5" /> Documents analysed</Link>}
      </Card>
    </div>
  );
}
