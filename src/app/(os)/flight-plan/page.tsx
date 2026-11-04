import { requireViewer } from "@/lib/auth/session";
import { milestones, plan } from "@/lib/app/queries";
import { PageHeader, Panel, Section, Status } from "@/components/os/bits";
import { date } from "@/lib/format";
import { ActionForm, Submit } from "@/components/os/forms";
import { setMilestone } from "../actions";
import { NativeSelect } from "@/components/ui/input";

export default async function FlightPlanPage() {
  const v = await requireViewer();
  const [items, ms] = await Promise.all([plan(), milestones()]);
  const outcomes = items.filter((i) => i.kind === "outcome");
  const canEdit = v.permissions.has("update_tasks");
  const today = new Date().toISOString().slice(0, 10);
  return (
    <>
      <PageHeader title="Flight Plan" subtitle="Three-year outcomes → 12-month objectives → 90-day priorities, with milestones, owners and dependencies." />
      {outcomes.map((o) => (
        <Section key={o.id} title={o.title} action={<span className="text-xs text-muted-foreground">{o.owner} · by {date(o.due_date)}</span>}>
          {items.filter((y) => y.parent_id === o.id).map((y) => (
            <Panel key={y.id} className="mb-3">
              <div className="flex items-center justify-between px-4 py-3 border-b">
                <div><div className="text-[11px] uppercase text-muted-foreground">12-month objective</div><div className="font-medium">{y.title}</div></div>
                <div className="text-right text-xs text-muted-foreground"><Status value={y.status} /><div className="mt-1">{y.owner}</div></div>
              </div>
              {items.filter((p) => p.parent_id === y.id).map((p) => (
                <div key={p.id} className="px-4 py-3 border-b last:border-0">
                  <div className="flex items-center justify-between gap-3">
                    <div><div className="text-[11px] uppercase text-muted-foreground">90-day priority</div><div className="text-sm font-medium">{p.title}</div>{p.measure ? <div className="text-xs text-muted-foreground">{p.measure}</div> : null}</div>
                    <div className="text-right text-xs text-muted-foreground"><Status value={p.status} /><div className="mt-1">{p.owner} · {date(p.due_date)}</div></div>
                  </div>
                  <ul className="mt-2 space-y-1.5">
                    {ms.filter((m) => m.item_id === p.id).map((m) => {
                      const late = m.status !== "done" && m.status !== "cancelled" && m.due_date < today;
                      return (
                        <li key={m.id} className="flex flex-wrap items-center gap-2 text-sm rounded-md bg-muted/50 px-3 py-1.5">
                          <span className="flex-1 min-w-48">{m.title}{m.blocker ? <span className="text-xs text-off-ink"> — blocked: {m.blocker}</span> : null}</span>
                          <span className="text-xs text-muted-foreground">{m.owner} · due {date(m.due_date)}{m.original_due_date ? ` (was ${date(m.original_due_date)})` : ""} · {m.progress_pct}%</span>
                          <Status value={late ? "off_track" : m.status} label={late ? "late" : undefined} />
                          {canEdit && m.status !== "done" ? (
                            <ActionForm action={setMilestone} success="Milestone updated">
                              <input type="hidden" name="milestoneId" value={m.id} />
                              <NativeSelect name="status" defaultValue={m.status} aria-label="Status" className="h-7 text-xs w-32"><option value="not_started">Not started</option><option value="in_progress">In progress</option><option value="blocked">Blocked</option><option value="done">Done</option></NativeSelect>
                              <Submit>Update</Submit>
                            </ActionForm>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </Panel>
          ))}
        </Section>
      ))}
    </>
  );
}
