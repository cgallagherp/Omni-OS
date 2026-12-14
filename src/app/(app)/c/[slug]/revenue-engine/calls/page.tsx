import type { Metadata } from "next";
import Link from "next/link";
import { Info, ShieldCheck } from "lucide-react";
import { callsAsOf, callsIn, engineMonth, loadEngine, pickScript, sourceLabel } from "@/lib/data/revenue-engine";
import { str, type SearchParams } from "@/lib/data/intelligence";
import { addMonthsIso } from "@/lib/metrics/claims";
import { durationBand, groupConversion, objectionPatterns, scriptAdherence, stepConversion, stepPairs, winningProfile, type LabelledCall } from "@/lib/metrics/calls";
import { monthLabel } from "@/lib/metrics/intelligence";
import { PageHeader } from "@/components/os/page";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PeriodControls } from "@/components/intelligence/controls";
import { Rate, Signed, SourceChip, heat, th, thL, td, tdL } from "@/components/intelligence/engine";
import { eprov } from "@/components/intelligence/engine-definitions";
import { MetricInfo } from "@/components/intelligence/provenance";
import { fmt, words } from "@/components/intelligence/format";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Calls and conversion" };

const pFmt = (p: number | null) => (p === null ? "—" : p < 0.001 ? "<0.001" : p.toFixed(3));
const Sig = ({ significant, p }: { significant: boolean; p: number | null }) => (
  <span className={cn("tabular", significant ? "font-medium text-foreground" : "text-muted-foreground")} title={significant ? "Significant at p < 0.05 (two-proportion z-test)" : "Not significant at p < 0.05"}>
    {pFmt(p)}{significant ? " ✱" : ""}
  </span>
);

export default async function CallsConversion({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SearchParams> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const e = await loadEngine(slug);
  const { m, choices, snap, label } = engineMonth(e, sp);
  const syn = e.synthetic, min = e.minSample;
  const script = pickScript(e, sp);
  const tel = sourceLabel(e.sources, "telephony", "Call recordings"), crm = sourceLabel(e.sources, "zoho_crm", "CRM");
  const all = callsAsOf(e, snap.today);
  const labelledMonths = [...new Set(all.map((c) => c.started_at.slice(0, 7) + "-01"))].filter((x) => x <= m).sort();
  const heatMonths = labelledMonths.slice(-12);
  const window12 = callsIn(all, addMonthsIso(m, -11), m);
  const recentFrom = addMonthsIso(m, -2);
  const recent = callsIn(all, recentFrom, m), baseline = callsIn(all, addMonthsIso(m, -14), addMonthsIso(m, -3));
  const stepTitle = (k: string) => script?.steps.find((s) => s.key === k)?.title ?? words(k);

  if (!script) {
    return (
      <div className="space-y-5">
        <PageHeader eyebrow="Revenue Engine" title="Calls and conversion" />
        <Card><CardContent className="text-sm text-muted-foreground">No active call script. Management sets the call script in configuration; calls are labelled against it once it exists.</CardContent></Card>
      </div>
    );
  }
  const adherence = scriptAdherence(all, script, heatMonths);
  const cur = adherence.find((a) => a.month === m) ?? null;
  const steps = stepConversion(window12, script, min);
  const profile = winningProfile(baseline, recent, script, min);
  const pairs = stepPairs(window12, script, min);
  const objections = objectionPatterns(window12.filter((c) => c.call_type === script.callType), e.engine.objections, min);
  const groups: Array<{ title: string; rows: ReturnType<typeof groupConversion>; name: (k: string) => string }> = [
    { title: "Call type", rows: groupConversion(window12, (c) => c.call_type, min), name: words },
    { title: "Channel", rows: groupConversion(window12, (c) => c.channel, min), name: (k) => e.channelName(k === "unknown" ? null : k) },
    { title: "Team", rows: groupConversion(window12, (c) => c.team, min), name: (k) => e.teamName(k === "unknown" ? null : k) },
    { title: "Duration", rows: groupConversion(window12, (c) => durationBand(c.duration_s), min), name: (k) => k },
  ];
  const decided12 = window12.filter((c) => c.converted !== null && c.call_type === script.callType).length;
  const w12Label = `${monthLabel(addMonthsIso(m, -11))}–${monthLabel(m)}`;

  // transcript list: the month's labelled calls, newest first, optionally only those that missed a step
  const missed = str(sp.missed);
  const outcome = str(sp.outcome);
  const monthCalls = callsIn(all, m, m).filter((c) => c.call_type === script.callType)
    .filter((c) => !missed || c.labels.steps[missed] === "missed")
    .filter((c) => !outcome || (outcome === "converted" ? c.converted === true : outcome === "not" ? c.converted === false : c.converted === null))
    .sort((a, z) => z.started_at.localeCompare(a.started_at));
  const qs = (patch: Record<string, string | null>) => {
    const q = new URLSearchParams();
    q.set("end", m.slice(0, 7));
    if (str(sp.script)) q.set("script", str(sp.script)!);
    const next = { missed, outcome, ...patch };
    for (const [k, v] of Object.entries(next)) if (v) q.set(k, v);
    return `?${q}#calls`;
  };
  const outcomeText = (c: LabelledCall) => (c.converted === null ? "window open" : c.converted ? "signed" : "not signed");

  return (
    <div className="space-y-5">
      <PageHeader eyebrow="Revenue Engine" title="Calls and conversion" description="How first calls follow the script, and which parts of the call go with families signing. Teams, channels and script steps only — there is no per-person scoring." />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <PeriodControls grains={["month"]} grain="month" end={m} months={choices} />
          {e.b.claims.scripts.length > 1 && e.b.claims.scripts.map((s) => (
            <Link key={s.id} href={`?end=${m.slice(0, 7)}&script=${s.key}`} className={cn("rounded-md border px-2 py-1 text-[12.5px]", s.key === script.key ? "bg-brand-subtle text-brand-ink" : "text-muted-foreground")}>{s.name}</Link>
          ))}
        </div>
        <div className="flex flex-wrap gap-1.5"><SourceChip {...tel} /><SourceChip {...crm} /></div>
      </div>

      <div className="flex items-start gap-2 rounded-md border bg-card px-3 py-2.5 text-[12.5px] text-muted-foreground">
        <Info className="mt-0.5 size-3.5 shrink-0 text-brand-ink" aria-hidden />
        <p>
          <span className="font-medium text-foreground">How these patterns are computed.</span> Each call&apos;s redacted transcript is labelled against the <span className="font-medium text-foreground">{script.name}</span> script (v{script.version}): each step covered or missed, and the objections raised and handled. Conversion is the real outcome — whether the family signed within {e.windowDays} days of the call. Every rate, lift and significance test below is arithmetic over those labels and outcomes; a model labels calls but never computes a rate. Calls whose {e.windowDays}-day window is still open are left out of conversion figures, and groups under {min} calls show &ldquo;too few&rdquo;. Differences are associations, not proof of cause.
          {e.b.claims.unlabelledCalls > 0 && <> {e.b.claims.unlabelledCalls.toLocaleString("en-GB")} calls have no labels (no transcript) and are not included.</>}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          { l: `Calls labelled · ${monthLabel(m)}`, v: cur ? cur.calls.toLocaleString("en-GB") : "—" },
          { l: "Required-step coverage", v: fmt(cur?.requiredCoveragePct ?? null, "pct") },
          { l: "Calls covering every required step", v: fmt(cur?.fullAdherencePct ?? null, "pct") },
          { l: `Decided calls · ${w12Label}`, v: decided12.toLocaleString("en-GB") },
        ].map((k) => (
          <Card key={k.l} className="p-3"><p className="text-xs font-medium text-muted-foreground">{k.l}</p><p className="mt-1 text-[22px] leading-tight font-semibold tracking-tight tabular">{k.v}</p></Card>
        ))}
      </div>

      <Card>
        <CardHeader><CardTitle className="flex items-center gap-1.5">Script adherence by step <MetricInfo p={eprov("adherence", `${monthLabel(heatMonths[0] ?? m)}–${monthLabel(m)}`, syn)} /></CardTitle><span className="text-xs text-muted-foreground">Share of labelled calls covering each step · darker is higher</span></CardHeader>
        <div className="overflow-x-auto">
          <table className="w-full border-separate border-spacing-0.5 text-[11.5px] tabular">
            <thead>
              <tr className="text-muted-foreground">
                <th className="sticky left-0 bg-card px-3 py-1 text-left font-medium">Step</th>
                {adherence.map((a) => <th key={a.month} className={cn("px-1 py-1 text-center font-medium", a.month === m && "text-foreground")}>{monthLabel(a.month)}</th>)}
              </tr>
            </thead>
            <tbody>
              {script.steps.map((s) => (
                <tr key={s.key}>
                  <td className="sticky left-0 bg-card px-3 py-1 font-medium whitespace-nowrap">{s.title}{!s.required && <span className="ml-1 text-[10px] font-normal text-muted-foreground">optional</span>}</td>
                  {adherence.map((a) => {
                    const v = a.calls >= min ? a.steps[s.key] : null;
                    return <td key={a.month} className="min-w-11 rounded px-1 py-1 text-center" style={{ backgroundColor: heat(v) }} title={`${s.title}, ${monthLabel(a.month, true)}: ${v === null ? `too few calls (${a.calls})` : `${fmt(v, "pct")} of ${a.calls} calls`}`}>{v === null ? <span className="text-muted-foreground">·</span> : Math.round(v)}</td>;
                  })}
                </tr>
              ))}
              <tr className="text-muted-foreground">
                <td className="sticky left-0 bg-card px-3 py-1 whitespace-nowrap">Every required step</td>
                {adherence.map((a) => <td key={a.month} className="px-1 py-1 text-center">{a.calls >= min ? fmt(a.fullAdherencePct, "pct", { decimals: 0 }) : "·"}</td>)}
              </tr>
              <tr className="text-muted-foreground">
                <td className="sticky left-0 bg-card px-3 py-1 whitespace-nowrap">Calls labelled</td>
                {adherence.map((a) => <td key={a.month} className="px-1 py-1 text-center">{a.calls}</td>)}
              </tr>
            </tbody>
          </table>
        </div>
      </Card>

      <Card>
        <CardHeader><CardTitle className="flex items-center gap-1.5">Step conversion — covered vs missed <MetricInfo p={eprov("step_conversion", w12Label, syn)} /></CardTitle><span className="text-xs text-muted-foreground">Decided calls {w12Label} · ✱ p &lt; 0.05</span></CardHeader>
        <div className="overflow-x-auto">
          <table className="w-full text-[12.5px] whitespace-nowrap tabular">
            <thead className="border-b text-[11px] text-muted-foreground"><tr><th className={thL}>Step</th><th className={th}>Covered: converted</th><th className={th}>Missed: converted</th><th className={th}>Lift</th><th className="px-4 py-1.5 text-right font-medium">p-value</th></tr></thead>
            <tbody className="divide-y">
              {[...steps].sort((a, z) => (z.liftPts ?? -999) - (a.liftPts ?? -999)).map((s) => (
                <tr key={s.step}>
                  <td className={cn(tdL, "font-medium")}>{s.title}</td>
                  <td className={td}><Rate value={s.withPct} n={s.withN} min={min} /></td>
                  <td className={td}><Rate value={s.withoutPct} n={s.withoutN} min={min} /></td>
                  <td className={td}><Signed v={s.liftPts} unit="pct" /></td>
                  <td className="px-4 py-1.5 text-right"><Sig significant={s.significant} p={s.p} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-1.5">What worked historically <MetricInfo p={eprov("winning_profile", `baseline ${monthLabel(addMonthsIso(m, -14))}–${monthLabel(addMonthsIso(m, -3))}, recent ${monthLabel(recentFrom)}–${monthLabel(m)}`, syn)} /></CardTitle>
          <span className="text-xs text-muted-foreground">Converting calls {monthLabel(addMonthsIso(m, -14))}–{monthLabel(addMonthsIso(m, -3))} vs all calls {monthLabel(recentFrom)}–{monthLabel(m)}</span>
        </CardHeader>
        <div className="overflow-x-auto">
          <table className="w-full text-[12.5px] whitespace-nowrap tabular">
            <thead className="border-b text-[11px] text-muted-foreground"><tr><th className={thL}>Step</th><th className={th}>Winners covered it</th><th className={th}>Recent calls cover it</th><th className={th}>Gap</th><th className="px-4 py-1.5 text-right font-medium">Historical lift</th></tr></thead>
            <tbody className="divide-y">
              {profile.map((s) => {
                const lost = s.gapPts !== null && s.gapPts >= 5 && s.significant && (s.historicalLiftPts ?? 0) > 0;
                return (
                  <tr key={s.step} className={cn(lost && "bg-[var(--status-risk-bg)]")}>
                    <td className={cn(tdL, "font-medium")}>{s.title}{lost && <span className="ml-2 text-[10.5px] font-normal text-[var(--status-risk-ink)]">pattern being lost</span>}</td>
                    <td className={td}><Rate value={s.winnersPct} n={s.winners} min={min} /></td>
                    <td className={td}><Rate value={s.recentPct} n={s.recentCalls} min={min} /></td>
                    <td className={td}>{s.gapPts === null ? "—" : <Signed v={-s.gapPts} unit="pct" />}</td>
                    <td className="px-4 py-1.5 text-right">{s.historicalLiftPts === null ? <span className="text-muted-foreground">too few</span> : <><Signed v={s.historicalLiftPts} unit="pct" />{s.significant ? " ✱" : ""}</>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="border-t px-4 py-2 text-xs text-muted-foreground">Gap is recent coverage minus how often the baseline&apos;s converting calls covered the step; a fall on a step with significant historical lift (✱) is shaded. Ordered by gap × lift.</p>
      </Card>

      <div className="grid gap-4">
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-1.5">Step pairs <MetricInfo p={eprov("step_pairs", w12Label, syn)} /></CardTitle><span className="text-xs text-muted-foreground">Both covered vs neither · significant pairs only</span></CardHeader>
          {pairs.length === 0 ? <CardContent className="text-[13px] text-muted-foreground">No pair of steps converts significantly better together than neither, with at least {min} calls on each side.</CardContent> : (
            <div className="overflow-x-auto">
              <table className="w-full text-[12.5px] whitespace-nowrap tabular">
                <thead className="border-b text-[11px] text-muted-foreground"><tr><th className={thL}>Steps</th><th className={th}>Both</th><th className={th}>Neither</th><th className={th}>Lift</th><th className="px-4 py-1.5 text-right font-medium">p</th></tr></thead>
                <tbody className="divide-y">
                  {pairs.map((p) => (
                    <tr key={p.steps.join("+")}>
                      <td className={cn(tdL, "font-medium")}>{stepTitle(p.steps[0])} <span className="text-muted-foreground">+</span> {stepTitle(p.steps[1])}</td>
                      <td className={td}><Rate value={p.both.withPct} n={p.both.withN} min={min} /></td>
                      <td className={td}><Rate value={p.both.withoutPct} n={p.both.withoutN} min={min} /></td>
                      <td className={td}><Signed v={p.both.liftPts} unit="pct" /></td>
                      <td className="px-4 py-1.5 text-right"><Sig significant={p.both.significant} p={p.both.p} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-1.5">Objection handling <MetricInfo p={eprov("objections", w12Label, syn)} /></CardTitle><span className="text-xs text-muted-foreground">Handled vs not, when raised</span></CardHeader>
          <div className="overflow-x-auto">
            <table className="w-full text-[12.5px] whitespace-nowrap tabular">
              <thead className="border-b text-[11px] text-muted-foreground"><tr><th className={thL}>Objection</th><th className={th}>Raised</th><th className={th}>Handled</th><th className={th}>Not handled</th><th className={th}>Lift</th><th className="px-4 py-1.5 text-right font-medium">p</th></tr></thead>
              <tbody className="divide-y">
                {objections.map((o) => (
                  <tr key={o.objection}>
                    <td className={cn(tdL, "font-medium")}>{o.name}</td>
                    <td className={td}>{fmt(o.raisedPct, "pct")}<span className="ml-1 text-[10.5px] text-muted-foreground">n={o.raised}</span></td>
                    <td className={td}><Rate value={o.withPct} n={o.withN} min={min} /></td>
                    <td className={td}><Rate value={o.withoutPct} n={o.withoutN} min={min} /></td>
                    <td className={td}><Signed v={o.liftPts} unit="pct" /></td>
                    <td className="px-4 py-1.5 text-right"><Sig significant={o.significant} p={o.p} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      </div>

      <Card>
        <CardHeader><CardTitle className="flex items-center gap-1.5">Conversion by group <MetricInfo p={eprov("group_conversion", w12Label, syn)} /></CardTitle><span className="text-xs text-muted-foreground">Decided calls {w12Label} · teams, never individuals</span></CardHeader>
        <div className="grid divide-y md:grid-cols-2 md:divide-x xl:grid-cols-4 xl:divide-y-0">
          {groups.map((g) => (
            <div key={g.title} className="min-w-0">
              <p className="border-b px-4 py-1.5 text-[11px] font-medium text-muted-foreground">{g.title}</p>
              <table className="w-full text-[12.5px] tabular">
                <tbody className="divide-y">
                  {g.rows.map((r) => (
                    <tr key={r.group}><td className="px-4 py-1.5">{g.name(r.group)}</td><td className="px-4 py-1.5 text-right whitespace-nowrap"><Rate value={r.convertedPct} n={r.n} min={min} /></td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      </Card>

      <Card id="calls">
        <CardHeader>
          <CardTitle>Calls — {label}</CardTitle>
          <span className="flex items-center gap-1 text-xs text-muted-foreground"><ShieldCheck className="size-3.5" /> Transcripts redacted at source · call id, date, team and channel only</span>
        </CardHeader>
        <div className="flex flex-wrap items-center gap-1.5 border-b px-4 py-2 text-[12px]">
          <span className="text-muted-foreground">Missed step:</span>
          <Link href={qs({ missed: null })} className={cn("rounded border px-1.5 py-0.5", !missed && "bg-brand-subtle text-brand-ink")}>Any</Link>
          {script.steps.map((s) => <Link key={s.key} href={qs({ missed: s.key })} className={cn("rounded border px-1.5 py-0.5", missed === s.key && "bg-brand-subtle text-brand-ink")}>{s.title}</Link>)}
          <span className="ml-2 text-muted-foreground">Outcome:</span>
          {[["", "Any"], ["converted", "Signed"], ["not", "Not signed"], ["open", "Window open"]].map(([k, l]) => <Link key={k} href={qs({ outcome: k || null })} className={cn("rounded border px-1.5 py-0.5", (outcome ?? "") === k && "bg-brand-subtle text-brand-ink")}>{l}</Link>)}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-[12.5px] whitespace-nowrap tabular">
            <thead className="border-b text-[11px] text-muted-foreground"><tr><th className={thL}>Call</th><th className="px-2 py-1.5 text-left font-medium">Date</th><th className="px-2 py-1.5 text-left font-medium">Team</th><th className="px-2 py-1.5 text-left font-medium">Channel</th><th className={th}>Duration</th><th className={th}>Steps covered</th><th className={th}>Objections</th><th className="px-4 py-1.5 text-right font-medium">Outcome</th></tr></thead>
            <tbody className="divide-y">
              {monthCalls.slice(0, 30).map((c) => {
                const covered = script.steps.filter((s) => c.labels.steps[s.key] === "covered").length;
                return (
                  <tr key={c.id} className="hover:bg-accent/40">
                    <td className={tdL}><Link href={`${e.path}/calls/${encodeURIComponent(c.id)}?end=${m.slice(0, 7)}`} className="font-mono text-[12px] font-medium text-brand-ink hover:underline">{c.id}</Link></td>
                    <td className="px-2 py-1.5">{c.started_at.slice(0, 10)}</td>
                    <td className="px-2 py-1.5">{e.teamName(c.team)}</td>
                    <td className="px-2 py-1.5">{e.channelName(c.channel)}</td>
                    <td className={td}>{Math.round(c.duration_s / 60)} min</td>
                    <td className={td}>{covered}/{script.steps.length}</td>
                    <td className={td}>{c.labels.features.objections?.length ?? 0}</td>
                    <td className={cn("px-4 py-1.5 text-right", c.converted === null && "text-muted-foreground")}>{outcomeText(c)}</td>
                  </tr>
                );
              })}
              {monthCalls.length === 0 && <tr><td colSpan={8} className="px-4 py-4 text-[13px] text-muted-foreground">No labelled calls match.</td></tr>}
            </tbody>
          </table>
        </div>
        {monthCalls.length > 30 && <p className="border-t px-4 py-2 text-xs text-muted-foreground">Showing the latest 30 of {monthCalls.length.toLocaleString("en-GB")} matching calls.</p>}
      </Card>
    </div>
  );
}
