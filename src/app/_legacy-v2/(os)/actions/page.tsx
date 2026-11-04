import Link from "next/link";
import { requireViewer } from "@/lib/auth/session";
import { interventionsList, messagesFor, tasks } from "@/lib/app/queries";
import { Empty, PageHeader, Panel, Section, Status } from "@/components/os/bits";
import { agentName, date, dateTime } from "@/lib/format";
import { ActionForm, Submit } from "@/components/os/forms";
import { reply, setTask } from "../actions";
import { Input } from "@/components/ui/input";

export default async function ActionsPage({ searchParams }: { searchParams: Promise<{ mine?: string }> }) {
  const v = await requireViewer();
  const sp = await searchParams;
  const mine = sp.mine === "1" && v.personId;
  const [ivs, ts, msgs] = await Promise.all([interventionsList(), tasks(mine ? v.personId : null), messagesFor(v.personId, v.role)]);
  const can = v.permissions.has("update_tasks");
  const today = new Date().toISOString().slice(0, 10);
  return (
    <>
      <PageHeader title="Actions" subtitle="Interventions underway with owners, deadlines and expected outcomes; the tasks agents created; and agent requests addressed to you." />
      <Section title="Interventions">
        <Panel>
          <table className="w-full text-sm">
            <thead className="text-xs text-muted-foreground"><tr className="border-b"><th className="text-left p-3">Intervention</th><th className="text-left p-3 hidden md:table-cell">Expected outcome</th><th className="p-3 text-right">Tasks</th><th className="p-3 text-right">Review</th><th className="p-3 text-right">Status</th></tr></thead>
            <tbody>{ivs.map((i) => (
              <tr key={i.id} className="border-b last:border-0"><td className="p-3"><div className="font-medium">{i.title}</div><Link className="text-xs text-muted-foreground hover:underline" href={`/agents/${i.investigation_id}`}>{i.investigation}</Link><div className="text-[11px] text-muted-foreground">Owner {i.owner}</div></td>
                <td className="p-3 hidden md:table-cell text-xs">{i.expected_outcome.description}</td><td className="p-3 text-right">{i.tasks_done}/{i.tasks_total}</td>
                <td className="p-3 text-right text-xs">{date(i.review_at)}</td><td className="p-3 text-right"><Status value={i.status} /></td></tr>
            ))}</tbody>
          </table>
          {!ivs.length ? <Empty>No interventions yet.</Empty> : null}
        </Panel>
      </Section>
      <Section title="Agent requests to you">
        <Panel>{msgs.length ? msgs.map((m) => (
          <div key={m.id} className="px-4 py-3 border-b last:border-0">
            <div className="text-[11px] text-muted-foreground">{agentName(m.from_agent)} · {m.kind} · {dateTime(m.created_at)}{m.to_name ? ` · to ${m.to_name}` : ""}</div>
            <div className="font-medium text-sm">{m.subject}</div>
            <p className="text-sm whitespace-pre-wrap text-muted-foreground mt-1">{m.body}</p>
            {m.reply ? <p className="text-sm mt-2 border-l-2 pl-2">Reply: {m.reply}</p> : can ? (
              <ActionForm action={reply} success="Reply sent to the agents">
                <div className="flex gap-2 mt-2"><input type="hidden" name="messageId" value={m.id} /><Input name="reply" required placeholder="Reply (the agent picks this up as evidence)" aria-label="Reply" /><Submit>Reply</Submit></div>
              </ActionForm>
            ) : null}
          </div>
        )) : <Empty>No agent requests for you.</Empty>}</Panel>
      </Section>
      <Section title={mine ? "My tasks" : "Tasks"} action={v.personId ? <Link className="text-xs underline" href={mine ? "/actions" : "/actions?mine=1"}>{mine ? "All tasks" : "Only mine"}</Link> : null}>
        <Panel>{ts.map((t) => (
          <div key={t.id} className="px-4 py-3 border-b last:border-0 flex flex-wrap gap-3 items-start">
            <div className="flex-1 min-w-64">
              <div className="text-sm font-medium">{t.title}</div>
              <div className="text-[11px] text-muted-foreground">{t.owner ?? "Unassigned"} · due {date(t.due_date)}{t.created_by_agent ? ` · from ${agentName(t.created_by_agent)}` : ""}{t.investigation_id ? <> · <Link className="underline" href={`/agents/${t.investigation_id}`}>case</Link></> : null}</div>
              {t.detail ? <details className="text-xs text-muted-foreground mt-1"><summary className="cursor-pointer">Detail</summary><p className="whitespace-pre-wrap mt-1">{t.detail}</p></details> : null}
            </div>
            <Status value={t.status === "open" && t.due_date && t.due_date < today ? "off_track" : t.status} label={t.status === "open" && t.due_date && t.due_date < today ? "overdue" : undefined} />
            {can && !["done", "cancelled"].includes(t.status) ? (
              <ActionForm action={setTask} success="Task updated">
                <input type="hidden" name="taskId" value={t.id} />
                <Submit name="status" value="in_progress">Start</Submit><Submit name="status" value="done" variant="brand">Done</Submit>
              </ActionForm>
            ) : null}
          </div>
        ))}{!ts.length ? <Empty>No tasks.</Empty> : null}</Panel>
      </Section>
    </>
  );
}
