import type { Metadata } from "next";
import { ageing, AGE_BANDS, engineMonth, loadEngine, regionPipeline, snapshotDate, sourceLabel, stagesAt, upsell } from "@/lib/data/revenue-engine";
import { openInvestigations, type SearchParams } from "@/lib/data/intelligence";
import { addMonthsIso, followOnRate, stagePipeline } from "@/lib/metrics/claims";
import { monthLabel } from "@/lib/metrics/intelligence";
import { monthsBetween } from "@/lib/metrics/revenue";
import { PageHeader } from "@/components/os/page";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PeriodControls } from "@/components/intelligence/controls";
import { TimeSeries } from "@/components/intelligence/charts";
import { InvestigationsPanel } from "@/components/intelligence/panels";
import { Maturing, Rate, SourceChip, th, thL, td, tdL } from "@/components/intelligence/engine";
import { eprov } from "@/components/intelligence/engine-definitions";
import { MetricInfo } from "@/components/intelligence/provenance";
import { fmt, words } from "@/components/intelligence/format";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Case pipeline" };

const overdueTone = (pct: number | null, limit: number) => (pct === null ? "" : pct > limit ? "text-[var(--status-off-ink)] font-medium" : pct > limit / 2 ? "text-[var(--status-risk-ink)]" : "");

export default async function CasePipeline({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SearchParams> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const e = await loadEngine(slug);
  const { m, choices, label } = engineMonth(e, sp);
  const syn = e.synthetic, min = e.minSample, limit = e.b.thresholds.stageOverdueSharePct;
  const date = snapshotDate(e, m);
  const stages = stagesAt(e, date);
  const from = addMonthsIso(m, -2);
  const flowLabel = `${monthLabel(from)}–${monthLabel(m)}`;
  const pipe = stagePipeline(stages, e.stageDefs, date, from, m);
  const regions = regionPipeline(e, stages, date, from, m);
  const ages = ageing(e, stages, date);
  const months12 = monthsBetween(addMonthsIso(m, -11), m);
  const up = upsell(e, stages, date, months12);
  const crm = sourceLabel(e.sources, "zoho_crm", "Case management");
  const invs = await openInvestigations(["delivery", "clients"]);
  const open = pipe.reduce((a, p) => a + p.open, 0), overdue = pipe.reduce((a, p) => a + p.overdue, 0), awaiting = pipe.reduce((a, p) => a + p.awaitingDecision, 0);
  const reasons = [...new Set(pipe.flatMap((p) => Object.keys(p.waiting)))].sort((a, z) => (a === "in_progress" ? 1 : z === "in_progress" ? -1 : a.localeCompare(z)));
  const dst = e.stageDefs.find((s) => s.key === "advocacy");
  const attachData = up.attach.map((r, ix) => ({ label: monthLabel(r.month), mature: r.mature && r.n >= min ? r.pct : null, maturing: (!r.mature || (up.attach[ix + 1] && !up.attach[ix + 1].mature)) && r.n >= min ? r.pct : null }));
  const asAt = date === e.b.today ? `today (${date})` : `end of ${label}`;

  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Revenue Engine" title="Case pipeline" description="Paid stages from sale to submission and decision: what is open, what is past its target, what each stage is waiting on and how decisions are going — by stage and by ICB area." />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <PeriodControls grains={["month"]} grain="month" end={m} months={choices} />
        <SourceChip {...crm} />
      </div>
      <p className="-mt-2 text-xs text-muted-foreground">Open stages as at {asAt}; flows (sold, submitted, decided) over {flowLabel}.</p>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          { l: "Open stages", v: open.toLocaleString("en-GB"), s: `as at ${asAt}` },
          { l: "Past target", v: fmt(open ? Math.round((1000 * overdue) / open) / 10 : null, "pct"), s: `${overdue.toLocaleString("en-GB")} stages · alert above ${limit}%`, tone: overdueTone(open ? (100 * overdue) / open : null, limit) },
          { l: "Awaiting decision", v: awaiting.toLocaleString("en-GB"), s: "submitted, not yet decided" },
          { l: `${dst?.name ?? "Advocacy"} past target`, v: fmt(pipe.find((p) => p.stage === dst?.key)?.overduePct ?? null, "pct"), s: `target ${dst?.targetDays ?? "—"} days from sale`, tone: overdueTone(pipe.find((p) => p.stage === dst?.key)?.overduePct ?? null, limit) },
        ].map((k) => (
          <Card key={k.l} className="p-3"><p className="text-xs font-medium text-muted-foreground">{k.l}</p><p className={cn("mt-1 text-[22px] leading-tight font-semibold tracking-tight tabular", k.tone)}>{k.v}</p><p className="mt-1 text-[11.5px] text-muted-foreground">{k.s}</p></Card>
        ))}
      </div>

      <Card>
        <CardHeader><CardTitle className="flex items-center gap-1.5">By stage <MetricInfo p={eprov("open_stages", `as at ${asAt}; flows ${flowLabel}`, syn)} /></CardTitle><span className="text-xs text-muted-foreground">Past target: open longer than the stage&apos;s target days from sale</span></CardHeader>
        <div className="overflow-x-auto">
          <table className="w-full text-[12.5px] whitespace-nowrap tabular">
            <thead className="border-b text-[11px] text-muted-foreground">
              <tr><th className={thL}>Stage</th><th className={th}>Target</th><th className={th}>Open</th><th className={th}>Past target</th><th className="px-2 py-1.5 text-left font-medium">Waiting on</th><th className={th}>Awaiting decision</th><th className={th}>Sold</th><th className={th}>Submitted</th><th className={th}>Median days to submit</th><th className={th}>Decisions</th><th className={th}>Success</th><th className="px-4 py-1.5 text-right font-medium">Withdrawn</th></tr>
            </thead>
            <tbody className="divide-y">
              {pipe.map((p) => (
                <tr key={p.stage}>
                  <td className={cn(tdL, "font-medium")}>{p.name}</td>
                  <td className={cn(td, "text-muted-foreground")}>{p.targetDays} d</td>
                  <td className={td}>{p.open.toLocaleString("en-GB")}</td>
                  <td className={cn(td, overdueTone(p.overduePct, limit))}>{p.overdue.toLocaleString("en-GB")}<span className="ml-1 text-[10.5px]">{fmt(p.overduePct, "pct")}</span></td>
                  <td className="px-2 py-1.5">
                    <div className="flex flex-wrap gap-1">
                      {Object.entries(p.waiting).sort((a, z) => z[1] - a[1]).map(([k, n]) => <span key={k} className="rounded bg-muted px-1.5 py-px text-[11px]">{words(k)} <b className="tabular">{n}</b></span>)}
                    </div>
                  </td>
                  <td className={td}>{p.awaitingDecision.toLocaleString("en-GB")}</td>
                  <td className={td}>{p.sold}</td>
                  <td className={td}>{p.submitted}</td>
                  <td className={cn(td, p.medianDaysToSubmit !== null && p.medianDaysToSubmit > p.targetDays && "text-[var(--status-off-ink)]")}>{fmt(p.medianDaysToSubmit, "days")}</td>
                  <td className={td}>{p.decided}</td>
                  <td className={td}><Rate value={p.decided >= min ? p.successPct : null} n={p.decided} min={min} /></td>
                  <td className="px-4 py-1.5 text-right">{p.withdrawn}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="border-t px-4 py-2 text-xs text-muted-foreground">Waiting reasons for open stages: {reasons.map(words).join(", ") || "none recorded"}. Success: eligible, partially eligible or refunded, of decisions (withdrawals excluded), shown when at least {min} decisions.</p>
      </Card>

      <Card>
        <CardHeader><CardTitle className="flex items-center gap-1.5">By ICB area <MetricInfo p={eprov("region", `as at ${asAt}; flows ${flowLabel}`, syn)} /></CardTitle><span className="text-xs text-muted-foreground">Sorted by share of open stages past target</span></CardHeader>
        <div className="overflow-x-auto">
          <table className="w-full text-[12.5px] whitespace-nowrap tabular">
            <thead className="border-b text-[11px] text-muted-foreground">
              <tr><th className={thL}>ICB area</th><th className={th}>Open</th><th className={th}>Past target</th><th className={th}>Awaiting decision</th><th className={th}>{dst?.name ?? "DST"}: open</th><th className={th}>past target</th><th className={th}>median days to DST</th><th className={th}>Decisions</th><th className="px-4 py-1.5 text-right font-medium">Success</th></tr>
            </thead>
            <tbody className="divide-y">
              {regions.map((r) => (
                <tr key={r.region}>
                  <td className={cn(tdL, "font-medium")}>{r.region}</td>
                  <td className={td}>{r.open}</td>
                  <td className={cn(td, overdueTone(r.overduePct, limit))}>{r.overdue}<span className="ml-1 text-[10.5px]">{fmt(r.overduePct, "pct")}</span></td>
                  <td className={td}>{r.awaitingDecision}</td>
                  <td className={td}>{r.dstOpen}</td>
                  <td className={cn(td, overdueTone(r.dstOverduePct, limit))}>{r.dstOverdue}<span className="ml-1 text-[10.5px]">{fmt(r.dstOverduePct, "pct")}</span></td>
                  <td className={cn(td, r.dstMedianDays !== null && dst && r.dstMedianDays > dst.targetDays && "text-[var(--status-off-ink)]")}>{r.dstSubmitted ? fmt(r.dstMedianDays, "days") : "—"}<span className="ml-1 text-[10.5px] text-muted-foreground">n={r.dstSubmitted}</span></td>
                  <td className={td}>{r.decided}</td>
                  <td className="px-4 py-1.5 text-right"><Rate value={r.decided >= min ? r.successPct : null} n={r.decided} min={min} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card>
        <CardHeader><CardTitle className="flex items-center gap-1.5">Ageing of open stages <MetricInfo p={eprov("ageing", `as at ${asAt}`, syn)} /></CardTitle><span className="text-xs text-muted-foreground">Days since sale · shaded bands are past the stage&apos;s target</span></CardHeader>
        <div className="overflow-x-auto">
          <table className="w-full text-[12.5px] whitespace-nowrap tabular">
            <thead className="border-b text-[11px] text-muted-foreground"><tr><th className={thL}>Stage</th><th className={th}>Open</th>{AGE_BANDS.map((b) => <th key={b.key} className={th}>{b.label}</th>)}<th className="px-4 py-1.5 text-right font-medium">Median age</th></tr></thead>
            <tbody className="divide-y">
              {ages.map((a) => (
                <tr key={a.stage}>
                  <td className={cn(tdL, "font-medium")}>{a.name}<span className="ml-1 text-[10.5px] font-normal text-muted-foreground">target {a.targetDays} d</span></td>
                  <td className={td}>{a.open}</td>
                  {a.bands.map((b) => <td key={b.key} className={cn(td, b.pastTarget && b.n > 0 && "bg-[var(--status-risk-bg)] text-[var(--status-risk-ink)]", b.n === 0 && "text-muted-foreground")}>{b.n || "·"}</td>)}
                  <td className="px-4 py-1.5 text-right">{fmt(a.medianAge, "days")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-1.5">{e.stageName(up.base)} → {e.stageName(up.next)} attach <MetricInfo p={eprov("attach", `cohorts ${monthLabel(months12[0])}–${monthLabel(m)}`, syn)} /></CardTitle><span className="text-xs text-muted-foreground">By month sold · within {up.within} days · dashed: maturing</span></CardHeader>
          <CardContent>
            <TimeSeries unit="pct" height={220} data={attachData} series={[{ key: "mature", label: "Attach rate" }, { key: "maturing", label: "Attach rate (maturing)", dashed: true, color: "var(--chart-muted)" }]} />
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-[11.5px] whitespace-nowrap tabular">
                <tbody>
                  <tr className="text-muted-foreground">{up.attach.slice(-6).map((r) => <td key={r.month} className="px-1 text-center">{monthLabel(r.month)}</td>)}</tr>
                  <tr>{up.attach.slice(-6).map((r) => <td key={r.month} className="px-1 text-center">{r.mature ? <Rate value={r.n >= min ? r.pct : null} n={r.n} min={min} /> : <Maturing />}</td>)}</tr>
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-1.5">Follow-on after a decision <MetricInfo p={eprov("follow_on", flowLabel, syn)} /></CardTitle><span className="text-xs text-muted-foreground">Decisions {flowLabel} vs the 3 months before</span></CardHeader>
          <div className="overflow-x-auto">
            <table className="w-full text-[12.5px] whitespace-nowrap tabular">
              <thead className="border-b text-[11px] text-muted-foreground"><tr><th className={thL}>After</th><th className={th}>{flowLabel}</th><th className="px-4 py-1.5 text-right font-medium">3 months before</th></tr></thead>
              <tbody className="divide-y">
                {up.follows.map((f) => {
                  const now = followOnRate(stages, f.from, f.outcome, f.to, from, m), before = followOnRate(stages, f.from, f.outcome, f.to, addMonthsIso(from, -3), addMonthsIso(from, -1));
                  return (
                    <tr key={f.to}>
                      <td className={tdL}><p className="font-medium">{e.stageName(f.from)} {f.outcome}</p><p className="text-[11px] text-muted-foreground">→ bought {e.stageName(f.to)}</p></td>
                      <td className={td}><Rate value={now.n >= min ? now.pct : null} n={now.n} min={min} /></td>
                      <td className="px-4 py-1.5 text-right"><Rate value={before.n >= min ? before.pct : null} n={before.n} min={min} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="border-t px-4 py-2 text-xs text-muted-foreground">Decisions late in the window may not have had time to lead to a follow-on sale yet.</p>
        </Card>
      </div>
      <InvestigationsPanel slug={slug} items={invs} agents="Delivery · Outcomes agents" />
    </div>
  );
}
