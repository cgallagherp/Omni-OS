import Link from "next/link";
import { requireViewer } from "@/lib/auth/session";
import { lessons, outcomesList } from "@/lib/app/queries";
import { Empty, PageHeader, Panel, Section, Stat, Status } from "@/components/os/bits";
import { dateTime, measureValue, words } from "@/lib/format";

export default async function OutcomesPage() {
  await requireViewer();
  const [os, ls] = await Promise.all([outcomesList(), lessons()]);
  const c = (v: string) => os.filter((o) => o.verdict === v).length;
  return (
    <>
      <PageHeader title="Outcomes" subtitle="Whether interventions delivered what they were expected to, measured deterministically from governed data at the review date. Completed tasks are shown as activity, never counted as results; improvement is recorded, not attributed." />
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-8">
        <Stat label="Achieved" value={c("achieved")} toneValue="on" /><Stat label="Improving" value={c("improving")} toneValue="risk" />
        <Stat label="No change" value={c("no_change")} /><Stat label="Worse" value={c("worse")} toneValue={c("worse") ? "off" : undefined} />
      </div>
      <Section title="Measured outcomes">
        <Panel>
          <table className="w-full text-sm">
            <thead className="text-xs text-muted-foreground"><tr className="border-b"><th className="text-left p-3">Intervention</th><th className="text-left p-3 hidden md:table-cell">Measure</th><th className="p-3 text-right">Baseline → actual (target)</th><th className="p-3 text-right">Activity</th><th className="p-3 text-right">Verdict</th></tr></thead>
            <tbody>{os.map((o, i) => (
              <tr key={i} className="border-b last:border-0"><td className="p-3"><div>{o.title}</div><Link href={`/agents/${o.investigation_id}`} className="text-xs text-muted-foreground hover:underline">{o.investigation}</Link><div className="text-[11px] text-muted-foreground">{dateTime(o.measured_at)} · intervention {words(o.status)}</div></td>
                <td className="p-3 hidden md:table-cell text-xs">{o.measure}</td><td className="p-3 text-right text-xs">{o.baseline === null ? "—" : measureValue(o.spec, o.baseline)} → <b>{measureValue(o.spec, o.actual)}</b> ({measureValue(o.spec, o.target)})</td>
                <td className="p-3 text-right text-xs">{o.activity.done}/{o.activity.total} tasks</td><td className="p-3 text-right"><Status value={o.verdict} /></td></tr>
            ))}</tbody>
          </table>
          {!os.length ? <Empty>No outcomes measured yet. Each intervention is measured at its review date.</Empty> : null}
        </Panel>
      </Section>
      <Section title="What the system learned">
        <Panel>{ls.map((l, i) => <div key={i} className="px-4 py-2 border-b last:border-0 text-sm"><span className="text-[11px] text-muted-foreground">{words(l.scope)} · </span>{l.lesson}</div>)}{!ls.length ? <Empty>No lessons yet.</Empty> : null}</Panel>
      </Section>
    </>
  );
}
