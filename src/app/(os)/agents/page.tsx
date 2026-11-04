import Link from "next/link";
import { requireViewer } from "@/lib/auth/session";
import { agents, investigations, lessons, recentActivity, runtimeHealth } from "@/lib/app/queries";
import { Empty, PageHeader, Panel, Section, Status } from "@/components/os/bits";
import { agentName, dateTime, gbp, words } from "@/lib/format";
import { ActionForm, Submit } from "@/components/os/forms";
import { askToInvestigate } from "../actions";
import { Textarea } from "@/components/ui/input";

export default async function AgentsPage() {
  const v = await requireViewer();
  const [invs, ag, act, rt, ls] = await Promise.all([investigations("all"), agents(), recentActivity(40), runtimeHealth(), lessons()]);
  return (
    <>
      <PageHeader title="Agent activity" subtitle="What the agents are investigating, why, and what they have found. Open any case to inspect its evidence and reasoning." />
      <Section title="Investigations">
        <Panel>
          {invs.length ? (
            <table className="w-full text-sm">
              <thead className="text-xs text-muted-foreground"><tr className="border-b"><th className="text-left p-3">Investigation</th><th className="text-left p-3 hidden md:table-cell">Agents</th><th className="p-3 text-right">Actions</th><th className="p-3 text-right">Status</th></tr></thead>
              <tbody>{invs.map((i) => (
                <tr key={i.id} className="border-b last:border-0 hover:bg-accent/30">
                  <td className="p-3"><Link href={`/agents/${i.id}`} className="font-medium hover:underline">{i.title}</Link>
                    <div className="text-xs text-muted-foreground line-clamp-1">{i.summary ?? i.why}</div>
                    <div className="text-[11px] text-muted-foreground">severity {i.severity} · opened {dateTime(i.opened_at)}{i.reopen_count ? ` · reopened ${i.reopen_count}×` : ""}</div></td>
                  <td className="p-3 hidden md:table-cell text-xs">{["Principal", ...i.agents.map(agentName)].join(", ")}</td>
                  <td className="p-3 text-right">{i.actions}{i.awaiting ? <span className="text-risk-ink"> ({i.awaiting} awaiting)</span> : null}</td>
                  <td className="p-3 text-right"><Status value={i.status} /></td>
                </tr>
              ))}</tbody>
            </table>
          ) : <Empty>No investigations yet. The runtime opens one when it detects something material.</Empty>}
        </Panel>
      </Section>
      <div className="grid lg:grid-cols-2 gap-6">
        <Section title="Agents">
          <Panel>
            {ag.map((a) => (
              <div key={a.key} className="px-4 py-3 border-b last:border-0">
                <div className="flex items-center justify-between"><span className="font-medium text-sm">{a.name}</span><Status value={a.enabled ? "active" : "dismissed"} label={a.enabled ? "on" : "off"} /></div>
                <p className="text-xs text-muted-foreground mt-1">{a.objectives[0]}</p>
                <p className="text-[11px] text-muted-foreground mt-1">{a.open_cases} open case(s) · {a.findings} findings · spend today {gbp(Math.round(a.spend_today / 10_000))} of {gbp(a.daily_budget_pence)}</p>
              </div>
            ))}
          </Panel>
        </Section>
        <div>
          <Section title="Runtime">
            <Panel className="p-4 text-sm space-y-1">
              <div>Status: {rt?.paused ? <b className="text-off-ink">paused</b> : "running"} · reasoner <b>{rt?.reasoner}</b> ({rt?.default_model})</div>
              <div>Last heartbeat {dateTime(rt?.last_beat)} · last monitoring pass {dateTime(rt?.last_monitor)} · every {rt?.monitor_interval_minutes} min</div>
              <div>Queue {rt?.queued} · failed runs <span className={rt?.failed ? "text-off-ink font-medium" : ""}>{rt?.failed}</span></div>
              <div>Model spend today {gbp(Math.round((rt?.spend_today ?? 0) / 10_000))} of {gbp(rt?.daily_budget_pence)} · this month {gbp(Math.round((rt?.spend_month ?? 0) / 10_000))} of {gbp(rt?.monthly_budget_pence)}</div>
            </Panel>
          </Section>
          {v.permissions.has("run_investigation") ? (
            <Section title="Ask the system to look at something">
              <Panel className="p-4">
                <ActionForm action={askToInvestigate} success="Queued for the next monitoring pass" resetOnSuccess>
                  <div className="space-y-2">
                    <Textarea name="question" required minLength={10} placeholder="e.g. Check whether housing renewals are showing the same pattern as policing" aria-label="Question" />
                    <Submit variant="brand">Queue</Submit>
                  </div>
                </ActionForm>
              </Panel>
            </Section>
          ) : null}
          <Section title="Lessons learned">
            <Panel>{ls.length ? ls.slice(0, 8).map((l, i) => <div key={i} className="px-4 py-2 border-b last:border-0 text-sm"><span className="text-[11px] text-muted-foreground">{words(l.scope)} · </span>{l.lesson}</div>) : <Empty>None yet — lessons are recorded when cases close.</Empty>}</Panel>
          </Section>
        </div>
      </div>
      <Section title="Activity">
        <Panel>{act.map((e) => (
          <div key={e.id} className="px-4 py-2 border-b last:border-0 text-sm flex gap-3">
            <span className="text-[11px] text-muted-foreground w-28 shrink-0">{dateTime(e.at)}</span>
            <span className="text-[11px] text-muted-foreground w-32 shrink-0">{agentName(e.agent)} · {words(e.type)}</span>
            {e.investigation_id ? <Link href={`/agents/${e.investigation_id}`} className="hover:underline">{e.summary}</Link> : <span>{e.summary}</span>}
          </div>
        ))}</Panel>
      </Section>
    </>
  );
}
