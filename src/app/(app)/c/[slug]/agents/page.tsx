import type { Metadata } from "next";
import Link from "next/link";
import { AlertTriangle, ArrowRight, CheckCircle2, ShieldCheck } from "lucide-react";
import { getCompanyContext } from "@/lib/auth";
import { agents, counts, investigations, pendingDecisions, people, recentActivity, runtimeHealth } from "@/lib/app/queries";
import { formatDateTime, relativeDays } from "@/lib/domain/format";
import type { AgentKey } from "@/lib/config/schema";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { AgentIcon } from "@/components/agents/agent-ui";
import { EventTimeline, gbpMicro, gbpPence } from "@/components/agents/engine-ui";
import { DecisionCard } from "@/components/agents/decision-card";
import { InvestigationTable } from "@/components/agents/investigation-table";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Agents" };

const SIGNIFICANT = ["triage", "finding", "challenge", "decision", "intervention", "approval", "effect", "outcome", "escalation", "lesson", "resolved", "reopen", "dismissed", "error", "budget"];

export default async function AgentsOverview({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await getCompanyContext(slug);
  const base = `/c/${slug}`;
  const [ag, c, rt, pend, invs, events, crew] = await Promise.all([agents(), counts(), runtimeHealth(), pendingDecisions(), investigations("open"), recentActivity({ limit: 80 }), people()]);
  const recent = events.filter((e) => SIGNIFICANT.includes(e.type)).slice(0, 14);
  const names = new Map(crew.map((p) => [p.id, p.name]));
  const canApprove = ctx.viewer.permissions.has("approve_actions");
  const healthy = rt?.beat_age_min !== null && rt?.beat_age_min !== undefined && rt.beat_age_min < 10;
  const dailyPct = rt ? Math.min(100, Math.round((rt.spend_today / 10_000 / Math.max(1, rt.daily_budget_pence)) * 100)) : 0;
  const monthPct = rt ? Math.min(100, Math.round((rt.spend_month / 10_000 / Math.max(1, rt.monthly_budget_pence)) * 100)) : 0;

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border lg:grid-cols-4">
        <Tile href={`${base}/agents/approvals`} label="Needs your decision" value={c?.decisions ?? 0} tone={c?.decisions ? "risk" : undefined} sub="specific actions awaiting approval" />
        <Tile href={`${base}/agents/investigations`} label="Open investigations" value={c?.open ?? 0} sub={`${c?.monitoring ?? 0} monitoring outcome · ${c?.escalated ?? 0} escalated`} />
        <Tile href={`${base}/agents/outcomes`} label="Resolved (30 days)" value={c?.resolved30 ?? 0} sub="outcomes verified from governed data" tone={c?.resolved30 ? "on" : undefined} />
        <Tile label="Errors or blocked" value={c?.failed ?? 0} tone={c?.failed ? "off" : undefined} sub={rt?.last_beat ? `worker seen ${relativeDays(rt.last_beat)}` : "no worker heartbeat yet"} />
      </div>

      <Card data-testid="runtime-health">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            Runtime health
            {rt?.paused ? <Badge variant="off">Paused</Badge> : healthy ? <Badge variant="on">Running</Badge> : <Badge variant="risk">No recent heartbeat</Badge>}
          </CardTitle>
          <span className="text-xs text-muted-foreground">
            Reasoner {rt?.reasoner}
            {rt?.reasoner !== "rules" ? ` (${rt?.default_model})` : ""} · monitoring every {rt?.monitor_interval_minutes} min
          </span>
        </CardHeader>
        <div className="grid grid-cols-2 gap-px bg-border md:grid-cols-5">
          <Health label="Worker heartbeat" value={rt?.last_beat ? formatDateTime(rt.last_beat) : "—"} sub={rt?.beat_age_min != null ? `${Math.max(0, Math.round(rt.beat_age_min))} min ago · ${rt.workers} worker${rt.workers === 1 ? "" : "s"} live` : "never"} tone={healthy ? undefined : "risk"} />
          <Health label="Queue" value={`${rt?.queued ?? 0} queued`} sub={`${rt?.running ?? 0} running · ${rt?.deferred ?? 0} deferred (budget)`} />
          <Health label="Failed runs" value={String(rt?.failed ?? 0)} sub={rt?.last_error ? rt.last_error.slice(0, 70) : "none"} tone={rt?.failed ? "off" : undefined} />
          <Health label="Spend today" value={`${gbpMicro(rt?.spend_today)} of ${gbpPence(rt?.daily_budget_pence)}`} sub={<Meter pct={dailyPct} />} tone={dailyPct >= 100 ? "off" : undefined} />
          <Health label="Spend this month" value={`${gbpMicro(rt?.spend_month)} of ${gbpPence(rt?.monthly_budget_pence)}`} sub={<Meter pct={monthPct} />} tone={monthPct >= 100 ? "off" : undefined} />
        </div>
        <p className="border-t px-4 py-2 text-[11px] text-muted-foreground">Last monitoring pass {rt?.last_monitor ? formatDateTime(rt.last_monitor) : "—"}. When a budget is spent, runs are deferred to the next day or month, not dropped.</p>
      </Card>

      <div className="grid gap-4 [&>*]:min-w-0 md:grid-cols-2 xl:grid-cols-3" data-testid="agent-cards">
        {ag.map((a) => {
          const pct = Math.min(100, Math.round((a.spend_today / 10_000 / Math.max(1, a.daily_budget_pence)) * 100));
          return (
            <Link key={a.key} href={`${base}/agents/${a.key}`} className="group">
              <Card className={cn("h-full p-4 transition-colors group-hover:border-brand-border", a.kind === "principal" && "md:col-span-2 xl:col-span-1")}>
                <div className="flex items-start gap-3">
                  <AgentIcon agent={a.key as AgentKey} />
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold">{a.name}</p>
                    <p className="text-xs text-muted-foreground">{a.kind === "principal" ? "Coordinates · commissions · decides" : `Specialist · ${a.data_domains.join(", ") || "no data domains"}`}</p>
                  </div>
                  {a.enabled ? <Badge variant="on">On</Badge> : <Badge variant="none">Off</Badge>}
                </div>
                <dl className="mt-3 grid grid-cols-3 gap-2 text-center">
                  <Stat label="Open cases" value={a.open_cases} />
                  <Stat label="Findings" value={a.findings} />
                  <Stat label="Spend today" value={gbpMicro(a.spend_today)} warn={pct >= 80} bad={pct >= 100} />
                </dl>
                <ul className="mt-3 space-y-1 border-t pt-2.5">
                  {a.objectives.slice(0, 2).map((o, i) => (
                    <li key={i} className="line-clamp-2 text-xs text-muted-foreground">
                      {o}
                    </li>
                  ))}
                  {!a.objectives.length && <li className="text-xs text-muted-foreground">No objectives set.</li>}
                </ul>
                <p className="mt-2 text-[11.5px] text-muted-foreground">
                  Budget {gbpPence(a.daily_budget_pence)}/day · {a.last_event ? `last active ${relativeDays(a.last_event)}` : "no activity yet"}
                </p>
              </Card>
            </Link>
          );
        })}
      </div>

      <div className="grid gap-5 [&>*]:min-w-0 xl:grid-cols-[1.25fr_1fr]">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-1.5">
              <ShieldCheck className="size-4 text-risk-ink" /> What requires your decision
            </CardTitle>
            <Link href={`${base}/agents/approvals`} className="text-xs text-muted-foreground hover:text-foreground">
              Approval queue <ArrowRight className="inline size-3" />
            </Link>
          </CardHeader>
          <div className="divide-y">
            {pend.slice(0, 3).map((a) => (
              <DecisionCard key={a.id} a={a} base={base} viewerRole={ctx.viewer.roleKey} canApprove={canApprove} people={names} />
            ))}
            {!pend.length && (
              <p className="flex items-center gap-2 px-4 py-4 text-sm text-muted-foreground">
                <CheckCircle2 className="size-4 text-on-ink" /> Nothing needs your decision.
              </p>
            )}
            {pend.length > 3 && <p className="px-4 py-2 text-xs text-muted-foreground">{pend.length - 3} more in the approval queue</p>}
          </div>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>What the agents found and did</CardTitle>
            <Link href={`${base}/agents/activity`} className="text-xs text-muted-foreground hover:text-foreground">
              All activity <ArrowRight className="inline size-3" />
            </Link>
          </CardHeader>
          <EventTimeline events={recent} base={base} linkInvestigation />
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Investigations in progress</CardTitle>
          <Link href={`${base}/agents/investigations`} className="text-xs text-muted-foreground hover:text-foreground">
            {invs.length} open · all investigations <ArrowRight className="inline size-3" />
          </Link>
        </CardHeader>
        <InvestigationTable rows={invs} base={base} />
      </Card>
      {(c?.failed ?? 0) > 0 && (
        <p className="flex items-center gap-1.5 text-xs text-off-ink">
          <AlertTriangle className="size-3.5" /> Some agent work stopped with an error or was blocked by authority — see the activity ledger and approvals for details.
        </p>
      )}
    </div>
  );
}

function Tile({ label, value, sub, tone, href }: { label: string; value: number; sub: string; tone?: "risk" | "on" | "off"; href?: string }) {
  const body = (
    <div className="h-full bg-card px-4 py-3 hover:bg-accent/30">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={cn("mt-0.5 text-2xl font-semibold tracking-tight tabular", tone === "risk" && "text-risk-ink", tone === "on" && "text-on-ink", tone === "off" && "text-off-ink")}>{value}</p>
      <p className="text-[11.5px] text-muted-foreground">{sub}</p>
    </div>
  );
  return href ? <Link href={href}>{body}</Link> : body;
}

function Health({ label, value, sub, tone }: { label: string; value: string; sub: React.ReactNode; tone?: "risk" | "off" }) {
  return (
    <div className="bg-card px-4 py-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={cn("text-[13px] font-semibold tabular", tone === "risk" && "text-risk-ink", tone === "off" && "text-off-ink")}>{value}</p>
      <div className="mt-0.5 truncate text-[11.5px] text-muted-foreground">{sub}</div>
    </div>
  );
}

function Meter({ pct }: { pct: number }) {
  return (
    <span className="mt-1 block h-1.5 overflow-hidden rounded-full bg-muted">
      <span className={cn("block h-full rounded-full", pct >= 100 ? "bg-off" : pct >= 80 ? "bg-risk" : "bg-brand")} style={{ width: `${pct}%` }} />
    </span>
  );
}

function Stat({ label, value, warn, bad }: { label: string; value: number | string; warn?: boolean; bad?: boolean }) {
  return (
    <div className="rounded-md bg-muted/50 py-1.5">
      <dd className={cn("text-base font-semibold tabular", warn && "text-risk-ink", bad && "text-off-ink")}>{value}</dd>
      <dt className="text-[10.5px] text-muted-foreground">{label}</dt>
    </div>
  );
}
