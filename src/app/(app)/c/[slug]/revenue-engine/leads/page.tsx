import type { Metadata } from "next";
import { engineMonth, loadEngine, sourceLabel } from "@/lib/data/revenue-engine";
import type { SearchParams } from "@/lib/data/intelligence";
import { channelPerformance, daysBetween, addMonthsIso, landingPages, type EnquiryRow, type SpendRow, type WebRow } from "@/lib/metrics/claims";
import { enquiriesAsOf } from "@/lib/metrics/claims-kpis";
import { monthLabel } from "@/lib/metrics/intelligence";
import { monthsBetween } from "@/lib/metrics/revenue";
import { PageHeader } from "@/components/os/page";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PeriodControls } from "@/components/intelligence/controls";
import { TimeSeries } from "@/components/intelligence/charts";
import { Maturing, PALETTE, Signed, SourceChip, th, thL, td, tdL } from "@/components/intelligence/engine";
import { eprov } from "@/components/intelligence/engine-definitions";
import { MetricInfo } from "@/components/intelligence/provenance";
import { fmt } from "@/components/intelligence/format";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Lead generation" };

/** channelPerformance over every channel together (the same function, one group). */
const allChannels = (web: WebRow[], spend: SpendRow[], es: EnquiryRow[], from: string, to: string) =>
  channelPerformance(web.map((w) => ({ ...w, channel: "all" })), spend.map((s) => ({ ...s, channel: "all" })), es.map((x) => ({ ...x, channel: "all" })), from, to)[0] ?? null;

export default async function LeadGeneration({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SearchParams> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const e = await loadEngine(slug);
  const { m, prior, choices, snap, label, priorLabel } = engineMonth(e, sp);
  const syn = e.synthetic;
  const web = snap.claims.web, spend = snap.claims.spend, es = enquiriesAsOf(snap);
  const ga4 = sourceLabel(e.sources, "ga4", "Google Analytics 4"), ads = sourceLabel(e.sources, "google_ads", "Media spend"), crm = sourceLabel(e.sources, "zoho_crm", "CRM");
  const mature = daysBetween(addMonthsIso(m, 1), snap.today) >= e.windowDays;

  const now = channelPerformance(web, spend, es, m, m);
  const before = new Map(channelPerformance(web, spend, es, prior[0], prior[2]).map((c) => [c.channel, c]));
  const order = e.engine.channels.map((c) => c.key);
  now.sort((a, z) => (order.indexOf(a.channel) < 0 ? 99 : order.indexOf(a.channel)) - (order.indexOf(z.channel) < 0 ? 99 : order.indexOf(z.channel)));
  const total = allChannels(web, spend, es, m, m), totalBefore = allChannels(web, spend, es, prior[0], prior[2]);
  const perMonth = (v: number | null) => (v === null ? null : Math.round(v / 3));

  const pages = landingPages(web, m, m, prior[0], prior[2]);
  const trendMonths = monthsBetween(e.months[Math.max(0, e.months.indexOf(m) - 17)], m);
  const topPages = [...new Set(pages.filter((p) => p.sessions > 0).sort((a, z) => z.sessions - a.sessions).slice(0, 5).map((p) => p.page))];
  const pageTrend = trendMonths.map((mo) => {
    const lp = new Map(landingPages(web, mo, mo, mo, mo).map((p) => [p.page, p.formRatePct]));
    return { label: monthLabel(mo), ...Object.fromEntries(topPages.map((p) => [p, lp.get(p) ?? null])) };
  });
  const monthly = trendMonths.map((mo) => ({ mo, all: allChannels(web, spend, es, mo, mo), ch: new Map(channelPerformance(web, spend, es, mo, mo).map((c) => [c.channel, c])) }));
  const paid = e.engine.channels.filter((c) => c.paid);
  const webChannels = order.filter((k) => web.some((w) => w.channel === k));

  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Revenue Engine" title="Lead generation" description="Where families find us and what each channel costs: GA4 traffic and enquiry-form events, media spend, and the enquiries, qualified cases and sales the CRM records for each channel." />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <PeriodControls grains={["month"]} grain="month" end={m} months={choices} />
        <div className="flex flex-wrap gap-1.5"><SourceChip {...ga4} /><SourceChip {...ads} /><SourceChip {...crm} /></div>
      </div>
      <p className="-mt-2 text-xs text-muted-foreground">{label} against {priorLabel}. Traffic from {ga4.label}; qualified and signed rates follow each enquiry cohort, so {mature ? "they are complete for this month" : `this month's cohort is still converting (window ${e.windowDays} days)`}.</p>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-1.5">By channel — {label} <MetricInfo p={eprov("cost_per_enquiry", label, syn)} /></CardTitle>
          <SourceChip {...ga4} />
        </CardHeader>
        <div className="overflow-x-auto">
          <table className="w-full text-[12.5px] whitespace-nowrap tabular">
            <thead className="border-b text-[11px] text-muted-foreground">
              <tr>
                <th className={thL}>Channel</th><th className={th}>Sessions</th><th className={th}>Engaged</th><th className={th}>Form rate</th><th className={th}>Enquiries</th>
                <th className={th}>Qualified</th><th className={th}>Signed {!mature && <Maturing />}</th><th className={th}>Spend</th><th className={th}>Cost / enquiry</th><th className={th}>vs prior</th><th className="px-4 py-1.5 text-right font-medium">Cost / sale</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {[...now, ...(total ? [{ ...total, channel: "__total" }] : [])].map((c) => {
                const p = c.channel === "__total" ? totalBefore : before.get(c.channel);
                const cpeChange = c.costPerEnquiryPence !== null && p?.costPerEnquiryPence ? Math.round((1000 * (c.costPerEnquiryPence - p.costPerEnquiryPence)) / p.costPerEnquiryPence) / 10 : null;
                const isTotal = c.channel === "__total";
                const def = e.engine.channels.find((x) => x.key === c.channel);
                return (
                  <tr key={c.channel} className={cn(isTotal && "border-t-2 bg-muted/40 font-medium")}>
                    <td className={tdL}>
                      <p className="font-medium">{isTotal ? "All channels" : e.channelName(c.channel)}</p>
                      {!isTotal && <p className="text-[10.5px] text-muted-foreground">{def?.ga4Channels.length ? `GA4: ${def.ga4Channels.join(", ")}` : "No GA4 channel"}{def?.paid ? " · paid" : ""}</p>}
                    </td>
                    <td className={td}>{c.sessions ? c.sessions.toLocaleString("en-GB") : "—"}</td>
                    <td className={td}>{fmt(c.engagedPct, "pct")}</td>
                    <td className={td}>
                      {fmt(c.formRatePct, "pct", { decimals: 2 })}
                      {p?.formRatePct != null && c.formRatePct !== null && <span className="ml-1 text-[10.5px]"><Signed v={Math.round((c.formRatePct - p.formRatePct) * 100) / 100} unit="pct" /></span>}
                    </td>
                    <td className={td}>{c.enquiries.toLocaleString("en-GB")}<span className="ml-1 text-[10.5px] text-muted-foreground">{p ? `${perMonth(p.enquiries)}/mo prior` : ""}</span></td>
                    <td className={td}>{fmt(c.qualifiedPct, "pct")}</td>
                    <td className={cn(td, !mature && "text-muted-foreground italic")}>{fmt(c.signedPct, "pct")}</td>
                    <td className={td}>{fmt(c.spendPence, "pence")}</td>
                    <td className={td}>{fmt(c.costPerEnquiryPence, "pence", { precise: true })}</td>
                    <td className={td}><Signed v={cpeChange} unit="pct" suffix="%" invert /></td>
                    <td className={cn("px-4 py-1.5 text-right", !mature && "text-muted-foreground italic")}>{fmt(c.costPerSalePence, "pence", { precise: true })}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="border-t px-4 py-2 text-xs text-muted-foreground">Form rate: GA4 enquiry-form events ÷ sessions (change in points vs {priorLabel}). Cost per enquiry change vs {priorLabel}; higher is worse. Channels without recorded spend have no cost. {!mature && "Signed rate and cost per sale are for a cohort still converting and will improve; they are not a fall."}</p>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-1.5">Landing pages — {label} vs {priorLabel} <MetricInfo p={eprov("form_rate", `${label} vs ${priorLabel}`, syn)} /></CardTitle>
          <SourceChip {...ga4} />
        </CardHeader>
        <div className="overflow-x-auto">
          <table className="w-full text-[12.5px] whitespace-nowrap tabular">
            <thead className="border-b text-[11px] text-muted-foreground">
              <tr><th className={thL}>Landing page</th><th className={th}>Sessions / mo</th><th className={th}>Prior / mo</th><th className={th}>Form rate</th><th className={th}>Prior</th><th className={th}>Change</th><th className="px-4 py-1.5 text-right font-medium">Forms / mo change</th></tr>
            </thead>
            <tbody className="divide-y">
              {pages.map((p) => (
                <tr key={p.page} className={cn(p.rateChangePts !== null && p.rateChangePts <= -1 && "bg-[var(--status-off-bg)]")}>
                  <td className={cn(tdL, "font-mono text-[12px]")}>{p.page}</td>
                  <td className={td}>{p.sessionsPerMonth.toLocaleString("en-GB")}</td>
                  <td className={cn(td, "text-muted-foreground")}>{p.priorSessionsPerMonth.toLocaleString("en-GB")}</td>
                  <td className={td}>{fmt(p.formRatePct, "pct", { decimals: 2 })}</td>
                  <td className={cn(td, "text-muted-foreground")}>{fmt(p.priorFormRatePct, "pct", { decimals: 2 })}</td>
                  <td className={td}><Signed v={p.rateChangePts} unit="pct" /></td>
                  <td className="px-4 py-1.5 text-right"><Signed v={p.formsPerMonthChange} unit="count" /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="border-t px-4 py-2 text-xs text-muted-foreground">Sorted by the change in enquiry forms per month. Rows whose form rate fell by a point or more are shaded. The trend below shows when each page&apos;s rate moved.</p>
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Form rate by landing page</CardTitle><span className="text-xs text-muted-foreground">Top {topPages.length} pages by sessions · monthly</span></CardHeader>
          <CardContent><TimeSeries unit="pct" height={240} data={pageTrend} series={topPages.map((p, ix) => ({ key: p, label: p, color: PALETTE[ix % PALETTE.length] }))} /></CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Enquiries by channel</CardTitle><span className="text-xs text-muted-foreground">CRM · monthly</span></CardHeader>
          <CardContent><TimeSeries unit="count" height={240} data={monthly.map((r) => ({ label: monthLabel(r.mo), ...Object.fromEntries(order.map((k) => [k, r.ch.get(k)?.enquiries ?? 0])) }))} series={order.map((k, ix) => ({ key: k, label: e.channelName(k), type: "bar" as const, stack: "c", color: PALETTE[ix % PALETTE.length] }))} /></CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Sessions by channel</CardTitle><SourceChip {...ga4} /></CardHeader>
          <CardContent><TimeSeries unit="count" height={240} data={monthly.map((r) => ({ label: monthLabel(r.mo), ...Object.fromEntries(webChannels.map((k) => [k, r.ch.get(k)?.sessions ?? 0])) }))} series={webChannels.map((k) => ({ key: k, label: e.channelName(k), type: "bar" as const, stack: "s", color: PALETTE[order.indexOf(k) % PALETTE.length] }))} /></CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-1.5">Enquiry-form rate by channel <MetricInfo p={eprov("form_rate", `18 months to ${label}`, syn)} /></CardTitle><SourceChip {...ga4} /></CardHeader>
          <CardContent><TimeSeries unit="pct" height={240} data={monthly.map((r) => ({ label: monthLabel(r.mo), all: r.all?.formRatePct ?? null, ...Object.fromEntries(webChannels.map((k) => [k, r.ch.get(k)?.formRatePct ?? null])) }))} series={[{ key: "all", label: "All channels", color: "var(--foreground)", dashed: true }, ...webChannels.map((k) => ({ key: k, label: e.channelName(k), color: PALETTE[order.indexOf(k) % PALETTE.length] }))]} /></CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-1.5">Qualified share of enquiries by channel <MetricInfo p={eprov("funnel", `18 months to ${label}`, syn)} /></CardTitle><SourceChip {...crm} /></CardHeader>
          <CardContent><TimeSeries unit="pct" height={240} data={monthly.map((r) => ({ label: monthLabel(r.mo), all: r.all?.qualifiedPct ?? null, ...Object.fromEntries(order.map((k) => [k, r.ch.get(k)?.qualifiedPct ?? null])) }))} series={[{ key: "all", label: "All channels", color: "var(--foreground)", dashed: true }, ...order.map((k, ix) => ({ key: k, label: e.channelName(k), color: PALETTE[ix % PALETTE.length] }))]} /></CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-1.5">Cost per enquiry — paid channels <MetricInfo p={eprov("cost_per_enquiry", `18 months to ${label}`, syn)} /></CardTitle><SourceChip {...ads} /></CardHeader>
          <CardContent><TimeSeries height={240} data={monthly.map((r) => ({ label: monthLabel(r.mo), all: r.all?.costPerEnquiryPence ?? null, ...Object.fromEntries(paid.map((c) => [c.key, r.ch.get(c.key)?.costPerEnquiryPence ?? null])) }))} series={[{ key: "all", label: "All channels", color: "var(--foreground)", dashed: true }, ...paid.map((c, ix) => ({ key: c.key, label: c.name, color: PALETTE[ix % PALETTE.length] }))]} /></CardContent>
        </Card>
      </div>
    </div>
  );
}
