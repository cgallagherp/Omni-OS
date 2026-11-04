import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Eye, GitBranch, MessageSquareReply, Swords } from "lucide-react";
import { getCompanyContext } from "@/lib/auth";
import { investigation, people } from "@/lib/app/queries";
import { formatDate, formatDateTime } from "@/lib/domain/format";
import { agentName, measureValue } from "@/lib/format";
import type { AgentKey } from "@/lib/config/schema";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { AgentIcon, InvestigationStatus } from "@/components/agents/agent-ui";
import { ActionStatus, Chain, EngineFindings, EventTimeline, InterventionStatus, ModeLabel, Verdict, words } from "@/components/agents/engine-ui";
import { DecisionCard } from "@/components/agents/decision-card";
import { DismissForm } from "@/components/agents/engine-controls";

export const metadata: Metadata = { title: "Investigation" };

const SEVERITY = ["", "Low", "Moderate", "Material", "High", "Critical"];

export default async function InvestigationPage({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<{ tools?: string }> }) {
  const { slug, id } = await params;
  const { tools } = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const ctx = await getCompanyContext(slug);
  const base = `/c/${slug}`;
  const [d, crew] = await Promise.all([investigation(id), people()]);
  if (!d) notFound();
  const { inv } = d;
  const names = new Map(crew.map((p) => [p.id, p.name]));
  const open = !["resolved", "dismissed"].includes(inv.status);
  const canApprove = ctx.viewer.permissions.has("approve_actions");
  const pending = d.actions.filter((a) => a.status === "awaiting_approval");
  const events = tools ? d.events : d.events.filter((e) => e.type !== "tool");
  const evNo = new Map(d.evidence.map((e, i) => [e.id, i + 1]));
  const baseline = Object.entries(inv.baseline ?? {}).filter(([, v]) => v !== null && typeof v !== "object");
  const findingsByCommission = (cid: string) => d.findings.filter((f) => f.commission_id === cid).length;

  return (
    <div className="space-y-5">
      <Link href={`${base}/agents/investigations`} className="inline-flex items-center gap-1 text-[13px] text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-3.5" /> Investigations
      </Link>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
        <AgentIcon agent="principal" className="size-10" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold tracking-tight">{inv.title}</h2>
            <InvestigationStatus status={inv.status} />
            <Badge variant={inv.severity >= 4 ? "off" : inv.severity >= 3 ? "risk" : "outline"}>{SEVERITY[inv.severity] ?? inv.severity}</Badge>
          </div>
          <p className="text-[13px] text-muted-foreground">
            {words(inv.domain)} · {words(inv.kind)} · opened by the Principal {formatDateTime(inv.opened_at)}
            {inv.reopen_count ? ` · reopened ${inv.reopen_count}×` : ""} · reasoner {inv.reasoner ?? "—"}
          </p>
          {inv.summary && <p className="mt-1 text-sm">{inv.summary}</p>}
          {inv.resolution && <p className="mt-1 text-sm text-on-ink">{inv.resolution}</p>}
        </div>
      </div>

      <div className="grid gap-5 [&>*]:min-w-0 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Why the Principal opened it</CardTitle>
            <span className="text-xs text-muted-foreground">{d.observations.length} observation{d.observations.length === 1 ? "" : "s"}</span>
          </CardHeader>
          <CardContent className="space-y-3 text-[13px]">
            <Row label="Triage decision">{inv.why ?? "—"}</Row>
            <ul className="space-y-2">
              {d.observations.map((o) => (
                <li key={o.id} className="rounded-md border bg-muted/30 px-3 py-2">
                  <p className="font-medium">{o.title}</p>
                  <p className="text-xs text-muted-foreground">
                    {formatDateTime(o.observed_at)} · detector {words(o.detector)} · {words(o.kind)} · severity {o.severity}
                    {o.disposition ? ` · ${words(o.disposition)}` : ""}
                    {o.disposition_reason ? `: ${o.disposition_reason}` : ""}
                  </p>
                  {Object.keys(o.materiality ?? {}).length > 0 && (
                    <p className="mt-1 flex flex-wrap gap-1.5 text-[11px]">
                      {Object.entries(o.materiality).filter(([, v]) => typeof v !== "object").slice(0, 6).map(([k, v]) => (
                        <span key={k} className="rounded bg-muted px-1.5 py-0.5 tabular">
                          <span className="text-muted-foreground">{words(k)}:</span> {String(v)}
                        </span>
                      ))}
                    </p>
                  )}
                </li>
              ))}
              {!d.observations.length && <li className="text-xs text-muted-foreground">Opened on request (no detector observation).</li>}
            </ul>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Work commissioned</CardTitle>
            <span className="text-xs text-muted-foreground">specialists work only through the Principal</span>
          </CardHeader>
          <div className="divide-y" data-testid="commissions">
            {d.commissions.map((c) => (
              <div key={c.id} className="flex gap-3 px-4 py-3 text-[13px]">
                <AgentIcon agent={c.to_agent as AgentKey} className="size-7" />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{agentName(c.to_agent)}</span>
                    <Badge variant="outline">round {c.round}</Badge>
                    <Badge variant={c.status === "done" ? "on" : c.status === "failed" ? "off" : c.status === "cancelled" ? "none" : "brand"}>{c.status}</Badge>
                    <span className="text-xs text-muted-foreground">{findingsByCommission(c.id)} findings</span>
                  </div>
                  {c.requested_by && (
                    <p className="flex items-center gap-1 text-xs text-muted-foreground">
                      <GitBranch className="size-3" /> Requested by {agentName(c.requested_by)} via the Principal
                    </p>
                  )}
                  <p className="mt-0.5 text-muted-foreground">{c.question}</p>
                  {c.challenge && (
                    <p className="mt-1 flex items-start gap-1 rounded bg-risk-bg px-2 py-1 text-xs text-risk-ink">
                      <Swords className="mt-px size-3 shrink-0" /> Challenge: {c.challenge}
                    </p>
                  )}
                  {c.result_summary && <p className="mt-1 text-xs">→ {c.result_summary}</p>}
                  {(c.requests ?? []).map((r, i) => (
                    <p key={i} className="mt-1 text-xs text-muted-foreground">
                      Asked the Principal to commission {agentName(r.agent)}: “{r.question}” — {r.reason}
                    </p>
                  ))}
                </div>
              </div>
            ))}
            {!d.commissions.length && <p className="px-4 py-3 text-sm text-muted-foreground">No specialist was needed.</p>}
          </div>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>What was found</CardTitle>
          <span className="text-xs text-muted-foreground">{d.findings.length} findings · figures rendered from evidence · reviewed by the Principal</span>
        </CardHeader>
        <CardContent>
          <EngineFindings findings={d.findings} evidence={d.evidence} />
        </CardContent>
      </Card>

      {pending.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>What requires your decision</CardTitle>
            <span className="text-xs text-muted-foreground">{pending.length} awaiting</span>
          </CardHeader>
          <div className="divide-y">
            {pending.map((a) => (
              <DecisionCard key={a.id} a={{ ...a, investigation: inv.title, intervention: d.interventions.find((v) => v.id === a.intervention_id)?.title ?? null }} base={base} viewerRole={ctx.viewer.roleKey} canApprove={canApprove} people={names} showInvestigation={false} />
            ))}
          </div>
        </Card>
      )}

      <div className="space-y-3" data-testid="intervention-record">
        <h3 className="text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">Interventions, actions and measured outcomes</h3>
        {d.interventions.map((iv) => {
          const eo = iv.expected_outcome;
          const m = eo?.spec?.measure;
          const acts = d.actions.filter((a) => a.intervention_id === iv.id);
          const tasks = d.tasks.filter((t) => t.intervention_id === iv.id);
          const outs = d.outcomes.filter((o) => o.intervention_id === iv.id);
          return (
            <Card key={iv.id}>
              <CardHeader className="items-start">
                <div className="min-w-0">
                  <CardTitle className="flex flex-wrap items-center gap-2">
                    {iv.title} <InterventionStatus status={iv.status} />
                  </CardTitle>
                  <p className="mt-0.5 text-xs text-muted-foreground">Owner {iv.owner ?? "—"} · priority {iv.priority} · review {iv.review_at ? formatDate(iv.review_at) : "—"}</p>
                </div>
              </CardHeader>
              <CardContent className="grid gap-4 text-[13px] lg:grid-cols-2">
                <Row label="Why">{iv.rationale}</Row>
                <Row label="Expected outcome">
                  {eo?.description}
                  <span className="block text-xs text-muted-foreground">
                    Measure {words(m)} · baseline {measureValue(m, eo?.baseline)} → target {measureValue(m, eo?.target)}
                    {eo?.byDays ? ` within ${eo.byDays} days` : ""}
                  </span>
                </Row>
              </CardContent>
              {acts.length > 0 && (
                <div className="divide-y border-t">
                  {acts.map((a) => (
                    <div key={a.id} className="flex flex-wrap items-start gap-2 px-4 py-2.5 text-[13px]">
                      <span className="min-w-56 flex-1">
                        {a.summary}
                        <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                          {a.category_name} (L{a.level}) · authority <ModeLabel mode={a.mode_applied} /> · chain <Chain chain={a.chain} />
                          {a.decided_at ? ` · ${a.status === "rejected" ? "rejected" : "approved"} by ${a.decided_by_name ?? words(a.decided_role)} ${formatDateTime(a.decided_at)}` : ""}
                          {a.decision_note ? ` — “${a.decision_note}”` : ""}
                        </span>
                      </span>
                      <ActionStatus status={a.status} />
                    </div>
                  ))}
                </div>
              )}
              {tasks.length > 0 && (
                <div className="border-t px-4 py-2.5 text-[13px]">
                  <p className="mb-1 text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">Management actions created</p>
                  <ul className="space-y-0.5">
                    {tasks.map((t) => (
                      <li key={t.id} className="flex flex-wrap justify-between gap-2">
                        <span>{t.title} <span className="text-xs text-muted-foreground">— {t.owner}, due {formatDate(t.due_date)}</span></span>
                        <Badge variant={t.status === "done" ? "on" : t.status === "cancelled" ? "none" : "outline"}>{t.status}</Badge>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="border-t bg-muted/30 px-4 py-2.5 text-[13px]">
                {outs.length ? (
                  outs.map((o, i) => (
                    <p key={i} className="flex flex-wrap items-center gap-2">
                      <span className="text-xs text-muted-foreground">Measured {formatDateTime(o.measured_at)}</span>
                      <Verdict verdict={o.verdict} />
                      <span className="tabular">
                        result: {measureValue(m, o.baseline)} → <span className="font-semibold">{measureValue(m, o.actual)}</span> (target {measureValue(m, o.target)})
                      </span>
                      <span className="text-xs text-muted-foreground">
                        · activity {o.activity?.done ?? 0}/{o.activity?.total ?? 0} tasks done — activity is not a result{o.note ? ` · ${o.note}` : ""}
                      </span>
                    </p>
                  ))
                ) : (
                  <p className="text-xs text-muted-foreground">Not measured yet{iv.review_at ? ` — the Principal measures the result from governed data on ${formatDate(iv.review_at)}` : ""}.</p>
                )}
              </div>
            </Card>
          );
        })}
        {!d.interventions.length && <Card className="px-4 py-3 text-sm text-muted-foreground">No interventions decided yet.</Card>}
        {d.actions.filter((a) => !a.intervention_id).length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle>Other actions</CardTitle>
            </CardHeader>
            <div className="divide-y">
              {d.actions.filter((a) => !a.intervention_id).map((a) => (
                <div key={a.id} className="flex flex-wrap items-start gap-2 px-4 py-2.5 text-[13px]">
                  <span className="min-w-56 flex-1">
                    {a.summary}
                    <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                      {a.category_name} · authority <ModeLabel mode={a.mode_applied} /> · chain <Chain chain={a.chain} />
                      {a.decision_note ? ` · “${a.decision_note}”` : ""}
                    </span>
                  </span>
                  <ActionStatus status={a.status} />
                </div>
              ))}
            </div>
          </Card>
        )}
      </div>

      <div className="grid gap-5 [&>*]:min-w-0 lg:grid-cols-[1fr_1.2fr]">
        <div className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle>Requests to people</CardTitle>
              <span className="text-xs text-muted-foreground">{d.messages.length}</span>
            </CardHeader>
            <div className="divide-y">
              {d.messages.map((m) => (
                <div key={m.id} className="px-4 py-2.5 text-[13px]">
                  <p>
                    <span className="font-medium">{m.kind === "escalation" ? "Escalated to" : m.kind === "report" ? "Reported to" : "Asked"} {m.to_name ?? words(m.to_role)}</span>
                    <span className="text-muted-foreground"> · {formatDateTime(m.created_at)}</span>
                  </p>
                  <p className="text-xs text-muted-foreground">{m.subject}</p>
                  {m.replied_at ? (
                    <p className="mt-1 flex gap-1 rounded bg-muted/50 px-2 py-1 text-xs">
                      <MessageSquareReply className="size-3.5 shrink-0" /> {formatDateTime(m.replied_at)}: “{m.reply}”
                    </p>
                  ) : (
                    <p className="mt-1 text-xs text-muted-foreground">No reply yet.</p>
                  )}
                </div>
              ))}
              {!d.messages.length && <p className="px-4 py-3 text-sm text-muted-foreground">No requests sent.</p>}
            </div>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Current state</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-[13px]">
              <Row label="Baseline">{baseline.length ? baseline.map(([k, v]) => `${words(k)}: ${v}`).join(" · ") : "—"}</Row>
              <Row label="Next review">{inv.next_review_at ? formatDateTime(inv.next_review_at) : "—"}</Row>
              <Row label="Last updated">{formatDateTime(inv.updated_at)}</Row>
              {open && canApprove && (
                <Row label="Management">
                  <DismissForm investigationId={inv.id} />
                </Row>
              )}
            </CardContent>
          </Card>
        </div>
        <Card>
          <CardHeader>
            <CardTitle>Timeline</CardTitle>
            <Link href={`${base}/agents/investigations/${id}${tools ? "" : "?tools=1"}`} className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
              <Eye className="size-3.5" /> {tools ? "Hide tool calls" : "Show tool calls"}
            </Link>
          </CardHeader>
          <EventTimeline events={events} base={base} />
          <p className="border-t px-4 py-2 text-[11px] text-muted-foreground">From the append-only events ledger: observations, triage, commissions, findings, reviews, decisions, approvals, effects and outcomes. Agents record decisions and sources, not hidden reasoning.</p>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Evidence</CardTitle>
          <span className="text-xs text-muted-foreground">{d.evidence.length} records · every tool result is stored</span>
        </CardHeader>
        <div className="divide-y">
          {d.evidence.map((e) => (
            <details key={e.id} id={`ev-${e.id}`} className="group px-4 py-2 text-[13px]">
              <summary className="cursor-pointer list-none">
                <span className="mr-1.5 rounded bg-muted px-1 text-[11px] font-semibold">E{evNo.get(e.id)}</span>
                {agentName(e.agent)} · <code className="text-xs">{e.tool}</code>
                {JSON.stringify(e.input) !== "{}" && <code className="ml-1 text-[11px] text-muted-foreground">{JSON.stringify(e.input).slice(0, 120)}</code>}
                {e.synthetic && <Badge variant="risk" className="ml-1.5">simulated data</Badge>}
                <span className="text-[11px] text-muted-foreground"> · {(e.sources ?? []).map((s) => `${s.system}.${s.table}`).join(", ")}</span>
              </summary>
              <pre className="mt-2 max-h-96 overflow-auto rounded-md bg-muted p-3 text-xs">{JSON.stringify(e.output, null, 2)}</pre>
            </details>
          ))}
          {!d.evidence.length && <p className="px-4 py-3 text-sm text-muted-foreground">No evidence recorded.</p>}
        </div>
      </Card>
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="text-[11px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">{label}</p>
      <div className="mt-0.5">{children}</div>
    </div>
  );
}
