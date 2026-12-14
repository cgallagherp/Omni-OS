import type { Metadata } from "next";
import Link from "next/link";
import { CheckCircle2, XCircle } from "lucide-react";
import { keepParams, loadRevenueIntel, revenueFilters, revenueGroup, str, viewPeriod, withParams, type SearchParams } from "@/lib/data/intelligence";
import { bridge, MOVEMENT_TYPES, type MovementType } from "@/lib/metrics/revenue";
import { bridgeByGroup, bridgeView, clampPeriod, MOVEMENT_LABEL, movementCustomers, ORGANIC_TYPES, periodsBack, type BridgeView } from "@/lib/metrics/intelligence";
import { PageHeader } from "@/components/os/page";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ChartOrTable, ExportButton, FilterBar, ParamSelect, PeriodControls } from "@/components/intelligence/controls";
import { Waterfall, type WaterfallStep } from "@/components/intelligence/charts";
import { MetricInfo } from "@/components/intelligence/provenance";
import { DataStatusBadge } from "@/components/intelligence/status";
import { prov } from "@/components/intelligence/definitions";
import { fmt } from "@/components/intelligence/format";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "ARR bridge" };

const GROUPS = [{ value: "product", label: "Product" }, { value: "segment", label: "Segment" }, { value: "region", label: "Region" }];

export default async function BridgePage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SearchParams> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const i = await loadRevenueIntel(slug);
  const { grain, end, period, ends } = viewPeriod(sp, i.arrMonths, "quarter");
  const f = revenueFilters(i, sp);
  const base = `${i.base}/revenue`;
  const kp = keepParams(sp);
  const group = GROUPS.some((g) => g.value === str(sp.group)) ? str(sp.group)! : "product";
  const drillRaw = str(sp.drill);
  const drill = drillRaw && (MOVEMENT_TYPES as readonly string[]).includes(drillRaw) ? (drillRaw as MovementType) : null;
  const br = bridgeView(bridge(f.rows, period.from, period.to));
  const href = (extra: Record<string, string | null>) => withParams(`${base}/bridge`, kp, { group: str(sp.group), ...extra });
  const steps: WaterfallStep[] = [
    { key: "open", label: "Opening ARR", amount: br.opening, kind: "total" },
    ...ORGANIC_TYPES.map((t) => ({ key: t, label: MOVEMENT_LABEL[t], amount: br.byType[t], kind: (br.byType[t] >= 0 ? "up" : "down") as WaterfallStep["kind"], href: `${href({ drill: t })}#drill` })),
    { key: "acquired", label: "Acquired ARR", amount: br.byType.acquired, kind: "up", href: `${href({ drill: "acquired" })}#drill`, note: "Inorganic — excluded from organic growth and retention" },
    { key: "disposed", label: "Disposed ARR", amount: br.byType.disposed, kind: "down", href: `${href({ drill: "disposed" })}#drill`, note: "Inorganic" },
    ...(br.unclassified ? [{ key: "unclassified", label: "Unclassified", amount: br.unclassified, kind: "unclassified" as const, href: `${href({ drill: "unclassified" })}#drill`, note: "Awaiting a valid reason code in billing" }] : []),
    { key: "close", label: "Closing ARR", amount: br.closing, kind: "total" },
  ];
  const histGrain = grain === "ltm" || grain === "year" ? (grain === "year" ? "year" : "month") : grain;
  const history = periodsBack(histGrain, end, histGrain === "year" ? 3 : 12)
    .map((p) => clampPeriod(p, i.firstMonth)).filter((p): p is NonNullable<typeof p> => !!p)
    .map((p) => ({ p, b: bridgeView(bridge(f.rows, p.from, p.to)) }));
  const g = revenueGroup(i, group);
  const byGroup = bridgeByGroup(f.rows, period.from, period.to, g.key);
  const drillRows = drill ? movementCustomers(f.rows, period.from, period.to, drill) : null;
  const status = br.reconciles ? (br.unclassified ? "incomplete" : "reconciled") : "unreconciled";
  const pctOf = (v: number) => (br.opening ? (v / br.opening) * 100 : null);
  const cust = new Map(i.b.customers.map((c) => [c.id, c]));
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Revenue Intelligence" title="ARR bridge" description="Opening ARR + new + expansion − contraction − churn + reactivation + acquired − disposed ± unclassified = closing ARR. Every bar opens the customers behind it." />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <PeriodControls grains={["month", "quarter", "year", "ltm"]} grain={grain} end={end} months={ends} />
        <FilterBar dims={f.dims} active={f.chips} />
      </div>

      <div className="grid gap-4 xl:grid-cols-[3fr_1fr]">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">{period.label} <MetricInfo p={prov("arr_bridge", period.label, i.b.synthetic, status)} /></CardTitle>
            <div className="flex items-center gap-2">
              <DataStatusBadge status={status} synthetic={i.b.synthetic} />
              <ExportButton href={withParams(`${base}/export`, kp, { dataset: "movements" })} label="Export movements" />
            </div>
          </CardHeader>
          <CardContent>
            <ChartOrTable
              chart={<Waterfall steps={steps} height={320} />}
              table={
                <table className="w-full text-[13px] tabular">
                  <tbody className="divide-y">
                    {steps.map((s) => (
                      <tr key={s.key} className={cn(s.kind === "total" && "font-semibold")}>
                        <td className="py-1.5">{s.href ? <Link href={s.href} className="hover:underline">{s.label}</Link> : s.label}</td>
                        <td className="py-1.5 text-right">{fmt(s.amount, "pence", { precise: true, signed: s.kind !== "total" })}</td>
                        <td className="w-20 py-1.5 text-right text-muted-foreground">{s.kind === "total" ? "" : fmt(pctOf(s.amount), "pct", { signed: true })}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              }
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Reconciliation</CardTitle></CardHeader>
          <CardContent className="space-y-3 text-[13px]">
            <dl className="grid grid-cols-[1fr_auto] gap-y-1 tabular">
              <dt className="text-muted-foreground">Opening ARR</dt><dd>{fmt(br.opening, "pence", { precise: true })}</dd>
              <dt className="text-muted-foreground">Organic movements</dt><dd>{fmt(br.organic, "pence", { precise: true, signed: true })}</dd>
              <dt className="text-muted-foreground">Acquired / disposed</dt><dd>{fmt(br.inorganic, "pence", { precise: true, signed: true })}</dd>
              <dt className="text-muted-foreground">Unclassified</dt><dd>{fmt(br.unclassified, "pence", { precise: true, signed: true })}</dd>
              <dt className="border-t pt-1 font-medium">Opening + movements</dt><dd className="border-t pt-1">{fmt(br.computed, "pence", { precise: true })}</dd>
              <dt className="font-medium">Closing ARR (snapshot)</dt><dd>{fmt(br.closing, "pence", { precise: true })}</dd>
              <dt className="text-muted-foreground">Difference</dt><dd>{fmt(br.difference, "pence", { precise: true })}</dd>
            </dl>
            <p className={cn("flex items-center gap-1.5 font-medium", br.reconciles ? "text-[var(--status-on-ink)]" : "text-[var(--status-off-ink)]")}>
              {br.reconciles ? <CheckCircle2 className="size-4" /> : <XCircle className="size-4" />}
              {br.reconciles ? "Movements reconcile exactly to closing ARR" : "The bridge does not reconcile — see Data quality"}
            </p>
            {br.unclassified !== 0 && <p className="text-xs text-[var(--status-risk-ink)]">{fmt(br.unclassified, "pence", { precise: true })} is unclassified. It is shown, not reallocated, until billing records a valid reason code.</p>}
            <p className="text-xs text-muted-foreground">Organic growth {fmt(br.organicGrowthPct, "pct", { signed: true })}. Acquired ARR is shown separately and never included in organic growth or retention.</p>
            {i.b.synthetic && <p className="text-xs text-muted-foreground">Simulated data — reconciles arithmetically, not validated against a finance close.</p>}
          </CardContent>
        </Card>
      </div>

      {drill && drillRows && (
        <Card id="drill">
          <CardHeader>
            <CardTitle>{MOVEMENT_LABEL[drill]} — {period.label}: {drillRows.length} customers, {fmt(drillRows.reduce((s, r) => s + r.amount, 0), "pence", { precise: true, signed: true })}</CardTitle>
            <div className="flex items-center gap-2">
              <ExportButton href={withParams(`${base}/export`, kp, { dataset: "movement_customers", type: drill })} />
              <Link href={href({ drill: null })} className="text-xs text-muted-foreground hover:text-foreground">Close</Link>
            </div>
          </CardHeader>
          <div className="max-h-[420px] overflow-auto">
            <table className="w-full text-[13px] tabular">
              <thead className="sticky top-0 border-b bg-card text-xs text-muted-foreground">
                <tr><th className="px-4 py-2 text-left font-medium">Customer</th><th className="px-2 text-left font-medium">Segment</th><th className="px-2 text-left font-medium">Region</th><th className="px-2 text-left font-medium">Products</th><th className="px-2 text-left font-medium">Account owner</th><th className="px-2 text-right font-medium">Months</th><th className="px-4 text-right font-medium">Movement</th></tr>
              </thead>
              <tbody className="divide-y">
                {drillRows.map((r) => {
                  const c = cust.get(r.customer_id);
                  return (
                    <tr key={r.customer_id} className="hover:bg-accent/40">
                      <td className="px-4 py-1.5"><Link href={withParams(`${base}/customers/${r.customer_id}`, kp)} className="font-medium hover:underline">{c?.name ?? r.customer_id}</Link></td>
                      <td className="px-2">{i.segmentName(c?.segment ?? "")}</td>
                      <td className="px-2">{c?.region ?? "—"}</td>
                      <td className="px-2 text-xs">{r.products.map(i.productName).join(", ")}</td>
                      <td className="px-2">{i.personName(c?.account_owner_id)}</td>
                      <td className="px-2 text-right">{r.months}</td>
                      <td className={cn("px-4 text-right", r.amount < 0 && "text-[var(--status-off-ink)]")}>{fmt(r.amount, "pence", { precise: true, signed: true })}</td>
                    </tr>
                  );
                })}
                {!drillRows.length && <tr><td colSpan={7} className="px-4 py-3 text-muted-foreground">No {MOVEMENT_LABEL[drill].toLowerCase()} movements in this period.</td></tr>}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>By {GROUPS.find((x) => x.value === group)!.label.toLowerCase()}</CardTitle>
          <ParamSelect name="group" label="Segment by" value={group} options={GROUPS} />
        </CardHeader>
        <BridgeTable rows={byGroup.map((s) => ({ key: s.key, label: g.label(s.key), bridge: s.bridge }))} />
        {group === "product" && <p className="border-t px-4 py-2 text-xs text-muted-foreground">Product rows classify movements within each product, so a customer dropping one product while keeping another shows as churn of that product; the company bridge classifies at customer level.</p>}
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>History — {histGrain === "month" ? "monthly" : histGrain === "quarter" ? "quarterly" : "annual"}</CardTitle>
          <ExportButton href={withParams(`${base}/export`, kp, { dataset: "bridge_history" })} />
        </CardHeader>
        <BridgeTable rows={history.map((h) => ({ key: h.p.to + h.p.from, label: h.p.short + (h.p.partial && h.p.from !== h.p.months[0] ? "*" : ""), bridge: h.b, href: withParams(`${base}/bridge`, kp, { g: histGrain, end: h.p.to.slice(0, 7) }) }))} />
      </Card>
    </div>
  );
}

function BridgeTable({ rows }: { rows: Array<{ key: string; label: string; bridge: BridgeView; href?: string }> }) {
  const cols = MOVEMENT_TYPES.filter((t) => rows.some((r) => r.bridge.byType[t] !== 0));
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[12.5px] whitespace-nowrap tabular">
        <thead className="border-b text-[11px] text-muted-foreground">
          <tr>
            <th className="px-4 py-2 text-left font-medium" />
            <th className="px-2 text-right font-medium">Opening</th>
            {cols.map((t) => <th key={t} className={cn("px-2 text-right font-medium", !ORGANIC_TYPES.includes(t) && "text-muted-foreground/80 italic")}>{MOVEMENT_LABEL[t].replace(" ARR", "")}</th>)}
            <th className="px-2 text-right font-medium">Closing</th>
            <th className="px-2 text-right font-medium">Organic</th>
            <th className="px-4 text-right font-medium">Check</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {rows.map((r) => (
            <tr key={r.key} className="hover:bg-accent/40">
              <td className="px-4 py-1.5 font-medium">{r.href ? <Link href={r.href} className="hover:underline">{r.label}</Link> : r.label}</td>
              <td className="px-2 text-right">{fmt(r.bridge.opening, "pence")}</td>
              {cols.map((t) => { const v = r.bridge.byType[t]; return <td key={t} className={cn("px-2 text-right", v < 0 && "text-[var(--status-off-ink)]")}>{v ? fmt(v, "pence", { signed: true }) : "—"}</td>; })}
              <td className="px-2 text-right font-medium">{fmt(r.bridge.closing, "pence")}</td>
              <td className="px-2 text-right">{fmt(r.bridge.organicGrowthPct, "pct", { signed: true })}</td>
              <td className="px-4 text-right">
                {r.bridge.reconciles ? <CheckCircle2 className="ml-auto size-3.5 text-[var(--status-on)]" aria-label="Reconciles" /> : <XCircle className="ml-auto size-3.5 text-[var(--status-off)]" aria-label="Does not reconcile" />}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
