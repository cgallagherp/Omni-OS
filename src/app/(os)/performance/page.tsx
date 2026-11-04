import Link from "next/link";
import { requireViewer } from "@/lib/auth/session";
import { investigations, interventionsList, kpis } from "@/lib/app/queries";
import { PageHeader, Panel, Section, Status } from "@/components/os/bits";
import { gbp, kpiValue } from "@/lib/format";
import { loadBusiness, segmentOf } from "@/lib/data/business";
import { trendBy } from "@/lib/metrics/revenue";
import { costVariance } from "@/lib/metrics/operating";
import { addMonths, monthsBetween } from "@/lib/metrics/revenue";
import { pool } from "@/lib/db";

function Spark({ values }: { values: (number | null)[] }) {
  const v = values.filter((x): x is number => x !== null);
  if (v.length < 2) return null;
  const min = Math.min(...v), max = Math.max(...v), w = 80, h = 20;
  const pts = v.map((x, i) => `${(i / (v.length - 1)) * w},${h - ((x - min) / (max - min || 1)) * h}`).join(" ");
  return <svg width={w} height={h} aria-hidden className="text-muted-foreground"><polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>;
}

export default async function PerformancePage() {
  const v = await requireViewer();
  const [k, invs, ivs] = await Promise.all([kpis(), investigations("all"), interventionsList()]);
  const off = k.filter((x) => x.on_scorecard && ["off_track", "at_risk", "not_reported"].includes(x.status ?? "not_reported"));
  const on = k.filter((x) => x.on_scorecard && x.status === "on_track");
  const finance = v.permissions.has("view_finance");
  const b = finance ? await loadBusiness(pool("app"), new Date().toISOString().slice(0, 10)) : null;
  const seg = b ? segmentOf(b) : null;
  const segName = (key: string) => b?.company.business_model.segments.find((s) => s.key === key)?.name ?? key;
  return (
    <>
      <PageHeader title="Performance" subtitle="Deterministic KPIs from governed data. Monday report: on-track measures in brief; commentary and required actions for those off track." />
      <Section title="Monday report — needs attention">
        <div className="space-y-3">
          {off.map((x) => {
            const related = invs.filter((i) => i.domain === x.domain && i.status !== "dismissed").slice(0, 2);
            const acts = ivs.filter((iv) => related.some((r) => r.id === iv.investigation_id) && ["active", "awaiting_approval", "planned"].includes(iv.status));
            return (
              <Panel key={x.key} className="p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-medium">{x.name}</div>
                  <div className="flex items-center gap-3 text-sm"><span>{kpiValue(x.unit, x.actual)}</span><span className="text-muted-foreground">target {kpiValue(x.unit, x.target)}</span><Status value={x.status} /></div>
                </div>
                <p className="text-xs text-muted-foreground mt-1">{x.definition} Owner: {x.owner}.</p>
                <div className="mt-3 grid md:grid-cols-2 gap-3 text-sm">
                  <div>
                    <div className="text-[11px] uppercase text-muted-foreground mb-1">What the agents found</div>
                    {related.length ? related.map((r) => <p key={r.id} className="mb-1"><Link className="underline" href={`/agents/${r.id}`}>{r.title}</Link>{r.summary ? ` — ${r.summary}` : ""}</p>) : <p className="text-muted-foreground">No investigation open; the Principal judged it below materiality or it is newly off track.</p>}
                  </div>
                  <div>
                    <div className="text-[11px] uppercase text-muted-foreground mb-1">Required actions</div>
                    {acts.length ? <ul className="list-disc pl-4">{acts.map((a) => <li key={a.id}>{a.title} — {a.owner} <span className="text-xs text-muted-foreground">({a.status.replace("_", " ")}; {a.tasks_done}/{a.tasks_total} tasks done)</span></li>)}</ul> : <p className="text-muted-foreground">None agreed yet.</p>}
                  </div>
                </div>
              </Panel>
            );
          })}
        </div>
      </Section>
      <Section title="Monday report — on track">
        <Panel className="px-4 py-3 text-sm">{on.length ? on.map((x) => `${x.name} ${kpiValue(x.unit, x.actual)}`).join(" · ") : "None."}</Panel>
      </Section>
      <Section title="All KPIs">
        <Panel>
          <table className="w-full text-sm">
            <thead className="text-xs text-muted-foreground"><tr className="border-b"><th className="text-left p-3">KPI</th><th className="text-right p-3">Actual</th><th className="text-right p-3">Target</th><th className="p-3">Trend</th><th className="p-3 text-right">Status</th></tr></thead>
            <tbody>{k.map((x) => (
              <tr key={x.key} className="border-b last:border-0"><td className="p-3"><div>{x.name}</div><div className="text-[11px] text-muted-foreground">{x.period ? `period ${x.period.slice(0, 7)}` : ""} · {x.owner}</div></td>
                <td className="p-3 text-right">{kpiValue(x.unit, x.actual)}</td><td className="p-3 text-right text-muted-foreground">{kpiValue(x.unit, x.target)}</td>
                <td className="p-3"><Spark values={x.history.map((h) => h.actual)} /></td><td className="p-3 text-right"><Status value={x.status} /></td></tr>
            ))}</tbody>
          </table>
        </Panel>
      </Section>
      {b && seg ? (
        <div className="grid lg:grid-cols-2 gap-6">
          <Section title={`ARR by segment (to ${b.lastMonth.slice(0, 7)})`}>
            <Panel>
              <table className="w-full text-sm"><tbody>
                {trendBy(b.arr, b.lastMonth, (r) => seg(r.customer_id)).map((t) => (
                  <tr key={t.key} className="border-b last:border-0"><td className="p-3">{segName(t.key)}</td><td className="p-3 text-right">{gbp(t.months.at(-1)!.arr, { compact: true })}</td>
                    <td className={`p-3 text-right ${t.change3m < 0 ? "text-off-ink" : "text-on-ink"}`}>{t.change3m < 0 ? "−" : "+"}{gbp(Math.abs(t.change3m), { compact: true })} ({t.change3mPct}%) 3m</td></tr>
                ))}
              </tbody></table>
            </Panel>
          </Section>
          <Section title="Cost vs budget (last 3 months)">
            <Panel>
              <table className="w-full text-sm"><tbody>
                {costVariance(b.ledger, b.budgets, monthsBetween(addMonths(b.lastMonth, -2), b.lastMonth), (r) => r.category).map((c) => (
                  <tr key={c.key} className="border-b last:border-0"><td className="p-3 capitalize">{c.key.replace("_", " ")}</td><td className="p-3 text-right">{gbp(c.actual, { compact: true })}</td><td className="p-3 text-right text-muted-foreground">budget {gbp(c.budget, { compact: true })}</td>
                    <td className={`p-3 text-right ${c.variance > 0 ? "text-off-ink" : "text-on-ink"}`}>{c.variancePct === null ? "—" : `${c.variancePct > 0 ? "+" : ""}${c.variancePct}%`}</td></tr>
                ))}
              </tbody></table>
            </Panel>
          </Section>
        </div>
      ) : <p className="text-sm text-muted-foreground">Customer-level revenue and cost detail requires financial access.</p>}
    </>
  );
}
