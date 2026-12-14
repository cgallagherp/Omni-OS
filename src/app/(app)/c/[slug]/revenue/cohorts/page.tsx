import type { Metadata } from "next";
import Link from "next/link";
import { keepParams, loadRevenueIntel, type Intel, revenueFilters, str, viewPeriod, withParams, type SearchParams } from "@/lib/data/intelligence";
import { addMonths, arrAt, type ArrRow } from "@/lib/metrics/revenue";
import { cohortMatrix, monthLabel, type CohortGrain } from "@/lib/metrics/intelligence";
import { PageHeader } from "@/components/os/page";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ExportButton, FilterBar, ParamSelect, PeriodControls } from "@/components/intelligence/controls";
import { TimeSeries } from "@/components/intelligence/charts";
import { CohortHeatmap } from "@/components/intelligence/panels";
import { MetricInfo } from "@/components/intelligence/provenance";
import { prov } from "@/components/intelligence/definitions";
import { fmt } from "@/components/intelligence/format";

export const metadata: Metadata = { title: "Cohorts" };

const STEP = { month: 1, quarter: 3 } as const;

export default async function CohortsPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SearchParams> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const i = await loadRevenueIntel(slug);
  const { end, ends } = viewPeriod(sp, i.arrMonths, "month");
  const f = revenueFilters(i, sp);
  const base = `${i.base}/revenue`;
  const kp = keepParams(sp);
  const grain: CohortGrain = str(sp.cohort) === "month" ? "month" : str(sp.cohort) === "year" ? "year" : "quarter";
  const age = str(sp.age) === "quarter" ? "quarter" : "month";
  const basis = str(sp.basis) === "logo" ? "logo" : "revenue";
  const cust = new Map(i.b.customers.map((c) => [c.id, c]));
  const opts = { firstMonth: i.firstMonth, end, grain, ageStep: STEP[age], maxAge: age === "month" ? 24 : 8 };
  const byStart = cohortMatrix(f.rows, opts);
  // with no organic starts inside the history, cohorts default to a customer attribute
  const dimParam = str(sp.dim);
  const dim = dimParam === "segment" || dimParam === "region" ? dimParam : dimParam === "start" || byStart.rows.length ? null : "segment";
  const m = dim ? cohortMatrix(f.rows, { ...opts, groupBy: (cid) => (dim === "segment" ? cust.get(cid)?.segment : cust.get(cid)?.region) ?? "(none)" }) : byStart;
  const dimLabel = (k: string) => (dim === "segment" ? i.segmentName(k) : k);
  const ageLabel = age === "month" ? "M" : "Q";
  const rows = m.rows.map((r) => ({ key: r.key, label: dim ? dimLabel(r.key) : r.label, members: r.members.length, initial: r.initial, cells: r.cells.map((c) => ({ age: c.age, reached: c.reached, partial: c.partial, value: basis === "revenue" ? c.revenuePct : c.logoPct })), latest: r.cells[r.cells.length - 1] }));
  const maxAge = Math.max(0, ...m.rows.flatMap((r) => r.cells.map((c) => c.age)));
  const ages = Array.from({ length: maxAge + 1 }, (_, k) => k);
  const view = { cohort: grain, age, basis, dim: dim ?? "start" };
  const drill = (cohort: string, a: number) => withParams(`${base}/cohorts`, kp, { ...view, sel: cohort, at: String(a) }) + "#members";
  const curveRows = dim ? [...rows].sort((a, b) => b.initial - a.initial).slice(0, 6) : rows.slice(-6);
  const curveData = ages.map((a) => Object.fromEntries([["label", `${ageLabel}${a}`], ...curveRows.map((r) => [r.key, r.cells.find((c) => c.age === a && !c.partial)?.value ?? null])]));
  const sel = str(sp.sel), at = Number(str(sp.at) ?? 0);
  const selRow = sel ? m.rows.find((r) => r.key === sel) : null;
  const selCell = selRow?.cells.find((c) => c.age === at);
  const toggle = (k: string, v: string) => withParams(`${base}/cohorts`, kp, { ...view, [k]: v });
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Revenue Intelligence" title="Cohort analysis" description="How ARR and customer counts evolve for customers grouped by when they first held ARR. Age is measured from each customer's own first month." />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <PeriodControls grains={["month"]} grain="month" end={end} months={ends} />
          <ParamSelect name="dim" label="Cohorts by" value={dim ?? "start"} options={[{ value: "start", label: "Start date" }, { value: "segment", label: "Segment" }, { value: "region", label: "Region" }]} />
          {!dim && <ParamSelect name="cohort" label="Grouped by" value={grain} options={[{ value: "month", label: "Month" }, { value: "quarter", label: "Quarter" }, { value: "year", label: "Year" }]} />}
          <ParamSelect name="age" label="Age in" value={age} options={[{ value: "month", label: "Months" }, { value: "quarter", label: "Quarters" }]} />
          <div role="radiogroup" aria-label="Basis" className="flex rounded-md border bg-card p-0.5">
            {(["revenue", "logo"] as const).map((x) => (
              <Link key={x} role="radio" aria-checked={basis === x} href={toggle("basis", x)} className={`h-7 rounded px-2.5 text-[12.5px] leading-7 font-medium ${basis === x ? "bg-brand-subtle text-brand-ink" : "text-muted-foreground"}`}>
                {x === "revenue" ? "Revenue retention" : "Logo retention"}
              </Link>
            ))}
          </div>
        </div>
        <FilterBar dims={f.dims} active={f.chips} />
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            {basis === "revenue" ? "Revenue retention: cohort ARR as a share of its initial ARR" : "Logo retention: share of cohort customers still holding ARR"}
            <MetricInfo p={prov("cohort", `Cohorts to ${monthLabel(end, true)}`, i.b.synthetic)} />
          </CardTitle>
          <ExportButton href={withParams(`${base}/export`, kp, { dataset: "cohorts", ...view })} />
        </CardHeader>
        <CardContent>
          {rows.length ? <CohortHeatmap rows={rows} ages={ages} basis={basis} ageLabel={ageLabel} drill={drill} /> : <p className="text-sm text-muted-foreground">No cohorts start within the governed data for these filters.</p>}
          <p className="mt-2 text-xs text-muted-foreground">
            {basis === "revenue" ? "Above 100% (brand tint) the cohort has grown through expansion; below, it has contracted or churned." : "Logo retention can be lower than revenue retention when small customers leave."} Hatched cells include only the members that have reached that age. {dim
              ? `${m.excluded.preHistory} customers already held ARR in ${monthLabel(i.firstMonth, true)}, the first month of the data; their age is counted from that month (left-censored), not from when they actually started.`
              : `${m.excluded.preHistory} customers already held ARR in ${monthLabel(i.firstMonth, true)}, the first month of the data, and pre-date the history.`}{" "}{m.excluded.acquired} acquired customers are excluded. Click any cell for its customers.
            {!dim && !rows.length && " No customer started organically within the history; view cohorts by segment or region instead."}
          </p>
        </CardContent>
      </Card>

      {selRow && selCell && (
        <Card id="members">
          <CardHeader><CardTitle>{dim ? dimLabel(selRow.key) : selRow.label} at {ageLabel}{at}: {selCell.reached} of {selRow.members.length} customers reached this age · {fmt(basis === "revenue" ? selCell.revenuePct : selCell.logoPct, "pct")}</CardTitle><Link href={withParams(`${base}/cohorts`, kp, view)} className="text-xs text-muted-foreground hover:text-foreground">Close</Link></CardHeader>
          <MemberTable i={i} rows={f.rows} members={selRow.members} ageMonths={at * STEP[age]} end={end} base={base} kp={kp} />
        </Card>
      )}

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Retention curves</CardTitle><span className="text-xs text-muted-foreground">{dim ? "Largest groups" : "Most recent cohorts"}; complete ages only</span></CardHeader>
          <CardContent>
            <TimeSeries unit="pct" data={curveData} series={curveRows.map((r) => ({ key: r.key, label: r.label }))} reference={basis === "revenue" ? { value: 100, label: "100%" } : null} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Cohort summary</CardTitle></CardHeader>
          <div className="max-h-[340px] overflow-auto">
            <table className="w-full text-[12.5px] whitespace-nowrap tabular">
              <thead className="sticky top-0 border-b bg-card text-[11px] text-muted-foreground"><tr><th className="px-4 py-1.5 text-left font-medium">Cohort</th><th className="px-2 text-right font-medium">Customers</th><th className="px-2 text-right font-medium">Initial ARR</th><th className="px-2 text-right font-medium">ARR at latest age</th><th className="px-2 text-right font-medium">Net retention</th><th className="px-2 text-right font-medium">Still active</th><th className="px-4 text-right font-medium">Age</th></tr></thead>
              <tbody className="divide-y">
                {rows.map((r) => (
                  <tr key={r.key} className="hover:bg-accent/40">
                    <td className="px-4 py-1.5 font-medium"><Link href={drill(r.key, r.latest.age)} className="hover:underline">{r.label}</Link></td>
                    <td className="px-2 text-right">{r.members}</td>
                    <td className="px-2 text-right">{fmt(r.initial, "pence")}</td>
                    <td className="px-2 text-right">{fmt(r.latest.arr, "pence")}</td>
                    <td className="px-2 text-right">{fmt(r.latest.revenuePct, "pct")}</td>
                    <td className="px-2 text-right">{r.latest.active} / {r.latest.reached}</td>
                    <td className="px-4 text-right text-muted-foreground">{ageLabel}{r.latest.age}{r.latest.partial ? "*" : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      </div>
    </div>
  );
}

function MemberTable({ i, rows, members, ageMonths, end, base, kp }: { i: Intel; rows: ArrRow[]; members: string[]; ageMonths: number; end: string; base: string; kp: URLSearchParams }) {
  const first = new Map<string, string>();
  for (const r of rows) if (members.includes(r.customer_id) && r.arr_pence > 0 && (!first.has(r.customer_id) || r.month < first.get(r.customer_id)!)) first.set(r.customer_id, r.month);
  const list = members.map((cid) => {
    const f = first.get(cid)!, m = addMonths(f, ageMonths);
    const own = rows.filter((r) => r.customer_id === cid);
    return { cid, first: f, month: m, reached: m <= end, initial: arrAt(own, f), arr: m <= end ? arrAt(own, m) : null };
  }).sort((a, b) => b.initial - a.initial);
  return (
    <div className="max-h-[360px] overflow-auto">
      <table className="w-full text-[12.5px] whitespace-nowrap tabular">
        <thead className="sticky top-0 border-b bg-card text-[11px] text-muted-foreground"><tr><th className="px-4 py-1.5 text-left font-medium">Customer</th><th className="px-2 text-left font-medium">Segment</th><th className="px-2 text-left font-medium">First ARR</th><th className="px-2 text-right font-medium">Initial ARR</th><th className="px-2 text-left font-medium">At age</th><th className="px-4 text-right font-medium">ARR</th></tr></thead>
        <tbody className="divide-y">
          {list.map((x) => (
            <tr key={x.cid} className="hover:bg-accent/40">
              <td className="px-4 py-1.5"><Link href={withParams(`${base}/customers/${x.cid}`, kp)} className="font-medium hover:underline">{i.customerName(x.cid)}</Link></td>
              <td className="px-2">{i.segmentName(i.b.customers.find((c) => c.id === x.cid)?.segment ?? "")}</td>
              <td className="px-2">{monthLabel(x.first, true)}</td>
              <td className="px-2 text-right">{fmt(x.initial, "pence", { precise: true })}</td>
              <td className="px-2">{x.reached ? monthLabel(x.month, true) : <span className="text-muted-foreground">not yet reached</span>}</td>
              <td className="px-4 text-right">{x.arr === null ? "—" : fmt(x.arr, "pence", { precise: true })}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
