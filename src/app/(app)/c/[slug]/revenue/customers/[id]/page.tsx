import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { keepParams, loadRevenueIntel, openInvestigations, withParams, type SearchParams } from "@/lib/data/intelligence";
import { addMonths, monthsBetween } from "@/lib/metrics/revenue";
import { customerHistory, MOVEMENT_LABEL, monthLabel } from "@/lib/metrics/intelligence";
import { riskScores } from "@/lib/metrics/kpis";
import { PageHeader } from "@/components/os/page";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { TimeSeries } from "@/components/intelligence/charts";
import { MetricInfo } from "@/components/intelligence/provenance";
import { prov } from "@/components/intelligence/definitions";
import { fmt, words } from "@/components/intelligence/format";
import { date } from "@/lib/format";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Customer" };

export default async function CustomerPage({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<SearchParams> }) {
  const { slug, id } = await params;
  const sp = await searchParams;
  const i = await loadRevenueIntel(slug);
  const c = i.b.customers.find((x) => x.id === decodeURIComponent(id));
  if (!c) notFound();
  const base = `${i.base}/revenue`;
  const kp = keepParams(sp);
  const months = monthsBetween(i.firstMonth, i.b.lastMonth);
  const h = customerHistory(i.b.arr, c.id, months);
  const at = (m: string) => h.products.reduce((s, p) => s + (h.series.find((x) => x.month === m)?.[p] ?? 0), 0);
  const current = at(i.b.lastMonth), yearAgo = addMonths(i.b.lastMonth, -12) >= i.firstMonth ? at(addMonths(i.b.lastMonth, -12)) : null;
  const since = h.series.find((x) => h.products.some((p) => x[p] > 0))?.month ?? null;
  const risk = riskScores(i.b).find((r) => r.customerId === c.id) ?? null;
  const usageMonths = months.slice(-12);
  const usage = usageMonths.map((m) => {
    const u = i.b.usage.filter((x) => x.customer_id === c.id && x.month === m);
    return { label: monthLabel(m), licensed: u.reduce((s, x) => s + x.licensed_users, 0), active: u.reduce((s, x) => s + x.active_users, 0) };
  });
  const tickets = i.b.tickets.filter((t) => t.customer_id === c.id).sort((a, b) => b.opened_at.localeCompare(a.opened_at));
  const deals = i.b.deals.filter((d) => d.customer_id === c.id && !d.closed);
  const invs = (await openInvestigations(["revenue", "retention", "commercial"])).filter((v) => v.title.includes(c.name) || (v.summary ?? "").includes(c.name));
  const comps = risk ? [
    { k: "Usage decline", v: risk.components.usageDecline, max: 40, why: risk.signals.usageChangePct === null ? "No usage baseline" : `Active users ${risk.signals.activeUsersNow} vs ${risk.signals.activeUsersBefore} (3–5 months earlier): ${fmt(risk.signals.usageChangePct, "pct", { signed: true })}` },
    { k: "Severe ticket trend", v: risk.components.ticketTrend, max: 30, why: `P1/P2 tickets: ${risk.signals.severeTicketsRecent} in the last 90 days vs ${risk.signals.severeTicketsPrior} in the 90 before` },
    { k: "Service quality", v: risk.components.serviceQuality, max: 15, why: `${risk.signals.escalations} escalations, ${risk.signals.lowCsat} low CSAT (≤2) in 90 days` },
    { k: "Renewal proximity", v: risk.components.renewalProximity, max: 15, why: risk.daysToRenewal === null ? "Renewal date not recorded" : risk.daysToRenewal < 0 ? "Renewal date has passed" : `${risk.daysToRenewal} days to renewal` },
  ] : [];
  const high = risk && risk.score >= i.b.thresholds.renewalRiskScore;
  return (
    <div className="space-y-4">
      <PageHeader eyebrow={<Link href={withParams(`${base}/customers`, kp)} className="hover:underline">← Customers</Link>} title={c.name} description={`${i.segmentName(c.segment)} · ${c.region ?? "—"} · account owner ${i.personName(c.account_owner_id)} · CSM ${i.personName(c.csm_id)}${c.synthetic ? " · synthetic record" : ""}`} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {[
          ["Current ARR", fmt(current, "pence", { precise: true })],
          ["12 months ago", yearAgo === null ? "Not reported" : fmt(yearAgo, "pence", { precise: true })],
          ["Change", yearAgo ? fmt(((current - yearAgo) / yearAgo) * 100, "pct", { signed: true }) : "—"],
          ["Customer since", since ? (since === i.firstMonth ? `≤ ${monthLabel(since, true)}` : monthLabel(since, true)) : "—"],
          ["Renewal", c.renewal_date ? `${date(c.renewal_date)}${risk?.daysToRenewal !== null && risk?.daysToRenewal !== undefined && risk.daysToRenewal >= 0 ? ` (${risk.daysToRenewal}d)` : ""}` : "Not recorded"],
        ].map(([l, v]) => (
          <Card key={l} className="p-3"><p className="text-xs text-muted-foreground">{l}</p><p className="mt-1 text-[17px] font-semibold tabular">{v}</p></Card>
        ))}
      </div>
      <div className="grid gap-4 xl:grid-cols-[1.6fr_1fr]">
        <Card>
          <CardHeader><CardTitle>ARR by product</CardTitle><span className="text-xs text-muted-foreground">Month end, from billing</span></CardHeader>
          <CardContent><TimeSeries data={h.series.map((x) => ({ ...x, label: monthLabel(x.month) }))} series={h.products.map((p) => ({ key: p, label: i.productName(p), type: "area" as const, stack: "p" }))} height={240} /></CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">Renewal risk {risk && <MetricInfo p={prov("renewal_risk", `as at ${date(i.b.today)}`, i.b.synthetic)} />}</CardTitle>
            {risk && <span className={cn("rounded px-1.5 py-0.5 text-sm font-semibold tabular", high ? "bg-[var(--status-off-bg)] text-[var(--status-off-ink)]" : risk.score >= i.b.thresholds.renewalRiskScore / 2 ? "bg-[var(--status-risk-bg)] text-[var(--status-risk-ink)]" : "bg-muted")}>{risk.score} / 100</span>}
          </CardHeader>
          <CardContent className="space-y-3 text-[13px]">
            {!risk ? <p className="text-muted-foreground">Not scored: the customer holds no ARR in {monthLabel(i.b.lastMonth, true)}.</p> : comps.map((x) => (
              <div key={x.k}>
                <div className="flex justify-between"><span className="font-medium">{x.k}</span><span className="tabular">{x.v} / {x.max}</span></div>
                <div className="mt-1 h-1.5 rounded-full bg-muted"><div className="h-1.5 rounded-full bg-brand" style={{ width: `${(x.v / x.max) * 100}%` }} /></div>
                <p className="mt-0.5 text-xs text-muted-foreground">{x.why}</p>
              </div>
            ))}
            {risk && <p className="text-xs text-muted-foreground">Threshold {i.b.thresholds.renewalRiskScore}; a transparent additive score, not a prediction.</p>}
          </CardContent>
        </Card>
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Usage — last 12 months</CardTitle><span className="text-xs text-muted-foreground">All products</span></CardHeader>
          <CardContent>{usage.some((u) => u.licensed || u.active) ? <TimeSeries unit="count" height={200} data={usage} series={[{ key: "licensed", label: "Licensed users", color: "var(--chart-muted)", dashed: true }, { key: "active", label: "Active users" }]} /> : <p className="text-sm text-muted-foreground">No usage recorded.</p>}</CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Support tickets</CardTitle><span className="text-xs text-muted-foreground">{tickets.length} in the last 400 days</span></CardHeader>
          <div className="max-h-[260px] overflow-auto">
            <table className="w-full text-[12.5px] whitespace-nowrap tabular">
              <thead className="sticky top-0 border-b bg-card text-[11px] text-muted-foreground"><tr><th className="px-4 py-1.5 text-left font-medium">Opened</th><th className="px-2 text-left font-medium">Priority</th><th className="px-2 text-left font-medium">Closed</th><th className="px-2 text-right font-medium">CSAT</th><th className="px-4 text-left font-medium">Escalated</th></tr></thead>
              <tbody className="divide-y">
                {tickets.slice(0, 40).map((t) => (
                  <tr key={t.id}>
                    <td className="px-4 py-1">{date(t.opened_at)}</td>
                    <td className={cn("px-2 uppercase", (t.priority === "p1" || t.priority === "p2") && "font-medium text-[var(--status-off-ink)]")}>{t.priority}</td>
                    <td className="px-2">{t.closed_at ? date(t.closed_at) : <span className="text-[var(--status-risk-ink)]">open</span>}</td>
                    <td className={cn("px-2 text-right", t.csat !== null && t.csat <= 2 && "text-[var(--status-off-ink)]")}>{t.csat ?? "—"}</td>
                    <td className="px-4">{t.escalated ? "yes" : ""}</td>
                  </tr>
                ))}
                {!tickets.length && <tr><td colSpan={5} className="px-4 py-3 text-muted-foreground">No tickets.</td></tr>}
              </tbody>
            </table>
          </div>
        </Card>
      </div>
      <Card>
        <CardHeader><CardTitle>ARR movements</CardTitle><span className="text-xs text-muted-foreground">Classified by the reference rules; the rule applied is shown</span></CardHeader>
        <div className="max-h-[320px] overflow-auto">
          <table className="w-full text-[12.5px] whitespace-nowrap tabular">
            <thead className="sticky top-0 border-b bg-card text-[11px] text-muted-foreground"><tr><th className="px-4 py-1.5 text-left font-medium">Month</th><th className="px-2 text-left font-medium">Product</th><th className="px-2 text-left font-medium">Movement</th><th className="px-2 text-left font-medium">Rule</th><th className="px-4 text-right font-medium">Amount</th></tr></thead>
            <tbody className="divide-y">
              {[...h.movements].reverse().map((m) => (
                <tr key={`${m.month}${m.product_key}`}>
                  <td className="px-4 py-1">{monthLabel(m.month, true)}</td>
                  <td className="px-2">{i.productName(m.product_key)}</td>
                  <td className="px-2">{MOVEMENT_LABEL[m.type]}</td>
                  <td className="px-2 font-mono text-[11px] text-muted-foreground">{m.rule}</td>
                  <td className={cn("px-4 text-right", m.amount < 0 && "text-[var(--status-off-ink)]")}>{fmt(m.amount, "pence", { precise: true, signed: true })}</td>
                </tr>
              ))}
              {!h.movements.length && <tr><td colSpan={5} className="px-4 py-3 text-muted-foreground">No movements in the governed history.</td></tr>}
            </tbody>
          </table>
        </div>
      </Card>
      {(deals.length > 0 || invs.length > 0) && (
        <Card>
          <CardHeader><CardTitle>Open deals and investigations</CardTitle></CardHeader>
          <CardContent className="space-y-1.5 text-[13px]">
            {deals.map((d) => <p key={d.id}><span className="font-medium">{d.name}</span> · {words(d.kind)} · {words(d.stage)} · {fmt(d.amount_pence, "pence")}{d.close_date ? ` · closes ${date(d.close_date)}` : ""}</p>)}
            {invs.map((v) => <p key={v.id}><Link href={`/c/${slug}/agents/investigations/${v.id}`} className="font-medium hover:underline">{v.title}</Link> <span className="text-xs text-muted-foreground">{words(v.status)}</span></p>)}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
