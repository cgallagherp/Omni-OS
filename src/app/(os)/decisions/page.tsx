import Link from "next/link";
import { requireViewer } from "@/lib/auth/session";
import { decidedRecently, pendingDecisions } from "@/lib/app/queries";
import { Empty, PageHeader, Panel, Section, Status } from "@/components/os/bits";
import { agentName, dateTime, words } from "@/lib/format";
import { ActionForm, Submit } from "@/components/os/forms";
import { decide } from "../actions";
import { Input } from "@/components/ui/input";

function PayloadView({ payload }: { payload: Record<string, unknown> }) {
  return (
    <dl className="grid grid-cols-[120px_1fr] gap-x-3 gap-y-1 text-sm">
      {Object.entries(payload).filter(([k]) => !k.endsWith("_id") || k === "customer_id").map(([k, val]) => (
        <div key={k} className="contents"><dt className="text-xs text-muted-foreground capitalize">{words(k)}</dt><dd className="whitespace-pre-wrap">{String(val)}</dd></div>
      ))}
    </dl>
  );
}

export default async function DecisionsPage() {
  const v = await requireViewer();
  const [pend, done] = await Promise.all([pendingDecisions(), decidedRecently()]);
  const can = v.permissions.has("approve_actions");
  return (
    <>
      <PageHeader title="Decisions" subtitle="Actions outside the agents' delegated authority. Approval authorises exactly what is shown; agents never send external messages or apply commercial, contractual, financial, strategic or personnel decisions themselves — approved items are handed to the accountable person." />
      <Section title={`Waiting for a decision (${pend.length})`}>
        {pend.length ? pend.map((p) => {
          const mayDecide = can && p.approver_roles.includes(v.role);
          return (
            <Panel key={p.id} className="mb-3">
              <div className="px-4 py-3 border-b flex flex-wrap justify-between gap-2">
                <div>
                  <div className="text-[11px] uppercase text-muted-foreground">{p.category_name} · level {p.level} · proposed by {p.chain.map(agentName).join(" → ")} · {dateTime(p.created_at)}</div>
                  <div className="font-medium">{p.summary}</div>
                  {p.investigation_id ? <Link className="text-xs underline" href={`/agents/${p.investigation_id}`}>{p.investigation}</Link> : null}{p.intervention ? <span className="text-xs text-muted-foreground"> · intervention: {p.intervention}</span> : null}
                </div>
                <div className="self-start"><Status value="awaiting_approval" /></div>
              </div>
              <div className="px-4 py-3 grid md:grid-cols-2 gap-4">
                <div><div className="text-[11px] uppercase text-muted-foreground mb-1">Exactly what will happen</div><PayloadView payload={p.payload} /></div>
                <div><div className="text-[11px] uppercase text-muted-foreground mb-1">Why</div><p className="text-sm">{p.rationale}</p></div>
              </div>
              <div className="px-4 py-3 border-t">
                {mayDecide ? (
                  <ActionForm action={decide} success="Decision recorded">
                    <div className="flex flex-wrap gap-2 items-center">
                      <input type="hidden" name="actionId" value={p.id} /><input type="hidden" name="hash" value={p.payload_hash} />
                      <Input name="note" placeholder="Note (required to reject)" className="flex-1 min-w-56" aria-label="Note" />
                      <Submit variant="brand" name="decision" value="approved">Approve</Submit>
                      <Submit variant="outline" name="decision" value="rejected">Reject</Submit>
                    </div>
                  </ActionForm>
                ) : <p className="text-xs text-muted-foreground">Decided by: {p.approver_roles.map(words).join(", ")}.</p>}
              </div>
            </Panel>
          );
        }) : <Panel><Empty>Nothing is waiting for a decision.</Empty></Panel>}
      </Section>
      <Section title="Recent decisions and blocked proposals">
        <Panel>{done.map((d) => (
          <div key={d.id} className="px-4 py-2 border-b last:border-0 text-sm flex flex-wrap justify-between gap-2">
            <span>{d.summary} <span className="text-[11px] text-muted-foreground">· {words(d.category)}{d.decided_by_name ? ` · ${d.decided_by_name} ${dateTime(d.decided_at)}` : " · not permitted under current authority"}{d.decision_note ? ` · “${d.decision_note}”` : ""}</span></span>
            <Status value={d.status} />
          </div>
        ))}{!done.length ? <Empty>No decisions yet.</Empty> : null}</Panel>
      </Section>
    </>
  );
}
