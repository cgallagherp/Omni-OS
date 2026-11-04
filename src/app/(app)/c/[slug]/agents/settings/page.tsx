import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCompanyContext } from "@/lib/auth";
import { agents, authorityMatrix, configHistory, dataSources, runtimeHealth } from "@/lib/app/queries";
import type { AgentKey } from "@/lib/config/schema";
import { formatDateTime } from "@/lib/domain/format";
import { agentName } from "@/lib/format";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { AgentIcon } from "@/components/agents/agent-ui";
import { ModeLabel, gbpMicro, gbpPence, words } from "@/components/agents/engine-ui";
import { AgentConfigForm, AuthoritySelect, RuntimeForm, RuntimePauseButton, SourceModeSelect } from "@/components/agents/engine-controls";
import { approverText } from "@/components/agents/decision-card";

export const metadata: Metadata = { title: "Agent configuration" };

const LEVELS: Record<number, string> = { 1: "Observe", 2: "Investigate", 3: "Recommend", 4: "Act internally", 5: "Management approval" };

export default async function AgentSettingsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await getCompanyContext(slug);
  const p = ctx.viewer.permissions;
  if (!p.has("configure_agents") && !p.has("configure_authority") && !p.has("manage_integrations")) redirect(`/c/${slug}/agents`);
  const [ag, matrix, rt, sources, history] = await Promise.all([agents(), authorityMatrix(), runtimeHealth(), dataSources(), configHistory(25)]);
  const canAgents = p.has("configure_agents");
  const canAuthority = p.has("configure_authority");
  const canSources = p.has("manage_integrations");
  const canLiveWrite = ["ceo", "owner_admin"].includes(ctx.viewer.roleKey);
  const pol = new Map(matrix.pols.map((x) => [`${x.agent_key}|${x.category}`, x]));
  const levels = [...new Set(matrix.cats.map((c) => c.level))];

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            Runtime {rt?.paused ? <Badge variant="off">Paused</Badge> : <Badge variant="on">Running</Badge>}
          </CardTitle>
          <RuntimePauseButton paused={!!rt?.paused} disabled={!canAgents} />
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-xs text-muted-foreground">
            Spend today {gbpMicro(rt?.spend_today)} of {gbpPence(rt?.daily_budget_pence)} · this month {gbpMicro(rt?.spend_month)} of {gbpPence(rt?.monthly_budget_pence)}. When a budget is spent, runs are deferred to the next day or month (not dropped) and a budget event is recorded.
          </p>
          {canAgents ? <RuntimeForm daily={rt?.daily_budget_pence ?? 0} monthly={rt?.monthly_budget_pence ?? 0} reasoner={rt?.reasoner ?? "rules"} /> : <p className="text-sm text-muted-foreground">You can view but not change runtime settings.</p>}
        </CardContent>
      </Card>

      <Card data-testid="authority-matrix">
        <CardHeader>
          <CardTitle>Authority matrix</CardTitle>
          <span className="text-xs text-muted-foreground">Default for every agent, with per-agent overrides. Effective authority is the most restrictive agent in the delegation chain.</span>
        </CardHeader>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1320px] text-[12.5px]">
            <thead className="bg-muted/40 text-left text-[11px] text-muted-foreground">
              <tr>
                <th className="sticky left-0 z-10 bg-muted px-3 py-2 font-medium">Activity</th>
                <th className="px-2 py-2 font-medium">Ceiling</th>
                <th className="px-2 py-2 font-medium">Default (all agents)</th>
                {ag.map((a) => (
                  <th key={a.key} className="px-1.5 py-2 font-medium whitespace-nowrap">
                    {agentName(a.key)}
                  </th>
                ))}
              </tr>
            </thead>
            {levels.map((lv) => (
              <tbody key={lv} className="divide-y border-t">
                <tr>
                  <td colSpan={3 + ag.length} className="bg-muted/20 px-3 py-1 text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">
                    Level {lv} · {LEVELS[lv] ?? ""}
                  </td>
                </tr>
                {matrix.cats.filter((c) => c.level === lv).map((c) => {
                  const def = pol.get(`*|${c.key}`)?.mode ?? null;
                  return (
                    <tr key={c.key} className="align-top">
                      <td className="sticky left-0 z-10 max-w-[260px] bg-card px-3 py-2">
                        <span className="font-medium">{c.name}</span>
                        <span className="block text-[11px] text-muted-foreground">{c.description}</span>
                        <span className="block text-[11px] text-muted-foreground">Decided by {approverText(c.approver_roles)}</span>
                      </td>
                      <td className="px-2 py-2">
                        <ModeLabel mode={c.max_mode} />
                      </td>
                      <td className="px-2 py-2">
                        <AuthoritySelect agent="*" category={c.key} mode={def} maxMode={c.max_mode} label={`${c.name} default`} disabled={!canAuthority} />
                      </td>
                      {ag.map((a) => (
                        <td key={a.key} className="px-1.5 py-2">
                          <AuthoritySelect agent={a.key} category={c.key} mode={pol.get(`${a.key}|${c.key}`)?.mode ?? null} inherited={def ?? undefined} maxMode={c.max_mode} label={`${c.name} for ${a.name}`} disabled={!canAuthority} />
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            ))}
          </table>
        </div>
        <p className="border-t px-4 py-2 text-[11px] text-muted-foreground">Ceilings are set by the framework and enforced by a database trigger: Level 5 can never be automatic. Authority is re-checked when an action executes, so tightening it here takes effect immediately.</p>
      </Card>

      <div className="space-y-3">
        <h3 className="text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">Agents</h3>
        <div className="grid gap-4 [&>*]:min-w-0 lg:grid-cols-2 2xl:grid-cols-3">
          {ag.map((a) => (
            <Card key={a.key} id={`agent-${a.key}`}>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <AgentIcon agent={a.key as AgentKey} className="size-6" /> {a.name}
                </CardTitle>
                <span className="text-xs text-muted-foreground">{formatDateTime(a.updated_at)}</span>
              </CardHeader>
              <CardContent>
                {canAgents ? (
                  <AgentConfigForm agentKey={a.key} objectives={a.objectives} budgetPence={a.daily_budget_pence} enabled={a.enabled} />
                ) : (
                  <ul className="list-disc space-y-1 pl-4 text-[13px]">
                    {a.objectives.map((o, i) => (
                      <li key={i}>{o}</li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      </div>

      <div className="grid gap-5 [&>*]:min-w-0 xl:grid-cols-[1.3fr_1fr]">
        <Card>
          <CardHeader>
            <CardTitle>Data sources</CardTitle>
            <span className="text-xs text-muted-foreground">{canSources ? "" : "changed by administrators"}</span>
          </CardHeader>
          <div className="divide-y">
            {sources.map((s) => (
              <div key={s.key} className="flex flex-col gap-2 px-4 py-2.5 text-[13px] sm:flex-row sm:items-center">
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{s.name}</span>
                  <span className="block text-xs text-muted-foreground">
                    {s.provider} · {s.domains.map(words).join(", ") || "—"} · {words(s.status)}
                    {s.last_sync_at ? ` · synced ${formatDateTime(s.last_sync_at)}` : ""}
                    {s.write_approved_by ? ` · live write approved by ${s.write_approved_by} ${formatDateTime(s.write_approved_at)}` : ""}
                  </span>
                  {s.last_error && <span className="block text-xs text-off-ink">{s.last_error}</span>}
                </span>
                {s.mode === "simulated" && <Badge variant="risk">simulated data</Badge>}
                <SourceModeSelect sourceKey={s.key} mode={s.mode} canLiveWrite={canLiveWrite} disabled={!canSources} label={`${s.name} mode`} />
              </div>
            ))}
          </div>
          <p className="border-t px-4 py-2 text-[11px] text-muted-foreground">Access to a system&apos;s data never implies authority to change it. Live write can be granted only by the CEO or an administrator and is recorded with who approved it and when; configuration files cannot grant it.</p>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Configuration changes</CardTitle>
          </CardHeader>
          <div className="divide-y">
            {history.map((h) => (
              <div key={h.id} className="px-4 py-2 text-[12.5px]">
                <p>
                  <span className="font-medium">{h.actor_name ?? h.actor}</span> {h.action === "update" ? "changed" : h.action === "insert" ? "added" : "removed"} {words(h.entity_type)}
                  {h.action === "update" && <span className="text-muted-foreground"> — {Object.keys(h.changes ?? {}).filter((k) => k !== "updated_at" && k !== "updated_by").map(words).join(", ")}</span>}
                </p>
                <p className="text-[11px] text-muted-foreground">{formatDateTime(h.created_at)}</p>
              </div>
            ))}
            {!history.length && <p className="px-4 py-3 text-sm text-muted-foreground">No changes recorded.</p>}
          </div>
        </Card>
      </div>
    </div>
  );
}
