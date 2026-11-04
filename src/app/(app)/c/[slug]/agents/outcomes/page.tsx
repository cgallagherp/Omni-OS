import type { Metadata } from "next";
import Link from "next/link";
import { getCompanyContext } from "@/lib/auth";
import { detectorStats, interventionsList, lessons, outcomesList } from "@/lib/app/queries";
import { formatDate, formatDateTime } from "@/lib/domain/format";
import { agentName, measureValue } from "@/lib/format";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { InterventionStatus, Verdict, words } from "@/components/agents/engine-ui";

export const metadata: Metadata = { title: "Agent outcomes" };

export default async function OutcomesPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  await getCompanyContext(slug);
  const base = `/c/${slug}`;
  const [ivs, outs, ls, stats] = await Promise.all([interventionsList(), outcomesList(), lessons(30), detectorStats()]);
  const achieved = outs.filter((o) => o.verdict === "achieved").length;
  const measured = outs.length;
  const active = ivs.filter((v) => v.status === "active");
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border lg:grid-cols-4">
        <Kpi label="Interventions active" value={active.length} />
        <Kpi label="Outcomes measured" value={measured} />
        <Kpi label="Achieved" value={achieved} sub={measured ? `${Math.round((achieved / measured) * 100)}% of measured` : "—"} />
        <Kpi label="Lessons recorded" value={ls.length} />
      </div>
      <p className="-mt-3 text-[11px] text-muted-foreground">Results are measured from governed data at each intervention&apos;s review date. Activity (tasks done) is recorded alongside but never counted as a result.</p>

      <Card>
        <CardHeader>
          <CardTitle>Interventions</CardTitle>
          <span className="text-xs text-muted-foreground">{ivs.length}</span>
        </CardHeader>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-[13px]">
            <thead className="text-left text-xs text-muted-foreground">
              <tr className="border-b">
                <th className="px-4 py-2 font-medium">Intervention</th>
                <th className="px-2 py-2 font-medium">Owner</th>
                <th className="px-2 py-2 font-medium">Expected outcome</th>
                <th className="px-2 py-2 font-medium">Latest result</th>
                <th className="px-2 py-2 text-right font-medium">Activity</th>
                <th className="px-4 py-2 text-right font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {ivs.map((v) => {
                const m = v.expected_outcome?.spec?.measure;
                return (
                  <tr key={v.id} className="align-top hover:bg-accent/40">
                    <td className="max-w-[320px] px-4 py-2">
                      <span className="font-medium">{v.title}</span>
                      <Link href={`${base}/agents/investigations/${v.investigation_id}`} className="block truncate text-xs text-muted-foreground hover:underline">
                        {v.investigation}
                      </Link>
                    </td>
                    <td className="px-2 py-2 text-xs">{v.owner ?? "—"}</td>
                    <td className="max-w-[260px] px-2 py-2 text-xs">
                      {v.expected_outcome?.description}
                      <span className="block text-muted-foreground">
                        target {measureValue(m, v.expected_outcome?.target)} · review {formatDate(v.review_at)}
                      </span>
                    </td>
                    <td className="px-2 py-2 text-xs">{v.last_verdict ? <span className="flex flex-col items-start gap-0.5"><Verdict verdict={v.last_verdict} /><span className="tabular">{measureValue(m, v.last_actual)}</span></span> : <span className="text-muted-foreground">not measured yet</span>}</td>
                    <td className="px-2 py-2 text-right text-xs tabular text-muted-foreground">{v.tasks_done}/{v.tasks_total} tasks</td>
                    <td className="px-4 py-2 text-right">
                      <InterventionStatus status={v.status} />
                    </td>
                  </tr>
                );
              })}
              {!ivs.length && (
                <tr>
                  <td colSpan={6} className="px-4 py-4 text-sm text-muted-foreground">No interventions yet.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid gap-5 [&>*]:min-w-0 xl:grid-cols-[1.3fr_1fr]">
        <Card>
          <CardHeader>
            <CardTitle>Measured outcomes</CardTitle>
          </CardHeader>
          <div className="divide-y">
            {outs.map((o, i) => (
              <div key={i} className="px-4 py-2.5 text-[13px]">
                <div className="flex flex-wrap items-center gap-2">
                  <Verdict verdict={o.verdict} />
                  <span className="font-medium">{o.title}</span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {o.measure}: {measureValue(o.spec ?? undefined, o.baseline)} → <span className="font-semibold text-foreground">{measureValue(o.spec ?? undefined, o.actual)}</span> (target {measureValue(o.spec ?? undefined, o.target)}) · activity {o.activity?.done ?? 0}/{o.activity?.total ?? 0} · {formatDateTime(o.measured_at)} ·{" "}
                  <Link href={`${base}/agents/investigations/${o.investigation_id}`} className="hover:underline">
                    {o.investigation}
                  </Link>
                </p>
              </div>
            ))}
            {!outs.length && <p className="px-4 py-3 text-sm text-muted-foreground">No outcomes measured yet.</p>}
          </div>
        </Card>
        <div className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle>Lessons learned</CardTitle>
            </CardHeader>
            <div className="divide-y">
              {ls.map((l) => (
                <div key={l.id} className="px-4 py-2.5 text-[13px]">
                  <p>{l.lesson}</p>
                  <p className="text-[11px] text-muted-foreground">
                    {agentName(l.agent)} · scope {words(l.scope)} · {formatDate(l.created_at)}
                    {l.investigation_id && (
                      <>
                        {" · "}
                        <Link href={`${base}/agents/investigations/${l.investigation_id}`} className="hover:underline">
                          investigation
                        </Link>
                      </>
                    )}
                  </p>
                </div>
              ))}
              {!ls.length && <p className="px-4 py-3 text-sm text-muted-foreground">None yet — lessons are recorded when cases close.</p>}
            </div>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Detector track record</CardTitle>
            </CardHeader>
            <table className="w-full text-[12.5px]">
              <thead className="text-left text-[11px] text-muted-foreground">
                <tr className="border-b">
                  <th className="px-4 py-1.5 font-medium">Detector</th>
                  <th className="px-1 text-right font-medium">Opened</th>
                  <th className="px-1 text-right font-medium">Confirmed</th>
                  <th className="px-1 text-right font-medium">Dismissed</th>
                  <th className="px-1 text-right font-medium">Succeeded</th>
                  <th className="px-4 text-right font-medium">Severity adj.</th>
                </tr>
              </thead>
              <tbody className="divide-y tabular">
                {stats.map((s) => (
                  <tr key={s.detector}>
                    <td className="px-4 py-1.5">{words(s.detector)}</td>
                    <td className="px-1 text-right">{s.opened}</td>
                    <td className="px-1 text-right">{s.confirmed}</td>
                    <td className="px-1 text-right">{s.dismissed}</td>
                    <td className="px-1 text-right">{s.succeeded}</td>
                    <td className="px-4 text-right">{s.severity_adjustment > 0 ? `+${s.severity_adjustment}` : s.severity_adjustment}</td>
                  </tr>
                ))}
                {!stats.length && (
                  <tr>
                    <td colSpan={6} className="px-4 py-3 text-sm text-muted-foreground">No detector history yet.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </Card>
        </div>
      </div>
    </div>
  );
}

function Kpi({ label, value, sub }: { label: string; value: number; sub?: string }) {
  return (
    <div className="bg-card px-4 py-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-xl font-semibold tabular">{value}</p>
      {sub && <p className="text-[11.5px] text-muted-foreground">{sub}</p>}
    </div>
  );
}
