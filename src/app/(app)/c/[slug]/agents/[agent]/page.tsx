import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getCompanyContext } from "@/lib/auth";
import { agentActions, agentCommissions, agentFindings, agents, investigations, people, recentActivity } from "@/lib/app/queries";
import { AGENTS } from "@/lib/agents/registry";
import { AGENT_KEYS, type AgentKey } from "@/lib/config/schema";
import { formatDateTime } from "@/lib/domain/format";
import { agentName } from "@/lib/format";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { AgentIcon, InvestigationStatus } from "@/components/agents/agent-ui";
import { EngineFindings, EventTimeline, gbpMicro, gbpPence, words } from "@/components/agents/engine-ui";
import { DecisionCard } from "@/components/agents/decision-card";
import { AgentToggle } from "@/components/agents/engine-controls";

export const metadata: Metadata = { title: "Agent" };

export default async function AgentPage({ params }: { params: Promise<{ slug: string; agent: string }> }) {
  const { slug, agent: raw } = await params;
  if (!(AGENT_KEYS as readonly string[]).includes(raw)) notFound();
  const key = raw as AgentKey;
  const ctx = await getCompanyContext(slug);
  const base = `/c/${slug}`;
  const [all, invs, fx, acts, comms, events, crew] = await Promise.all([
    agents(), investigations("all", key), agentFindings(key, 10), agentActions(key, 12), key === "principal" ? Promise.resolve([]) : agentCommissions(key, 12), recentActivity({ agent: key, limit: 25 }), people(),
  ]);
  const a = all.find((x) => x.key === key);
  if (!a) notFound();
  const def = AGENTS[key];
  const names = new Map(crew.map((p) => [p.id, p.name]));
  const active = invs.filter((i) => !["resolved", "dismissed"].includes(i.status));
  const closed = invs.filter((i) => ["resolved", "dismissed"].includes(i.status)).slice(0, 10);
  const canConfigure = ctx.viewer.permissions.has("configure_agents");
  const canApprove = ctx.viewer.permissions.has("approve_actions");
  const pct = Math.round((a.spend_today / 10_000 / Math.max(1, a.daily_budget_pence)) * 100);

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
        <AgentIcon agent={key} className="size-10" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-semibold tracking-tight">{a.name}</h2>
            {a.enabled ? <Badge variant="on">On</Badge> : <Badge variant="none">Off</Badge>}
            <Badge variant="outline">{a.kind}</Badge>
          </div>
          <p className="max-w-3xl text-[13px] text-muted-foreground">{a.remit || def.remit}</p>
        </div>
        {canConfigure && (
          <div className="flex items-center gap-3">
            <AgentToggle agentKey={key} enabled={a.enabled} />
            <Link href={`${base}/agents/settings#agent-${key}`} className="text-xs text-muted-foreground hover:text-foreground">
              Configure
            </Link>
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border lg:grid-cols-4" data-testid="agent-outcomes">
        <Kpi label={key === "principal" ? "Open investigations" : "Open cases"} value={a.open_cases} />
        <Kpi label="Findings recorded" value={a.findings} />
        <Kpi label="Spend today" value={`${gbpMicro(a.spend_today)} / ${gbpPence(a.daily_budget_pence)}`} tone={pct >= 100 ? "off" : pct >= 80 ? "risk" : undefined} />
        <Kpi label="Spend this month" value={gbpMicro(a.spend_month)} />
      </div>

      <div className="grid gap-5 [&>*]:min-w-0 xl:grid-cols-[1.3fr_1fr]">
        <div className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle>Investigations in progress</CardTitle>
              <span className="text-xs text-muted-foreground">{active.length}</span>
            </CardHeader>
            <div className="divide-y">
              {active.map((i) => (
                <Link key={i.id} href={`${base}/agents/investigations/${i.id}`} className="flex items-center gap-3 px-4 py-2.5 hover:bg-accent/40">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium">{i.title}</span>
                    <span className="block truncate text-xs text-muted-foreground">{i.summary ?? i.why ?? ""}</span>
                  </span>
                  <InvestigationStatus status={i.status} />
                </Link>
              ))}
              {!active.length && <p className="px-4 py-3 text-sm text-muted-foreground">{a.enabled ? "Nothing in progress." : "The agent is switched off."}</p>}
            </div>
          </Card>
          {comms.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Commissioned by the Principal</CardTitle>
              </CardHeader>
              <div className="divide-y">
                {comms.map((c) => (
                  <Link key={c.id} href={`${base}/agents/investigations/${c.investigation_id}`} className="block px-4 py-2.5 text-[13px] hover:bg-accent/40">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{c.question}</span>
                      <Badge variant="outline">round {c.round}</Badge>
                      <Badge variant={c.status === "done" ? "on" : c.status === "failed" ? "off" : "brand"}>{c.status}</Badge>
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {c.investigation}
                      {c.requested_by ? ` · requested by ${agentName(c.requested_by)} via the Principal` : ""}
                      {c.challenge ? ` · challenge: ${c.challenge}` : ""}
                    </span>
                  </Link>
                ))}
              </div>
            </Card>
          )}
          <Card>
            <CardHeader>
              <CardTitle>Latest findings</CardTitle>
            </CardHeader>
            <CardContent>
              <EngineFindings findings={fx.findings} evidence={fx.evidence} compact />
            </CardContent>
          </Card>
          {acts.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Actions it proposed or contributed to</CardTitle>
              </CardHeader>
              <div className="divide-y">
                {acts.map((x) => (
                  <DecisionCard key={x.id} a={x} base={base} viewerRole={ctx.viewer.roleKey} canApprove={canApprove} people={names} compact={x.status !== "awaiting_approval"} />
                ))}
              </div>
            </Card>
          )}
          <Card>
            <CardHeader>
              <CardTitle>Completed</CardTitle>
            </CardHeader>
            <div className="divide-y">
              {closed.map((i) => (
                <Link key={i.id} href={`${base}/agents/investigations/${i.id}`} className="flex items-center gap-3 px-4 py-2.5 hover:bg-accent/40">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium">{i.title}</span>
                    <span className="block truncate text-xs text-muted-foreground">{i.summary}</span>
                  </span>
                  <span className="text-xs text-muted-foreground">{formatDateTime(i.resolved_at)}</span>
                  <InvestigationStatus status={i.status} />
                </Link>
              ))}
              {!closed.length && <p className="px-4 py-3 text-sm text-muted-foreground">Nothing completed yet.</p>}
            </div>
          </Card>
        </div>
        <div className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle>Objectives</CardTitle>
              <span className="text-xs text-muted-foreground">set by management{a.updated_by_name ? ` · ${a.updated_by_name}` : ""}</span>
            </CardHeader>
            <CardContent>
              <ol className="list-decimal space-y-1 pl-4 text-[13px]">
                {a.objectives.map((o, i) => (
                  <li key={i}>{o}</li>
                ))}
              </ol>
              {!a.objectives.length && <p className="text-sm text-muted-foreground">No objectives set.</p>}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Scope</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-[13px]">
              <div>
                <p className="text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">Data domains</p>
                <div className="mt-1 flex flex-wrap gap-1">{a.data_domains.length ? a.data_domains.map((d) => <Badge key={d} variant="outline">{words(d)}</Badge>) : <span className="text-xs text-muted-foreground">All governed data (coordination)</span>}</div>
              </div>
              <div>
                <p className="text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">Tools it may use</p>
                <div className="mt-1 flex flex-wrap gap-1">{(a.tools.length ? a.tools : def.tools).map((t) => <code key={t} className="rounded bg-muted px-1.5 py-0.5 text-[11px]">{t}</code>)}</div>
              </div>
              <p className="text-xs text-muted-foreground">Step limit {a.max_steps} per investigation · model {a.model ?? "runtime default"}</p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Recent activity</CardTitle>
            </CardHeader>
            <EventTimeline events={events} base={base} linkInvestigation />
          </Card>
        </div>
      </div>
    </div>
  );
}

function Kpi({ label, value, tone }: { label: string; value: number | string; tone?: "risk" | "off" }) {
  return (
    <div className="bg-card px-4 py-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={tone === "off" ? "text-xl font-semibold tabular text-off-ink" : tone === "risk" ? "text-xl font-semibold tabular text-risk-ink" : "text-xl font-semibold tabular"}>{value}</p>
    </div>
  );
}
