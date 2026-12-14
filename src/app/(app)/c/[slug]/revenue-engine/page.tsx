import type { Metadata } from "next";
import Link from "next/link";
import { engineMonth, lineLabel, feeIncomeSeries, financeLines, funnelCohorts, headlineKpis, lastMatureCohort, loadEngine, sourceLabel } from "@/lib/data/revenue-engine";
import { openInvestigations, type SearchParams } from "@/lib/data/intelligence";
import { addMonthsIso, orderIntake } from "@/lib/metrics/claims";
import { monthLabel } from "@/lib/metrics/intelligence";
import { monthsBetween } from "@/lib/metrics/revenue";
import { PageHeader } from "@/components/os/page";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PeriodControls } from "@/components/intelligence/controls";
import { TimeSeries } from "@/components/intelligence/charts";
import { InvestigationsPanel } from "@/components/intelligence/panels";
import { EngineKpi, Maturing, PALETTE, SourceChip, Signed, th, thL, td, tdL, unitOf } from "@/components/intelligence/engine";
import { CALC_DEF, eprov } from "@/components/intelligence/engine-definitions";
import { MetricInfo } from "@/components/intelligence/provenance";
import { fmt } from "@/components/intelligence/format";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Revenue Engine" };

const STEPS = [
  { key: "enquiries", label: "Enquiries", pct: null },
  { key: "assessed", label: "Assessed (free assessment)", pct: "assessedPct" },
  { key: "qualified", label: "Qualified (strong or good case)", pct: "qualifiedPct" },
  { key: "proposals", label: "Proposal sent", pct: null },
  { key: "signed", label: "Signed a paid stage", pct: "signedPct" },
] as const;

export default async function RevenueEngineOverview({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SearchParams> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const e = await loadEngine(slug);
  const { m, prior, choices, snap, label, priorLabel } = engineMonth(e, sp);
  const syn = e.synthetic;
  const kpis = await headlineKpis(e, m, prior);
  const cohorts = funnelCohorts(e, [...prior, m], snap.today);
  const pctOf = (n: number, d: number) => (d ? Math.round((1000 * n) / d) / 10 : null);
  // stage counts are averaged over the prior cohorts that are mature, so a still-filling month never drags the comparison down
  const priorMature = cohorts.slice(0, 3).filter((c) => c.mature);
  const priorAvg = (k: (typeof STEPS)[number]["key"]) => { const set = k === "enquiries" ? cohorts.slice(0, 3) : priorMature; return set.length ? Math.round(set.reduce((a, c) => a + c[k], 0) / set.length) : null; };
  const matureM = lastMatureCohort(m, snap.today, e.windowDays);

  const trendMonths = monthsBetween(e.months[Math.max(0, e.months.indexOf(m) - 17)], m);
  const trend = funnelCohorts(e, trendMonths, snap.today);
  const trendData = trend.map((r, ix) => ({
    label: monthLabel(r.month),
    qualified: r.qualifiedPct,
    mature: r.mature ? r.signedPct : null,
    maturing: !r.mature || (trend[ix + 1] && !trend[ix + 1].mature) ? r.signedPct : null,
  }));

  const im = monthsBetween(addMonthsIso(m, -11), m);
  const intake = orderIntake(e.stages.filter((s) => s.sold_at <= snap.today), im);
  const lines = financeLines(snap);
  const fees = feeIncomeSeries(snap, im);
  const invs = await openInvestigations(["marketing", "sales", "delivery", "clients"]);
  const ga4 = sourceLabel(e.sources, "ga4", "Google Analytics 4"), crm = sourceLabel(e.sources, "zoho_crm", "CRM"), fin = sourceLabel(e.sources, "finance", "Finance system"), ads = sourceLabel(e.sources, "google_ads", "Media spend");

  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Revenue Engine" title="Revenue Engine" description="The engine end to end: where families find us, how enquiries become signed stages, how cases move through the NHS process and what that earns — from GA4, the CRM, case management and the finance system." />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <PeriodControls grains={["month"]} grain="month" end={m} months={choices} />
        <div className="flex flex-wrap gap-1.5">
          <SourceChip {...ga4} /><SourceChip {...ads} /><SourceChip {...crm} /><SourceChip {...fin} />
        </div>
      </div>
      <p className="-mt-2 text-xs text-muted-foreground">{label} (last closed month) against the average of {priorLabel}. Targets and status from the KPI definitions.</p>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {kpis.map((k) => (
          <EngineKpi key={k.key} label={k.name} value={k.actual} unit={unitOf(k.unit)} prior={k.priorAvg} target={k.target} direction={k.direction} status={k.status}
            provenance={eprov(CALC_DEF[k.calc] ?? "enquiries", k.calc === "sales.enquiry_to_signed" ? `cohort ${monthLabel(matureM, true)} (latest mature)` : label, syn, k.actual === null ? "missing" : "complete")}
            href={k.calc.startsWith("leads.") ? `${e.path}/leads?end=${m.slice(0, 7)}` : k.calc === "finance.revenue_month" ? `${e.path}/fees?end=${m.slice(0, 7)}` : k.calc.startsWith("clients.") ? `${e.path}/pipeline?end=${m.slice(0, 7)}` : undefined} />
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-1.5">Enquiry funnel by cohort <MetricInfo p={eprov("funnel", `${monthLabel(prior[0])}–${monthLabel(m)} cohorts`, syn)} /></CardTitle>
          <span className="text-xs text-muted-foreground">Enquiries received in each month, followed to today · conversion window {e.windowDays} days</span>
        </CardHeader>
        <div className="overflow-x-auto">
          <table className="w-full text-[12.5px] whitespace-nowrap tabular">
            <thead className="border-b text-[11px] text-muted-foreground">
              <tr>
                <th className={thL}>Stage</th>
                {cohorts.map((c) => <th key={c.month} className={cn(th, c.month === m && "text-foreground")}>{monthLabel(c.month)}{!c.mature && <div className="mt-0.5 font-normal"><Maturing days={c.daysObserved} of={e.windowDays} /></div>}</th>)}
                <th className={th}>Prior 3-mo avg{priorMature.length < 3 && <div className="mt-0.5 font-normal">stages: {priorMature.length ? `${priorMature.length} mature` : "none mature"}</div>}</th>
                <th className="px-4 py-1.5 text-right font-medium">{monthLabel(m)} vs prior</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {STEPS.map((s) => {
                const cur = cohorts[3];
                const avgN = priorAvg(s.key), avgBase = s.key === "enquiries" ? null : priorMature.length ? Math.round(priorMature.reduce((a, c) => a + c.enquiries, 0) / priorMature.length) : null;
                const avgPct = avgN !== null && avgBase ? pctOf(avgN, avgBase) : null;
                const curPct = pctOf(cur[s.key], cur.enquiries);
                const immature = s.key !== "enquiries" && !cur.mature;
                return (
                  <tr key={s.key}>
                    <td className={cn(tdL, "font-medium")}>{s.label}</td>
                    {cohorts.map((c) => (
                      <td key={c.month} className={cn(td, s.key !== "enquiries" && !c.mature && "text-muted-foreground italic")}>
                        {c[s.key].toLocaleString("en-GB")}
                        {s.key !== "enquiries" && <span className="ml-1 text-[10.5px] text-muted-foreground">{fmt(pctOf(c[s.key], c.enquiries), "pct")}</span>}
                      </td>
                    ))}
                    <td className={td}>{avgN === null ? "—" : avgN.toLocaleString("en-GB")}{s.key !== "enquiries" && <span className="ml-1 text-[10.5px] text-muted-foreground">{fmt(avgPct, "pct")}</span>}</td>
                    <td className="px-4 py-1.5 text-right">
                      {s.key === "enquiries" ? <Signed v={avgN ? Math.round((1000 * (cur.enquiries - avgN)) / avgN) / 10 : null} unit="pct" suffix="%" /> : immature ? <Maturing /> : <Signed v={curPct !== null && avgPct !== null ? Math.round((curPct - avgPct) * 10) / 10 : null} unit="pct" />}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="border-t px-4 py-2 text-xs text-muted-foreground">
          Percentages are shares of the cohort&apos;s enquiries. A cohort is complete once {e.windowDays} days have passed since its month ended; until then its later stages are still filling and are marked <Maturing className="align-middle" /> rather than shown as a fall. The prior average of each stage uses only mature cohorts. Latest mature cohort: {monthLabel(matureM, true)}.
          {" "}The change in enquiries is in %, the change in each stage rate in points.
        </p>
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Cohort conversion</CardTitle><span className="text-xs text-muted-foreground">Dashed: still maturing</span></CardHeader>
          <CardContent>
            <TimeSeries unit="pct" height={240} data={trendData} series={[{ key: "mature", label: "Enquiry → signed" }, { key: "maturing", label: "Enquiry → signed (maturing)", dashed: true, color: "var(--chart-muted)" }, { key: "qualified", label: "Qualified", color: "var(--chart-2)" }]} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-1.5">Order intake by stage <MetricInfo p={eprov("order_intake", `12 months to ${label}`, syn)} /></CardTitle><span className="text-xs text-muted-foreground">Fees on stages sold</span></CardHeader>
          <CardContent>
            <TimeSeries height={240} data={intake.map((r) => ({ label: monthLabel(r.month), ...Object.fromEntries(e.stageDefs.map((d) => [d.key, r.byStage[d.key] ?? 0])) }))}
              series={e.stageDefs.map((d, ix) => ({ key: d.key, label: d.name, type: "bar" as const, stack: "o", color: PALETTE[ix % PALETTE.length] }))} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-1.5">Fee income vs budget <MetricInfo p={eprov("fee_income", `12 months to ${label}`, syn)} /></CardTitle><Link href={`${e.path}/fees?end=${m.slice(0, 7)}`} className="text-xs text-brand-ink hover:underline">Fee income →</Link></CardHeader>
          <CardContent>
            <TimeSeries height={240} data={fees.map((r) => ({ ...r, label: monthLabel(String(r.month)) }))}
              series={[...lines.map((l, ix) => ({ key: l, label: lineLabel(l), type: "bar" as const, stack: "f", color: PALETTE[ix % PALETTE.length] })), { key: "budget", label: "Budget", color: "var(--foreground)", dashed: true }]} />
          </CardContent>
        </Card>
        <InvestigationsPanel slug={slug} items={invs} agents="Lead generation · Conversion · Delivery · Outcomes agents" />
      </div>
    </div>
  );
}
