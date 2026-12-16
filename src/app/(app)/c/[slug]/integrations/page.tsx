import type { Metadata } from "next";
import Link from "next/link";
import { BookOpen, FileStack } from "lucide-react";
import { getCompanyContext } from "@/lib/auth";
import { ACQ_STATUS_LABEL, loadIntegrationHome, synergyStatus } from "@/lib/data/integration";
import { formatDate } from "@/lib/domain/format";
import { EmptyState, PageHeader } from "@/components/os/page";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Owner } from "@/components/os/avatar";
import { CompletionMeter, HealthBadge, PlaybookStatus, SynergyBadge, Tile, pence } from "@/components/integration/ui";

export const metadata: Metadata = { title: "Integrations" };

export default async function IntegrationsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await getCompanyContext(slug);
  const home = await loadIntegrationHome(ctx.supabase);
  const base = `/c/${slug}/integrations`;
  const live = home.rows.filter((r) => r.a.status !== "integrated");
  const done = home.rows.filter((r) => r.a.status === "integrated");
  const sum = (f: (r: (typeof live)[number]) => number) => live.reduce((n, r) => n + f(r), 0);
  const drafts = sum((r) => r.drafts.length);
  const target = sum((r) => r.totals.target);
  const verified = sum((r) => r.totals.verified);
  // The bolt-on pipeline (M&A agent and management): targets move to integration only once a deal completes.
  const { data: targets } = await ctx.supabase.from("ma_targets").select("id, name, sector, stage, owner_id, last_activity_at").order("last_activity_at", { ascending: false });
  const pipeline = (targets ?? []).filter((t) => t.stage !== "acquired" && t.stage !== "rejected");

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Integrations"
        title="M&A integration"
        description="Integration plans drafted from each acquisition's documents (by the M&A Integration Agent where it is enabled) and approved by management. Progress counts only items whose completion criteria are verified; synergies count verified actuals only."
        actions={<Button asChild variant="outline" size="sm"><Link href={`${base}/documents`}><FileStack /> Acquisition documents</Link></Button>}
      />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Tile label="Integrations under way" value={live.filter((r) => r.a.status === "integrating").length} hint={`${live.filter((r) => r.a.status === "pre_completion").length} pre-completion`} />
        <Tile label="Items verified complete" value={`${sum((r) => r.sum.complete)}/${sum((r) => r.sum.total)}`} hint={`${sum((r) => r.sum.overdue.length)} overdue · ${sum((r) => r.sum.unverified.length)} done, not verified`} tone={sum((r) => r.sum.overdue.length) ? "off" : undefined} />
        <Tile label="Synergies realised (verified)" value={target ? `${pence(verified)} of ${pence(target)}` : "—"} hint="Forecasts are not counted" />
        <Tile label="Needs a decision" value={drafts} hint={`${drafts} playbook draft${drafts === 1 ? "" : "s"} awaiting approval`} tone={drafts ? "risk" : undefined} />
      </div>

      <Card>
        <CardHeader><CardTitle>Acquisitions</CardTitle></CardHeader>
        {live.length ? (
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]" data-testid="integrations-table">
              <thead className="border-y bg-muted/30 text-left text-xs text-muted-foreground">
                <tr>{["Acquired company", "Completion", "Status", "Plan", "Progress", "Overdue", "Dependency risk", "Synergies", "Next item", "Integration lead"].map((h) => <th key={h} className="px-3 py-2 font-medium whitespace-nowrap">{h}</th>)}</tr>
              </thead>
              <tbody className="divide-y">
                {live.map((r) => {
                  const worst = r.synergies.map((s) => synergyStatus(s, home.today)).sort((x, y) => ["below_plan", "not_yet_due", "in_progress", "achieved"].indexOf(x) - ["below_plan", "not_yet_due", "in_progress", "achieved"].indexOf(y))[0];
                  return (
                    <tr key={r.a.id} className="hover:bg-muted/30">
                      <td className="px-3 py-2.5"><Link href={`${base}/${r.a.id}`} className="font-medium hover:underline">{r.a.name}</Link>{r.openCases > 0 && <Badge variant="brand" className="ml-2">Agent investigating</Badge>}</td>
                      <td className="px-3 py-2.5 whitespace-nowrap tabular-nums">{formatDate(r.a.completion_date)}</td>
                      <td className="px-3 py-2.5">{r.a.status === "integrating" && r.items.length ? <HealthBadge health={r.sum.health} /> : <Badge variant="outline">{ACQ_STATUS_LABEL[r.a.status] ?? r.a.status}</Badge>}</td>
                      <td className="px-3 py-2.5 whitespace-nowrap">{r.approved ? <span className="text-xs text-muted-foreground">v{r.approved.version} approved {formatDate(r.approved.approved_at, { year: false })}</span> : r.drafts.length ? <Badge variant="risk">Draft awaiting approval</Badge> : <span className="text-xs text-off-ink">No plan</span>}</td>
                      <td className="px-3 py-2.5">{r.items.length ? <CompletionMeter complete={r.sum.complete} unverified={r.sum.unverified.length} overdue={r.sum.overdue.length} total={r.sum.total} /> : <span className="text-muted-foreground">—</span>}</td>
                      <td className="px-3 py-2.5 tabular-nums">{r.sum.overdue.length ? <span className="text-off-ink">{r.sum.overdue.length}</span> : "—"}</td>
                      <td className="px-3 py-2.5 tabular-nums">{r.sum.dependencyRisk.length ? <span className="text-risk-ink">{r.sum.dependencyRisk.length}</span> : "—"}</td>
                      <td className="px-3 py-2.5">{worst ? <span className="flex items-center gap-1.5 whitespace-nowrap"><SynergyBadge status={worst} /><span className="text-xs text-muted-foreground tabular-nums">{pence(r.totals.verified)}/{pence(r.totals.target)}</span></span> : "—"}</td>
                      <td className="min-w-48 px-3 py-2.5 text-xs">{r.sum.next ? <><span>{r.sum.next.title}</span><span className="block text-muted-foreground tabular-nums">{formatDate(r.sum.next.due_date)}</span></> : "—"}</td>
                      <td className="px-3 py-2.5"><Owner person={r.a.integration_lead_id ? home.crew.get(r.a.integration_lead_id) : undefined} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="p-4"><EmptyState title="No acquisitions in integration" description="No bolt-on has completed yet. When a deal completes, the acquisition appears here with its integration plan, drafted from its documents and approved by management." /></div>
        )}
      </Card>

      <Card data-testid="ma-pipeline">
        <CardHeader className="flex-row items-center justify-between">
          <CardTitle>Bolt-on pipeline</CardTitle>
          <span className="text-xs text-muted-foreground">{pipeline.length} target{pipeline.length === 1 ? "" : "s"} before completion</span>
        </CardHeader>
        <ul className="divide-y border-t text-[13px]">
          {pipeline.map((t) => (
            <li key={t.id} className="flex flex-col gap-0.5 px-4 py-2.5 sm:flex-row sm:items-center sm:gap-3">
              <span className="flex-1 font-medium">{t.name}</span>
              <span className="text-xs text-muted-foreground sm:w-64">{t.sector ?? "—"}</span>
              <Badge variant="outline">{String(t.stage).replace(/_/g, " ")}</Badge>
              <span className="text-xs text-muted-foreground tabular-nums sm:w-36 sm:text-right">{t.last_activity_at ? `Last activity ${formatDate(t.last_activity_at, { year: false })}` : "No activity recorded"}</span>
              <Owner person={t.owner_id ? home.crew.get(t.owner_id) : undefined} />
            </li>
          ))}
          {!pipeline.length && <li className="px-4 py-3 text-muted-foreground">No targets in the pipeline.</li>}
        </ul>
      </Card>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle className="flex items-center gap-2"><BookOpen className="size-4" /> Playbooks</CardTitle>
            <Link href={`${base}/playbooks`} className="text-xs text-muted-foreground hover:text-foreground">All playbooks →</Link>
          </CardHeader>
          <ul className="divide-y border-t text-[13px]">
            {home.playbooks.slice(0, 8).map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-2 px-4 py-2.5">
                <Link href={`${base}/playbooks/${p.id}`} className="min-w-0 hover:underline">
                  <span className="font-medium">{home.rows.find((r) => r.a.id === p.acquisition_id)?.a.name ?? "Acquisition"} · v{p.version}</span>
                  <span className="block truncate text-xs text-muted-foreground">Drafted by {p.generated_by.replace(":", " · ")} {formatDate(p.created_at)}{p.approved_at ? ` · approved ${formatDate(p.approved_at)}` : ""}</span>
                </Link>
                <PlaybookStatus status={p.status} />
              </li>
            ))}
            {!home.playbooks.length && <li className="px-4 py-3 text-muted-foreground">No playbooks yet. A playbook is drafted when an acquisition has documents and no approved plan.</li>}
          </ul>
        </Card>
        <Card>
          <CardHeader><CardTitle>Completed integrations</CardTitle></CardHeader>
          <ul className="divide-y border-t text-[13px]">
            {done.map((r) => (
              <li key={r.a.id} className="flex items-center justify-between gap-2 px-4 py-2.5">
                <Link href={`${base}/${r.a.id}`} className="font-medium hover:underline">{r.a.name}</Link>
                <span className="text-xs text-muted-foreground tabular-nums">{r.sum.complete}/{r.sum.total} verified · {pence(r.totals.verified)} of {pence(r.totals.target)} realised</span>
              </li>
            ))}
            {!done.length && <li className="px-4 py-3 text-muted-foreground">None yet.</li>}
          </ul>
        </Card>
      </div>
    </div>
  );
}
