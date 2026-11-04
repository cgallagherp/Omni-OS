import Link from "next/link";
import { requireViewer } from "@/lib/auth/session";
import { counts, decidedRecently, investigations, kpis, pendingDecisions, runtimeHealth, northStar, recentActivity } from "@/lib/app/queries";
import { PageHeader, Panel, Section, Stat, Status, Empty } from "@/components/os/bits";
import { agentName, dateTime, kpiValue, words } from "@/lib/format";
import { one, pool } from "@/lib/db";

export default async function Overview() {
  await requireViewer();
  const [n, invs, pend, k, rt, ns, done, activity] = await Promise.all([counts(), investigations("open"), pendingDecisions(), kpis(), runtimeHealth(), northStar(), decidedRecently(), recentActivity(12)]);
  const executed = await one<{ n: number }>(pool("app"), "select count(*)::int n from actions where status = 'executed' and category <> 'commission_investigation' and executed_at > now() - interval '30 days'");
  const offTrack = k.filter((x) => x.status === "off_track" || x.status === "at_risk");
  const beatAge = rt?.beat_age_min ?? null;
  return (
    <>
      <PageHeader title="Overview" subtitle={ns?.vision}>
        <div className="text-xs text-muted-foreground text-right">
          Runtime {rt?.paused ? <b className="text-off-ink">paused</b> : beatAge !== null && beatAge < 10 ? <span className="text-on-ink">running</span> : <span className="text-risk-ink">no recent heartbeat</span>}
          {" · "}reasoner: {rt?.reasoner}<br />last monitoring pass {dateTime(rt?.last_monitor)}
        </div>
      </PageHeader>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-8">
        <Stat label="Needs your decision" value={n?.decisions ?? 0} href="/decisions" toneValue={n?.decisions ? "risk" : undefined} />
        <Stat label="Open investigations" value={n?.open ?? 0} href="/agents" />
        <Stat label="Interventions underway" value={n?.active ?? 0} href="/actions" />
        <Stat label="Actions taken by agents (30 days)" value={executed?.n ?? 0} href="/actions" />
      </div>
      <div className="grid lg:grid-cols-3 gap-6">
        <Section title="What the system has discovered" action={<Link className="text-xs underline" href="/agents">All</Link>}>
          <Panel>
            {invs.length ? invs.slice(0, 6).map((i) => (
              <Link key={i.id} href={`/agents/${i.id}`} className="block px-4 py-3 border-b last:border-0 hover:bg-accent/40">
                <div className="flex items-start justify-between gap-2"><span className="text-sm font-medium">{i.title}</span><Status value={i.status} /></div>
                <p className="text-xs text-muted-foreground mt-1 line-clamp-2">{i.summary ?? i.why}</p>
                <p className="text-[11px] text-muted-foreground mt-1">{i.agents.map(agentName).join(", ") || "Principal"}</p>
              </Link>
            )) : <Empty>Nothing material is under investigation.</Empty>}
          </Panel>
        </Section>
        <Section title="What it has done" action={<Link className="text-xs underline" href="/actions">All</Link>}>
          <Panel>
            {activity.filter((a) => ["effect", "intervention", "outcome", "resolved", "escalation", "reopen"].includes(a.type)).slice(0, 8).map((a) => (
              <div key={a.id} className="px-4 py-2.5 border-b last:border-0 text-sm">
                <div className="text-[11px] text-muted-foreground">{dateTime(a.at)} · {agentName(a.agent)} · {words(a.type)}</div>
                {a.investigation_id ? <Link className="hover:underline" href={`/agents/${a.investigation_id}`}>{a.summary}</Link> : a.summary}
              </div>
            ))}
            {!activity.length ? <Empty>No activity yet.</Empty> : null}
          </Panel>
        </Section>
        <Section title="What management needs to decide" action={<Link className="text-xs underline" href="/decisions">Decide</Link>}>
          <Panel>
            {pend.length ? pend.slice(0, 6).map((p) => (
              <Link key={p.id} href="/decisions" className="block px-4 py-3 border-b last:border-0 hover:bg-accent/40">
                <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{p.category_name} · level {p.level}</div>
                <div className="text-sm">{p.summary}</div>
                <div className="text-xs text-muted-foreground mt-0.5 line-clamp-1">{p.investigation}</div>
              </Link>
            )) : <Empty>Nothing is waiting for a decision.</Empty>}
            {done.length ? <div className="px-4 py-2 text-[11px] text-muted-foreground border-t">Last decision: {done[0].summary} — {words(done[0].status)}</div> : null}
          </Panel>
        </Section>
      </div>
      <Section title="KPIs off track or at risk" action={<Link className="text-xs underline" href="/performance">Performance</Link>}>
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          {offTrack.map((x) => (
            <Link key={x.key} href="/performance" className="rounded-lg border bg-card px-3 py-2 hover:bg-accent/40">
              <div className="text-xs text-muted-foreground">{x.name}</div>
              <div className="font-semibold">{kpiValue(x.unit, x.actual)}</div>
              <div className="flex items-center justify-between mt-1"><span className="text-[11px] text-muted-foreground">target {kpiValue(x.unit, x.target)}</span><Status value={x.status} /></div>
            </Link>
          ))}
        </div>
      </Section>
    </>
  );
}
