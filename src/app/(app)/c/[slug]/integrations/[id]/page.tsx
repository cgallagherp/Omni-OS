import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AlertTriangle, ArrowLeft, ArrowRight, Bot, CheckCircle2, FileText, GitBranch } from "lucide-react";
import { getCompanyContext } from "@/lib/auth";
import { ACQ_STATUS_LABEL, citationsOf, docKind, downstreamOf, loadAcquisition, objectivesOf, synergyStatus, playbookContent } from "@/lib/data/integration";
import { daysBetween } from "@/lib/domain/integration";
import { formatDate, formatDateTime } from "@/lib/domain/format";
import { cn } from "@/lib/utils";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Owner } from "@/components/os/avatar";
import { EmptyState } from "@/components/os/page";
import { ApprovePlaybookButton, ItemActions } from "@/components/integration/controls";
import { Citations, CompletionMeter, HealthBadge, HumanOnlyBadge, ItemStatusBadge, PlaybookStatus, SynergyBadge, SynergyBar, Synthetic, Tile, pence } from "@/components/integration/ui";

export const metadata: Metadata = { title: "Integration" };

const TABS = [
  ["overview", "Overview"], ["plan", "Plan"], ["critical", "Dependencies & critical path"], ["synergies", "Synergies"],
  ["agent", "Agent activity"], ["documents", "Documents"], ["playbooks", "Playbook drafts"],
] as const;
type Tab = (typeof TABS)[number][0];

const CASE_VARIANT: Record<string, "on" | "risk" | "off" | "done" | "outline" | "brand" | "none"> = {
  open: "outline", investigating: "brand", awaiting_approval: "risk", awaiting_response: "done", monitoring: "done", escalated: "off", resolved: "on", dismissed: "none", closed: "none", failed: "off",
};
const ACTION_VARIANT: Record<string, "on" | "risk" | "off" | "none" | "outline"> = { executed: "on", awaiting_approval: "risk", rejected: "off", failed: "off", stale: "none" };
const words = (s: string) => s.replace(/_/g, " ");

export default async function AcquisitionPage({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<{ tab?: string }> }) {
  const { slug, id } = await params;
  const sp = await searchParams;
  const ctx = await getCompanyContext(slug);
  const cid = ctx.company.companyId;
  const b = await loadAcquisition(ctx.supabase, id);
  if (!b) notFound();
  const { a, sum } = b;
  const tab: Tab = (TABS.find(([k]) => k === sp.tab)?.[0] ?? "plan") as Tab;
  const base = `/c/${slug}/integrations/${id}`;
  const canUpdate = ctx.viewer.permissions.has("update_tasks");
  const canApprove = ctx.viewer.permissions.has("approve_integration");
  const byKey = new Map(b.items.map((i) => [i.key, i]));
  const drafts = b.playbooks.filter((p) => p.status === "draft");
  const pendingActions = b.actions.filter((x) => x.status === "awaiting_approval");
  const person = (pid: string | null) => (pid ? b.crew.get(pid) : undefined);
  const objectives = objectivesOf(a.objectives);
  const synthetic = b.docs.some((d) => d.synthetic) || /SIMULATED/i.test(a.name);
  const critKeys = new Set(b.critical.map((i) => i.key));

  return (
    <div className="space-y-4">
      <Link href={`/c/${slug}/integrations`} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-3.5" /> Integrations</Link>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {a.status === "integrating" && b.items.length ? <HealthBadge health={sum.health} /> : null}
            <Badge variant="outline">{ACQ_STATUS_LABEL[a.status] ?? a.status}</Badge>
            {b.approved ? <Badge variant="outline">Plan v{b.approved.version} approved {formatDate(b.approved.approved_at)}</Badge> : <Badge variant="off">No approved plan</Badge>}
            {drafts.length > 0 && <Badge variant="risk">Draft awaiting approval</Badge>}
            {synthetic && <Synthetic />}
          </div>
          <h1 className="mt-1.5 text-xl font-semibold tracking-tight">{a.name}</h1>
          <p className="flex flex-wrap items-center gap-x-1.5 text-sm text-muted-foreground">
            Completion {formatDate(a.completion_date)}{a.completion_date && a.status === "integrating" && a.completion_date <= b.today ? ` · day ${daysBetween(a.completion_date, b.today)}` : ""}
            <span>· integration lead</span> <Owner person={person(a.integration_lead_id)} />
            <span>· deal lead</span> <Owner person={person(a.deal_lead_id)} />
          </p>
        </div>
      </div>

      {b.items.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div className="rounded-lg border bg-card p-3"><p className="text-xs text-muted-foreground">Progress (verified complete)</p><CompletionMeter className="mt-2" complete={sum.complete} unverified={sum.unverified.length} overdue={sum.overdue.length} total={sum.total} /></div>
          <Tile label="Overdue" value={sum.overdue.length} hint={sum.overdue.length ? `oldest ${Math.max(...sum.overdue.map((o) => o.daysLate))} days late` : "None"} tone={sum.overdue.length ? "off" : undefined} />
          <Tile label="Done, not verified" value={sum.unverified.length} hint="Done ≠ complete" tone={sum.unverified.length ? "risk" : undefined} />
          <Tile label="Synergies (verified)" value={<>{pence(b.totals.verified)} <span className="text-sm font-normal text-muted-foreground">of {pence(b.totals.target)}</span></>} />
          <Tile label="Next item due" value={<span className="block truncate text-[13px]">{sum.next?.title ?? "—"}</span>} hint={formatDate(sum.next?.due_date)} />
        </div>
      )}

      <nav className="flex gap-1 overflow-x-auto border-b" aria-label="Integration sections">
        {TABS.map(([k, l]) => (
          <Link key={k} href={`${base}?tab=${k}`} aria-current={tab === k ? "page" : undefined} className={cn("-mb-px shrink-0 border-b-2 px-3 py-2 text-[13px] font-medium", tab === k ? "border-brand text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
            {l}
            {k === "playbooks" && drafts.length > 0 && <span className="ml-1.5 rounded-full bg-risk px-1.5 text-[10.5px] font-semibold tabular-nums">{drafts.length}</span>}
            {k === "agent" && pendingActions.length > 0 && <span className="ml-1.5 rounded-full bg-risk px-1.5 text-[10.5px] font-semibold tabular-nums">{pendingActions.length}</span>}
          </Link>
        ))}
      </nav>

      {tab === "overview" && (
        <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
          <div className="space-y-4">
            <Card className="p-4">
              <p className="mb-1.5 text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">Integration objectives (management)</p>
              {objectives.length ? <ul className="list-disc space-y-0.5 pl-4 text-[13px]">{objectives.map((o) => <li key={o}>{o}</li>)}</ul> : <p className="text-[13px] text-muted-foreground">Not recorded.</p>}
            </Card>
            {b.approvedContent && (
              <Card className="p-4">
                <p className="mb-1.5 text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">Approved plan</p>
                <p className="text-[13px]">{b.approvedContent.summary}</p>
                <div className="mt-2 flex flex-wrap gap-1">{b.approvedContent.workstreams.map((w) => <Badge key={w} variant="outline">{w}</Badge>)}</div>
              </Card>
            )}
            <Card>
              <CardHeader><CardTitle>Workstreams</CardTitle></CardHeader>
              <table className="w-full text-[13px]">
                <thead className="border-b bg-muted/30 text-left text-xs text-muted-foreground"><tr>{["Workstream", "Status", "Verified complete", "Overdue", "Waiting on dependencies"].map((h) => <th key={h} className="px-4 py-2 font-medium">{h}</th>)}</tr></thead>
                <tbody className="divide-y">
                  {sum.workstreams.map((w) => {
                    const its = b.items.filter((i) => i.workstream === w);
                    return (
                      <tr key={w}>
                        <td className="px-4 py-2.5 font-medium"><Link className="hover:underline" href={`${base}?tab=plan#ws-${encodeURIComponent(w)}`}>{w}</Link></td>
                        <td className="px-4 py-2.5"><HealthBadge health={sum.workstreamHealth.get(w) ?? "not_started"} /></td>
                        <td className="px-4 py-2.5 tabular-nums">{its.filter((i) => i.status === "done" && i.criteria_verified).length}/{its.length}</td>
                        <td className="px-4 py-2.5 tabular-nums">{its.filter((i) => sum.assessments.get(i.id)!.overdueDays > 0).length || "—"}</td>
                        <td className="px-4 py-2.5 tabular-nums">{its.filter((i) => sum.assessments.get(i.id)!.waitingOn.length).length || "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {!b.items.length && <div className="p-4"><EmptyState title="No approved plan yet" description="Approve a playbook draft to materialise the plan." /></div>}
            </Card>
          </div>
          <div className="space-y-3">
            <Card className="p-4">
              <p className="mb-1.5 text-[13px] font-medium">Principal risks</p>
              {b.approvedContent?.risks.length ? (
                <ul className="space-y-2 text-[13px]">{b.approvedContent.risks.map((r, i) => <li key={i}><p>{r.risk}</p><Citations className="mt-1" citations={r.citations} cited={b.cited} slug={slug} /></li>)}</ul>
              ) : <p className="text-[13px] text-muted-foreground">None recorded.</p>}
            </Card>
            {(sum.overdue.length > 0 || sum.dependencyRisk.length > 0) && (
              <Card className="border-off/40 p-4">
                <p className="mb-1.5 flex items-center gap-1.5 text-[13px] font-medium"><AlertTriangle className="size-3.5 text-off-ink" /> Needs attention</p>
                <ul className="space-y-1 text-[13px]">
                  {sum.overdue.map((o) => <li key={o.id}><span className="text-off-ink tabular-nums">{o.daysLate}d late</span> · {o.title}</li>)}
                  {sum.dependencyRisk.map((o) => <li key={o.id}><span className="text-risk-ink">Dependency risk</span> · {o.title}</li>)}
                </ul>
              </Card>
            )}
          </div>
        </div>
      )}

      {tab === "plan" && (
        b.items.length ? (
          <div className="space-y-4">
            <p className="text-[13px] text-muted-foreground">
              {b.approved ? `Approved plan v${b.approved.version} (${formatDate(b.approved.approved_at)}). ` : ""}Done is not complete: an item counts only when its completion criteria are verified. Items marked “People only” involve contracts, people, pricing or consent — the agent never actions them.
            </p>
            {sum.workstreams.map((w) => (
              <Card key={w} id={`ws-${encodeURIComponent(w)}`} className="scroll-mt-24 overflow-hidden">
                <div className="flex items-center justify-between border-b bg-muted/30 px-4 py-2.5">
                  <h3 className="text-[14px] font-semibold">{w}</h3>
                  <HealthBadge health={sum.workstreamHealth.get(w) ?? "not_started"} />
                </div>
                <table className="w-full text-[13px]">
                  <tbody className="divide-y">
                    {b.items.filter((i) => i.workstream === w).map((x) => {
                      const as = sum.assessments.get(x.id)!;
                      const cites = citationsOf(x.citations);
                      return (
                        <tr key={x.id} id={`item-${x.key}`} className="scroll-mt-24 align-top" data-testid="plan-item">
                          <td className="w-24 px-4 py-2.5 text-xs text-muted-foreground tabular-nums">{formatDate(x.due_date)}{as.overdueDays > 0 && <span className="block text-off-ink">{as.overdueDays}d overdue</span>}</td>
                          <td className="px-2 py-2.5">
                            <span className={cn("font-medium", x.status === "done" && x.criteria_verified && "text-muted-foreground")}>{x.title}</span>
                            <span className="mt-1 flex flex-wrap gap-1">
                              {critKeys.has(x.key) && b.critical.length > 1 && <Badge variant="off">Critical path</Badge>}
                              {x.human_only && <HumanOnlyBadge />}
                              {as.waitingOn.length > 0 && <Badge variant="risk">Waiting on {as.waitingOn.map((k) => byKey.get(k)?.title ?? k).join(", ")}</Badge>}
                              {x.depends_on.length > 0 && !as.waitingOn.length && <Badge variant="outline"><GitBranch /> After {x.depends_on.map((k) => byKey.get(k)?.title ?? k).join(", ")}</Badge>}
                            </span>
                            {x.completion_criteria && <span className="mt-1 block text-xs text-muted-foreground">Criteria: {x.completion_criteria}</span>}
                            {cites.length > 0 ? (
                              <details className="mt-1 text-xs">
                                <summary className="cursor-pointer text-muted-foreground hover:text-foreground"><FileText className="mr-1 inline size-3" />{cites.length} citation{cites.length === 1 ? "" : "s"}</summary>
                                <Citations className="mt-1.5" citations={cites} cited={b.cited} slug={slug} />
                              </details>
                            ) : <span className="mt-1 block text-xs text-risk-ink">No citation — AI recommendation</span>}
                          </td>
                          <td className="w-44 px-2 py-2.5"><Owner person={person(x.owner_id)} />{x.owner_role && <span className="block truncate text-xs text-muted-foreground">{x.owner_role}</span>}</td>
                          <td className="w-48 px-2 py-2.5">
                            <span className="flex flex-wrap items-center gap-1"><ItemStatusBadge status={x.status} />{as.health !== "not_started" && x.status !== "done" && <HealthBadge health={as.health} />}</span>
                            {x.status === "done" && (x.criteria_verified ? <span className="mt-1 flex items-center gap-1 text-xs text-on-ink"><CheckCircle2 className="size-3" /> Criteria verified</span> : <span className="mt-1 block text-xs text-risk-ink">Not verified</span>)}
                          </td>
                          <td className="w-60 px-4 py-2.5 text-right">{canUpdate && <ItemActions companyId={cid} item={x} />}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </Card>
            ))}
          </div>
        ) : (
          <EmptyState title="No approved plan yet" description={drafts.length ? "A playbook draft is awaiting management approval." : "The M&A Integration Agent drafts a playbook from the acquisition documents."} />
        )
      )}

      {tab === "critical" && (
        <div className="grid gap-4 lg:grid-cols-[1fr_1fr]">
          <Card>
            <CardHeader><CardTitle>Critical path</CardTitle><span className="text-xs text-muted-foreground">Longest chain of dependent work</span></CardHeader>
            {b.critical.length > 1 ? (
              <ol className="divide-y text-[13px]">
                {b.critical.map((x, i) => {
                  const as = sum.assessments.get(x.id)!;
                  return (
                    <li key={x.id} className="grid grid-cols-[24px_1fr_auto] items-start gap-2 px-4 py-2.5">
                      <span className="text-xs text-muted-foreground tabular-nums">{i + 1}</span>
                      <span><span className="font-medium">{x.title}</span><span className="block text-xs text-muted-foreground">{x.workstream} · due {formatDate(x.due_date)}{as.overdueDays ? <span className="text-off-ink"> · {as.overdueDays}d overdue</span> : null}</span></span>
                      <HealthBadge health={as.health} />
                    </li>
                  );
                })}
              </ol>
            ) : <p className="px-4 py-3 text-[13px] text-muted-foreground">No dependent work in the plan, so there is no chain.</p>}
          </Card>
          <Card>
            <CardHeader><CardTitle>Dependencies</CardTitle></CardHeader>
            <ul className="divide-y text-[13px]">
              {b.items.filter((x) => x.depends_on.length).flatMap((x) => x.depends_on.map((k) => {
                const up = byKey.get(k);
                const late = up && up.status !== "done" && (up.due_date < b.today || up.due_date > x.due_date || up.status === "blocked");
                return (
                  <li key={`${k}-${x.key}`} className="px-4 py-2.5">
                    <p className="flex flex-wrap items-center gap-1.5"><span className="font-medium">{up?.title ?? k}</span><ArrowRight className="size-3.5 text-muted-foreground" /><span>{x.title}</span></p>
                    <p className={cn("text-xs", late ? "text-risk-ink" : "text-muted-foreground")}>
                      {up ? `Prerequisite due ${formatDate(up.due_date)} (${up.status.replace("_", " ")}${up.status === "done" ? (up.criteria_verified ? ", verified" : ", not verified") : ""}) · dependent due ${formatDate(x.due_date)}` : "Unknown prerequisite"}
                      {late ? " — at risk" : ""}
                    </p>
                  </li>
                );
              }))}
              {!b.items.some((x) => x.depends_on.length) && <li className="px-4 py-3 text-muted-foreground">No dependencies between items.</li>}
            </ul>
            {b.items.some((x) => downstreamOf(x.key, b.items).length) && (
              <div className="border-t px-4 py-3 text-[13px]">
                <p className="mb-1 text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">Holds up</p>
                <ul className="space-y-0.5">{b.items.map((x) => ({ x, d: downstreamOf(x.key, b.items) })).filter((r) => r.d.length).map((r) => <li key={r.x.id}><span className="font-medium">{r.x.title}</span> <span className="text-muted-foreground">→ {r.d.map((d) => d.title).join("; ")}</span></li>)}</ul>
              </div>
            )}
          </Card>
        </div>
      )}

      {tab === "synergies" && (
        <div className="space-y-3">
          <p className="text-[13px] text-muted-foreground">Realised benefit counts only verified actual results; forecasts are not counted. Total: {pence(b.totals.verified)} verified of {pence(b.totals.target)} targeted.</p>
          <Card>
            <table className="w-full text-[13px]">
              <thead className="border-b bg-muted/30 text-left text-xs text-muted-foreground"><tr>{["Synergy", "Kind", "Realise by", "Target", "Verified actual", "Progress", "Status"].map((h) => <th key={h} className="px-4 py-2 font-medium">{h}</th>)}</tr></thead>
              <tbody className="divide-y">
                {b.synergies.map((s) => (
                  <tr key={s.id}>
                    <td className="px-4 py-2.5 font-medium">{s.title}</td>
                    <td className="px-4 py-2.5 capitalize text-muted-foreground">{s.kind}</td>
                    <td className="px-4 py-2.5 tabular-nums">{formatDate(s.due_date)}</td>
                    <td className="px-4 py-2.5 tabular-nums">{pence(s.target_pence)}</td>
                    <td className="px-4 py-2.5 font-semibold tabular-nums">{pence(s.verified_actual_pence)}</td>
                    <td className="px-4 py-2.5"><SynergyBar target={s.target_pence} verified={s.verified_actual_pence} /></td>
                    <td className="px-4 py-2.5"><SynergyBadge status={synergyStatus(s, b.today)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!b.synergies.length && <div className="p-4"><EmptyState title="No synergies recorded" /></div>}
          </Card>
        </div>
      )}

      {tab === "agent" && (
        <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
          <Card>
            <CardHeader><CardTitle className="flex items-center gap-2"><Bot className="size-4" /> What the agents investigated, followed up, executed or escalated</CardTitle></CardHeader>
            <ol className="divide-y text-[13px]">
              {b.events.slice(0, 60).map((e) => (
                <li key={e.id} className="grid grid-cols-[110px_1fr] gap-3 px-4 py-2">
                  <span className="text-xs text-muted-foreground tabular-nums">{formatDateTime(e.at)}</span>
                  <span>
                    <span className="mr-1.5 inline-flex gap-1"><Badge variant="outline" className="capitalize">{e.agent ?? "management"}</Badge><Badge variant={e.type === "finding" ? "brand" : e.type === "resolved" ? "on" : e.type === "reopen" ? "off" : "none"} className="capitalize">{words(e.type)}</Badge></span>
                    {e.summary}
                  </span>
                </li>
              ))}
              {!b.events.length && <li className="px-4 py-3 text-muted-foreground">No agent activity on this acquisition yet.</li>}
            </ol>
            {b.events.length > 60 && <p className="border-t px-4 py-2 text-xs text-muted-foreground">Showing the latest 60 of {b.events.length} events — the full record is on each investigation.</p>}
          </Card>
          <div className="space-y-3">
            <Card>
              <CardHeader><CardTitle>Investigations</CardTitle></CardHeader>
              <ul className="divide-y text-[13px]">
                {b.cases.map((x) => (
                  <li key={x.id} className="px-4 py-2">
                    <div className="flex items-start justify-between gap-2"><Link href={`/c/${slug}/agents/investigations/${x.id}`} className="min-w-0 font-medium hover:underline">{x.title}</Link><Badge variant={CASE_VARIANT[x.status] ?? "outline"} className="capitalize">{words(x.status)}</Badge></div>
                    <p className="text-xs text-muted-foreground">{x.subject.startsWith("integration:plan") ? "Plan" : "Delivery"} · opened {formatDate(x.opened_at)}{x.next_review_at && !["resolved", "dismissed"].includes(x.status) ? ` · next review ${formatDate(x.next_review_at)}` : ""}{x.resolved_at ? ` · resolved ${formatDate(x.resolved_at)}` : ""}</p>
                    {x.summary && <p className="text-xs text-muted-foreground">{x.summary}</p>}
                  </li>
                ))}
                {!b.cases.length && <li className="px-4 py-3 text-muted-foreground">Nothing has needed the agents&apos; attention.</li>}
              </ul>
            </Card>
            <Card>
              <CardHeader><CardTitle>Agent actions</CardTitle>{pendingActions.length > 0 && <Link href={`/c/${slug}/agents/approvals`} className="text-xs text-muted-foreground hover:text-foreground">Approvals →</Link>}</CardHeader>
              <ul className="divide-y text-[13px]">
                {b.actions.slice(0, 15).map((x) => (
                  <li key={x.id} className="flex items-start justify-between gap-2 px-4 py-2">
                    <span className="min-w-0"><span className="block">{x.summary}</span><span className="text-xs text-muted-foreground">{words(x.category)} · {x.agent} · {formatDate(x.created_at)}</span></span>
                    <Badge variant={ACTION_VARIANT[x.status] ?? "outline"} className="capitalize">{words(x.status)}</Badge>
                  </li>
                ))}
                {!b.actions.length && <li className="px-4 py-3 text-muted-foreground">None.</li>}
              </ul>
            </Card>
          </div>
        </div>
      )}

      {tab === "documents" && (
        <div className="space-y-3">
          <p className="text-[13px] text-muted-foreground">The acquisition documents the M&A Integration Agent drafts from. Every stated or inferred plan item cites a passage below.</p>
          {b.docs.map((d) => {
            const ps = b.passages.filter((p) => p.document_id === d.id);
            return (
              <Card key={d.id}>
                <CardHeader>
                  <Link href={`/c/${slug}/integrations/documents/${d.id}`} className="inline-flex items-center gap-1.5 text-[13px] font-semibold hover:underline"><FileText className="size-3.5 text-muted-foreground" /> {d.title}</Link>
                  <span className="flex items-center gap-1.5"><Badge variant="outline">{docKind(d.kind)}</Badge>{d.synthetic && <Synthetic />}</span>
                </CardHeader>
                <details>
                  <summary className="cursor-pointer px-4 py-2 text-xs text-muted-foreground hover:text-foreground">{ps.length} passage{ps.length === 1 ? "" : "s"} · imported {formatDate(d.imported_at)}</summary>
                  <ul className="divide-y border-t">
                    {ps.map((p) => (
                      <li key={p.id} className="px-4 py-2.5">
                        {p.heading && <p className="mb-0.5 text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">{p.heading}</p>}
                        <p className="text-[13px] leading-relaxed">{p.text}</p>
                        {b.items.some((i) => citationsOf(i.citations).some((c) => c.passage_id === p.id)) && (
                          <p className="mt-1 text-xs text-muted-foreground">Cited by: {b.items.filter((i) => citationsOf(i.citations).some((c) => c.passage_id === p.id)).map((i) => <Link key={i.id} href={`${base}?tab=plan#item-${i.key}`} className="mr-2 hover:underline">{i.title}</Link>)}</p>
                        )}
                      </li>
                    ))}
                  </ul>
                </details>
              </Card>
            );
          })}
          {!b.docs.length && <EmptyState title="No acquisition documents" description="Documents arrive through the document connector and are split into passages the agent cites." />}
        </div>
      )}

      {tab === "playbooks" && (
        <div className="space-y-3">
          <p className="text-[13px] text-muted-foreground">Drafts are written by the M&A Integration Agent and validated (every stated or inferred item cites a passage whose text contains the quote; contracts, people, pricing and consent work is human-only). Only management approval turns a draft into the plan.</p>
          <Card>
            <ul className="divide-y text-[13px]">
              {b.playbooks.map((p) => {
                const c = playbookContent(p.content);
                return (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                    <span className="min-w-0">
                      <Link href={`/c/${slug}/integrations/playbooks/${p.id}`} className="font-medium hover:underline">Version {p.version}</Link>
                      <span className="block text-xs text-muted-foreground">Drafted by {p.generated_by.replace(":", " · ")} {formatDateTime(p.created_at)} · {c.ok ? `${c.content.items.length} items in ${c.content.workstreams.length} workstreams` : "content failed validation"}{p.approved_at ? ` · approved ${formatDate(p.approved_at)}` : ""}</span>
                    </span>
                    <span className="flex items-center gap-2">
                      <PlaybookStatus status={p.status} />
                      {p.status === "draft" && canApprove && c.ok && <ApprovePlaybookButton companyId={cid} playbookId={p.id} version={p.version} items={c.content.items.length} />}
                    </span>
                  </li>
                );
              })}
              {!b.playbooks.length && <li className="px-4 py-3 text-muted-foreground">No playbook drafted yet.</li>}
            </ul>
          </Card>
        </div>
      )}
    </div>
  );
}
