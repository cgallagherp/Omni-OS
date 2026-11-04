import Link from "next/link";
import { notFound } from "next/navigation";
import { requireViewer } from "@/lib/auth/session";
import { investigation } from "@/lib/app/queries";
import { PageHeader, Panel, Section, Status, Empty } from "@/components/os/bits";
import { agentName, dateTime, date, measureValue, words } from "@/lib/format";
import { getPath } from "@/lib/agents/grounding";
import { ActionForm, Submit } from "@/components/os/forms";
import { dismiss } from "../../actions";
import { Input } from "@/components/ui/input";

const fmt = (v: unknown) => (typeof v === "number" ? (Math.abs(v) >= 1000 ? `£${Math.round(v).toLocaleString("en-GB")}` : String(v)) : String(v));

export default async function InvestigationPage({ params }: { params: Promise<{ id: string }> }) {
  const v = await requireViewer();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const d = await investigation(id);
  if (!d) notFound();
  const { inv } = d;
  const ev = new Map(d.evidence.map((e) => [e.id, e]));
  const evNo = new Map(d.evidence.map((e, i) => [e.id, i + 1]));
  const open = !["resolved", "dismissed"].includes(inv.status);
  return (
    <>
      <PageHeader title={inv.title} subtitle={`${words(inv.domain)} · ${words(inv.kind)} · severity ${inv.severity} · opened ${dateTime(inv.opened_at)} · reasoner: ${inv.reasoner ?? "—"}`}>
        <Status value={inv.status} />
      </PageHeader>
      <div className="grid md:grid-cols-2 gap-6">
        <Section title="Why the Principal is investigating"><Panel className="p-4 text-sm">{inv.why}{d.observations.length ? <ul className="mt-2 text-xs text-muted-foreground list-disc pl-4">{d.observations.map((o, i) => <li key={i}>{dateTime(o.observed_at)}: {o.title} — {words(o.disposition ?? "")}{o.disposition_reason ? `: ${o.disposition_reason}` : ""}</li>)}</ul> : null}</Panel></Section>
        <Section title="Current conclusion"><Panel className="p-4 text-sm">{inv.summary ?? "Investigation in progress."}{inv.resolution ? <p className="mt-2 text-on-ink">{inv.resolution}</p> : null}{inv.next_review_at && open ? <p className="mt-2 text-xs text-muted-foreground">Next review {dateTime(inv.next_review_at)}</p> : null}</Panel></Section>
      </div>

      <Section title="Work commissioned">
        <Panel>{d.commissions.map((c) => (
          <div key={c.id} className="px-4 py-2.5 border-b last:border-0 text-sm">
            <div className="flex justify-between gap-2"><span><b>{agentName(c.to_agent)}</b> <span className="text-xs text-muted-foreground">round {c.round}{c.requested_by ? ` · requested by ${agentName(c.requested_by)} via the Principal` : ""}</span></span><Status value={c.status === "done" ? "done" : c.status} /></div>
            <div className="text-muted-foreground">{c.question}</div>
            {c.challenge ? <div className="text-xs text-risk-ink mt-1">Challenge: {c.challenge}</div> : null}
            {c.result_summary ? <div className="text-xs mt-1">→ {c.result_summary}</div> : null}
          </div>
        ))}{!d.commissions.length ? <Empty>No specialist was needed.</Empty> : null}</Panel>
      </Section>

      <Section title="Findings">
        <Panel>{d.findings.map((f) => (
          <div key={f.id} className="px-4 py-3 border-b last:border-0">
            <div className="flex flex-wrap items-center gap-2 text-[11px] uppercase text-muted-foreground">
              <span>{agentName(f.agent)}</span><Status value={f.kind === "confirmed" ? "on_track" : f.kind === "hypothesis" ? "at_risk" : "not_reported"} label={f.kind} />
              <span>confidence {f.confidence}</span><span>· Principal: {f.review}</span>
            </div>
            <p className="text-sm mt-1">{f.statement}</p>
            {f.figures.length ? <div className="flex flex-wrap gap-2 mt-1.5">{f.figures.map((g, i) => <span key={i} className="text-xs rounded bg-muted px-2 py-0.5" title="Rendered from the evidence record, not from the agent's text">{g.label}: <b>{fmt(getPath(ev.get(g.evidenceId)?.output, g.path))}</b></span>)}</div> : null}
            <div className="text-[11px] text-muted-foreground mt-1">Evidence: {f.evidence_ids.map((e) => <a key={e} href={`#ev-${e}`} className="underline mr-1">E{evNo.get(e)}</a>)}{f.review_note ? ` · ${f.review_note}` : ""}</div>
          </div>
        ))}{!d.findings.length ? <Empty>No findings yet.</Empty> : null}</Panel>
      </Section>

      <Section title="Interventions, actions and outcomes">
        {d.interventions.map((iv) => (
          <Panel key={iv.id} className="mb-3">
            <div className="px-4 py-3 border-b">
              <div className="flex justify-between gap-2"><span className="font-medium">{iv.title}</span><Status value={iv.status} /></div>
              <p className="text-sm text-muted-foreground">{iv.rationale}</p>
              <p className="text-xs mt-1">Owner {iv.owner} · priority {iv.priority} · expected: {iv.expected_outcome.description} (target {measureValue(iv.expected_outcome.spec.measure, iv.expected_outcome.target)}{iv.expected_outcome.baseline !== null ? `, baseline ${measureValue(iv.expected_outcome.spec.measure, iv.expected_outcome.baseline)}` : ""}) · review {date(iv.review_at)}</p>
            </div>
            {d.actions.filter((a) => a.intervention_id === iv.id).map((a) => (
              <div key={a.id} className="px-4 py-2 border-b last:border-0 text-sm flex flex-wrap items-center gap-2">
                <span className="flex-1 min-w-56">{a.summary}<span className="block text-[11px] text-muted-foreground">{words(a.category)} · authority {a.mode_applied} · chain {a.chain.map(agentName).join(" → ")}{a.decided_role ? ` · decided by ${words(a.decided_role)}` : ""}{a.decision_note ? `: “${a.decision_note}”` : ""}</span></span>
                <Status value={a.status} />
              </div>
            ))}
            {d.outcomes.filter((o) => o.intervention_id === iv.id).map((o, i) => (
              <div key={i} className="px-4 py-2 text-sm bg-muted/40">Outcome {dateTime(o.measured_at)}: <Status value={o.verdict} /> actual {measureValue(iv.expected_outcome.spec.measure, o.actual)} vs target {measureValue(iv.expected_outcome.spec.measure, o.target)} <span className="text-xs text-muted-foreground">· activity {o.activity.done}/{o.activity.total} tasks done (activity is not a result)</span></div>
            ))}
          </Panel>
        ))}
        {!d.interventions.length ? <Panel><Empty>No interventions decided yet.</Empty></Panel> : null}
        {d.actions.filter((a) => !a.intervention_id).length ? <Panel className="mt-3">{d.actions.filter((a) => !a.intervention_id).map((a) => <div key={a.id} className="px-4 py-2 border-b last:border-0 text-sm flex justify-between"><span>{a.summary}</span><Status value={a.status} /></div>)}</Panel> : null}
      </Section>

      <Section title="Timeline">
        <Panel>{d.events.filter((e) => e.type !== "tool").map((e) => (
          <div key={e.id} className="px-4 py-1.5 border-b last:border-0 text-sm flex gap-3"><span className="text-[11px] text-muted-foreground w-28 shrink-0">{dateTime(e.at)}</span><span className="text-[11px] text-muted-foreground w-36 shrink-0">{agentName(e.agent)} · {words(e.type)}</span><span>{e.summary}</span></div>
        ))}</Panel>
      </Section>

      <Section title={`Evidence (${d.evidence.length})`}>
        <Panel>{d.evidence.map((e) => (
          <details key={e.id} id={`ev-${e.id}`} className="px-4 py-2 border-b last:border-0 text-sm">
            <summary className="cursor-pointer">E{evNo.get(e.id)} · {agentName(e.agent)} · <code>{e.tool}</code> {JSON.stringify(e.input) !== "{}" ? <code className="text-xs text-muted-foreground">{JSON.stringify(e.input)}</code> : null} {e.synthetic ? <span className="text-[11px] text-risk-ink">simulated data</span> : null}<span className="text-[11px] text-muted-foreground"> · sources: {e.sources.map((s) => `${s.system}.${s.table}`).join(", ")}</span></summary>
            <pre className="mt-2 text-xs bg-muted rounded p-3 overflow-auto max-h-96">{JSON.stringify(e.output, null, 2)}</pre>
          </details>
        ))}</Panel>
      </Section>

      {open && v.permissions.has("approve_actions") ? (
        <Section title="Management">
          <Panel className="p-4">
            <ActionForm action={dismiss} success="Investigation dismissed">
              <div className="flex flex-wrap gap-2 items-center">
                <input type="hidden" name="investigationId" value={inv.id} />
                <Input name="reason" required minLength={5} placeholder="Reason this is not worth pursuing (the Principal learns from it)" className="flex-1 min-w-64" aria-label="Reason" />
                <Submit variant="outline">Dismiss investigation</Submit>
              </div>
            </ActionForm>
          </Panel>
        </Section>
      ) : null}
      <p className="text-xs text-muted-foreground"><Link href="/agents" className="underline">← All investigations</Link></p>
    </>
  );
}
