import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Check, Minus, ShieldCheck, X } from "lucide-react";
import { evidenceTurns, loadCall, loadEngine } from "@/lib/data/revenue-engine";
import { str, type SearchParams } from "@/lib/data/intelligence";
import { PageHeader } from "@/components/os/page";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { DataStatusBadge } from "@/components/intelligence/status";
import { words } from "@/components/intelligence/format";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Call transcript" };

const MARK = {
  covered: { icon: Check, label: "Covered", cls: "text-[var(--status-on-ink)]" },
  partial: { icon: Minus, label: "Partly covered", cls: "text-[var(--status-risk-ink)]" },
  missed: { icon: X, label: "Missed", cls: "text-[var(--status-off-ink)]" },
} as const;

export default async function CallTranscript({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<SearchParams> }) {
  const { slug, id } = await params;
  const sp = await searchParams;
  const e = await loadEngine(slug);
  const call = await loadCall(e, decodeURIComponent(id));
  if (!call) notFound();
  const end = str(sp.end);
  const back = `${e.path}/calls${end ? `?end=${end}` : ""}#calls`;
  const turns = call.transcript ?? [];
  const evidence = call.script ? evidenceTurns(turns, call.script) : {};
  const stepAt = new Map<number, string[]>();
  for (const [k, ix] of Object.entries(evidence)) stepAt.set(ix, [...(stepAt.get(ix) ?? []), k]);
  const stepTitle = (k: string) => call.script?.steps.find((s) => s.key === k)?.title ?? words(k);
  const objName = (k: string) => e.engine.objections.find((o) => o.key === k)?.name ?? words(k);
  const raised = call.labels?.features.objections ?? [], handled = new Set(call.labels?.features.handled ?? []);

  return (
    <div className="space-y-5">
      <Link href={back} className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><ArrowLeft className="size-3.5" /> Calls and conversion</Link>
      <PageHeader eyebrow="Revenue Engine · call" title={<span className="font-mono">{call.id}</span>}
        description={`${call.started_at.slice(0, 10)} · ${e.teamName(call.team)} · ${e.channelName(call.channel)} · ${words(call.call_type)}, ${call.direction} · ${Math.round(call.duration_s / 60)} min`}
        actions={<DataStatusBadge status={call.labels ? "complete" : "missing"} synthetic={call.synthetic} />} />

      <div className="flex items-start gap-2 rounded-md border bg-card px-3 py-2 text-[12.5px] text-muted-foreground">
        <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-brand-ink" aria-hidden />
        <p>{call.redacted === false ? "This transcript is not marked as redacted at source." : "Personal data is redacted at source."} No advisor is identified: the call is shown by id, date, team and channel only, and labels describe the call against the script, not the person.</p>
      </div>

      <div className="grid gap-4 xl:grid-cols-[1.6fr_1fr]">
        <Card className="order-2 xl:order-1">
          <CardHeader><CardTitle>Transcript</CardTitle><span className="text-xs text-muted-foreground">{turns.length} turns · step tags show where a step&apos;s cue was heard</span></CardHeader>
          {turns.length === 0 ? <p className="px-4 py-6 text-[13px] text-muted-foreground">No transcript is held for this call.</p> : (
            <ol className="divide-y">
              {turns.map((t, ix) => (
                <li key={ix} className={cn("grid grid-cols-[64px_1fr] gap-3 px-4 py-2 text-[13px]", t.speaker === "client" && "bg-muted/40")}>
                  <span className="pt-0.5 text-[11px] font-medium text-muted-foreground uppercase">{t.speaker === "advisor" ? "Advisor" : "Client"}</span>
                  <div className="min-w-0">
                    <p>{t.text}</p>
                    {stepAt.get(ix)?.map((k) => <span key={k} className="mt-1 mr-1 inline-block rounded bg-brand-subtle px-1.5 py-0.5 text-[10.5px] font-medium text-brand-ink">{stepTitle(k)}</span>)}
                  </div>
                </li>
              ))}
            </ol>
          )}
        </Card>

        <div className="order-1 space-y-4 xl:order-2">
          <Card>
            <CardHeader><CardTitle>Labels against the script</CardTitle><span className="text-xs text-muted-foreground">{call.script ? `${call.script.name} v${call.script.version}` : "No script"}</span></CardHeader>
            {!call.labels || !call.script ? <p className="px-4 py-4 text-[13px] text-muted-foreground">This call has not been labelled.</p> : (
              <ul className="divide-y">
                {call.script.steps.map((s) => {
                  const mark = MARK[call.labels!.steps[s.key] ?? "missed"];
                  const Icon = mark.icon;
                  return (
                    <li key={s.key} className="flex items-start gap-2 px-4 py-2 text-[13px]">
                      <Icon className={cn("mt-0.5 size-4 shrink-0", mark.cls)} aria-label={mark.label} />
                      <div className="min-w-0">
                        <p className="font-medium">{s.title}{!s.required && <span className="ml-1 text-[10.5px] font-normal text-muted-foreground">optional</span>}</p>
                        <p className="text-xs text-muted-foreground">{s.guidance}</p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
          <Card>
            <CardHeader><CardTitle>Objections</CardTitle></CardHeader>
            {raised.length === 0 ? <p className="px-4 py-3 text-[13px] text-muted-foreground">None raised.</p> : (
              <ul className="divide-y">
                {raised.map((k) => <li key={k} className="flex items-center justify-between gap-2 px-4 py-2 text-[13px]"><span>{objName(k)}</span><span className={cn("text-xs font-medium", handled.has(k) ? "text-[var(--status-on-ink)]" : "text-[var(--status-off-ink)]")}>{handled.has(k) ? "handled" : "not handled"}</span></li>)}
              </ul>
            )}
          </Card>
          <Card>
            <CardHeader><CardTitle>Call</CardTitle></CardHeader>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 px-4 py-3 text-[12.5px]">
              <dt className="text-muted-foreground">Outcome</dt><dd>{call.converted === null ? `window open (${e.windowDays} days)` : call.converted ? `signed within ${e.windowDays} days` : `not signed within ${e.windowDays} days`}</dd>
              <dt className="text-muted-foreground">Disposition</dt><dd>{call.outcome ? words(call.outcome) : "—"}</dd>
              <dt className="text-muted-foreground">Advisor talk</dt><dd>{call.labels?.features.advisorTalkPct !== undefined ? `${call.labels.features.advisorTalkPct}% of words` : "—"}</dd>
              <dt className="text-muted-foreground">Labelled by</dt><dd>{call.labeller ? `${call.labeller}${call.assessed_at ? `, ${call.assessed_at.slice(0, 10)}` : ""}` : "—"}</dd>
            </dl>
          </Card>
        </div>
      </div>
    </div>
  );
}
