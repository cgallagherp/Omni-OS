// Presentation of the v2 engine's records (events, findings with evidence-rendered figures,
// authorised actions, outcomes) in the Agent Control Centre's visual language. Server-safe.
import Link from "next/link";
import {
  AlertTriangle, ArrowRight, BadgeCheck, CircleDot, Eye, FileSearch, Gavel, GitBranch, HelpCircle, Lightbulb, ListChecks, Mail, MessageSquareReply,
  RotateCcw, Search, Settings2, ShieldCheck, Siren, Target, Wallet, Wrench, XCircle, Zap,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { formatDateTime } from "@/lib/domain/format";
import { getPath } from "@/lib/agents/grounding";
import { agentName, measureValue } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { EvidenceRow, FindingRow } from "@/lib/app/queries";

export const words = (s: string | null | undefined) => (s ?? "").replace(/_/g, " ");
/** Model spend is recorded in millionths of a pound. */
export const gbpMicro = (micro: number | null | undefined) => `£${((micro ?? 0) / 1_000_000).toFixed(2)}`;
export const gbpPence = (p: number | null | undefined) => `£${((p ?? 0) / 100).toLocaleString("en-GB", { maximumFractionDigits: 0 })}`;

export const ACTION_STATUS_LABEL: Record<string, string> = {
  awaiting_approval: "Awaiting decision", approved: "Approved", rejected: "Rejected", executed: "Carried out", executing: "Executing", authorised: "Authorised",
  blocked: "Blocked by authority", failed: "Failed", stale: "Stale", cancelled: "Cancelled",
};
const ACTION_TONE: Record<string, "on" | "risk" | "off" | "done" | "none" | "outline" | "brand"> = {
  awaiting_approval: "risk", approved: "done", authorised: "done", executing: "brand", executed: "on", rejected: "off", blocked: "off", failed: "off", stale: "none", cancelled: "none",
};
export function ActionStatus({ status }: { status: string }) {
  return <Badge variant={ACTION_TONE[status] ?? "outline"}>{ACTION_STATUS_LABEL[status] ?? words(status)}</Badge>;
}

const VERDICT: Record<string, { label: string; tone: "on" | "risk" | "off" | "none" }> = {
  achieved: { label: "Achieved", tone: "on" }, improving: { label: "Improving", tone: "risk" }, no_change: { label: "No change", tone: "none" },
  worse: { label: "Worse", tone: "off" }, not_measurable: { label: "Not measurable", tone: "none" },
};
export function Verdict({ verdict }: { verdict: string }) {
  const v = VERDICT[verdict] ?? { label: words(verdict), tone: "none" as const };
  return <Badge variant={v.tone}>{v.label}</Badge>;
}

const INTERVENTION_TONE: Record<string, "on" | "risk" | "off" | "none" | "outline" | "brand"> = { planned: "outline", awaiting_approval: "risk", active: "brand", succeeded: "on", failed: "off", abandoned: "none" };
export function InterventionStatus({ status }: { status: string }) {
  return <Badge variant={INTERVENTION_TONE[status] ?? "outline"}>{words(status)}</Badge>;
}

export function ModeLabel({ mode }: { mode: string }) {
  if (mode === "auto") return <Badge variant="brand">Automatic</Badge>;
  if (mode === "approval") return <Badge variant="outline">Needs approval</Badge>;
  return <Badge variant="none">Off</Badge>;
}

/** The delegation chain, e.g. Retention → Principal. */
export function Chain({ chain }: { chain: string[] }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-0.5">
      {chain.map((a, i) => (
        <span key={i} className="inline-flex items-center gap-0.5">
          {i > 0 && <ArrowRight className="size-3 text-muted-foreground" />}
          <span>{agentName(a)}</span>
        </span>
      ))}
    </span>
  );
}

/** A figure's value is read from the evidence record at its path — never from the model's text. */
export function formatFigure(path: string, v: unknown): string {
  if (v === undefined || v === null) return "not in evidence";
  if (typeof v !== "number") return String(v);
  const key = path.split(/[.[\]]/).filter(Boolean).pop() ?? "";
  if (/pct|percent|rate|^nrr$|^grr$|share/i.test(key)) return `${v.toLocaleString("en-GB", { maximumFractionDigits: 1 })}%`;
  if (/coverage|ratio|multiple/i.test(key)) return `${v.toLocaleString("en-GB", { maximumFractionDigits: 2 })}x`;
  if (/arr|cost|amount|decline|value|spend|budget|change|revenue|variance|total|pounds|gbp|risk/i.test(key) || Math.abs(v) >= 10_000)
    return `${v < 0 ? "−" : ""}£${Math.abs(v).toLocaleString("en-GB", { maximumFractionDigits: 0 })}`;
  return v.toLocaleString("en-GB", { maximumFractionDigits: 2 });
}

const FINDING_META = {
  confirmed: { label: "Confirmed", icon: BadgeCheck, cls: "text-on-ink" },
  hypothesis: { label: "Hypothesis", icon: HelpCircle, cls: "text-risk-ink" },
  missing: { label: "Missing evidence", icon: Search, cls: "text-none-ink" },
} as const;
const REVIEW_TONE: Record<string, "on" | "risk" | "off" | "none"> = { accepted: "on", challenged: "risk", rejected: "off", pending: "none" };

/** Findings grouped confirmed / hypothesis / missing, with figures rendered from evidence and the Principal's review. */
export function EngineFindings({ findings, evidence, compact = false }: { findings: FindingRow[]; evidence: EvidenceRow[]; compact?: boolean }) {
  if (!findings.length) return <p className="text-sm text-muted-foreground">No findings recorded yet.</p>;
  const ev = new Map(evidence.map((e) => [e.id, e]));
  const evNo = new Map(evidence.map((e, i) => [e.id, i + 1]));
  const groups = (["confirmed", "hypothesis", "missing"] as const).map((k) => ({ k, items: findings.filter((f) => f.kind === k) })).filter((g) => g.items.length);
  return (
    <div className={cn("space-y-4", compact && "space-y-2.5")} data-testid="findings">
      {groups.map(({ k, items }) => {
        const m = FINDING_META[k];
        return (
          <div key={k}>
            <p className={cn("mb-1.5 flex items-center gap-1 text-[11px] font-semibold tracking-[0.06em] uppercase", m.cls)}>
              <m.icon className="size-3.5" /> {m.label} <span className="font-normal text-muted-foreground">· {items.length}</span>
            </p>
            <ul className="space-y-2.5">
              {items.map((f) => (
                <li key={f.id} className="text-[13px] leading-snug">
                  <p>{f.statement}</p>
                  {f.figures.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {f.figures.map((g, i) => (
                        <span key={i} className="rounded-md border bg-muted/40 px-1.5 py-0.5 text-xs" title="Rendered from the evidence record, not from the agent's text">
                          <span className="text-muted-foreground">{g.label}:</span> <span className="font-semibold tabular">{formatFigure(g.path, getPath(ev.get(g.evidenceId)?.output, g.path))}</span>
                        </span>
                      ))}
                    </div>
                  )}
                  {!compact && (
                    <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-muted-foreground">
                      <span>{agentName(f.agent)}</span>·<span>confidence {f.confidence}</span>·
                      <Badge variant={REVIEW_TONE[f.review] ?? "none"}>Principal: {f.review}</Badge>
                      {f.review_note && <span>“{f.review_note}”</span>}
                      {f.evidence_ids.length > 0 && (
                        <span>
                          · evidence{" "}
                          {f.evidence_ids.map((e) => (
                            <a key={e} href={`#ev-${e}`} className="mr-1 rounded bg-muted px-1 font-medium hover:bg-brand-subtle hover:text-brand-ink">E{evNo.get(e) ?? "?"}</a>
                          ))}
                        </span>
                      )}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

const EVENT_ICON: Record<string, typeof Zap> = {
  observe: Eye, triage: Zap, commission: GitBranch, request: GitBranch, tool: Wrench, finding: BadgeCheck, review: FileSearch, challenge: HelpCircle,
  decision: Gavel, intervention: Target, action: ListChecks, approval: ShieldCheck, effect: Mail, outcome: BadgeCheck, lesson: Lightbulb,
  escalation: Siren, error: AlertTriangle, budget: Wallet, config: Settings2, resolved: BadgeCheck, reopen: RotateCcw, dismissed: XCircle, reply: MessageSquareReply, playbook: FileSearch,
};
const toneFor = (t: string) =>
  t === "error" || t === "dismissed" ? "text-off-ink" : t === "approval" || t === "challenge" || t === "escalation" || t === "budget" ? "text-risk-ink" : t === "outcome" || t === "resolved" ? "text-on-ink" : t === "tool" ? "text-muted-foreground/70" : "text-brand-ink";

export interface EngineEvent { id: number; at: Date | string; agent: string | null; type: string; summary: string; investigation_id?: string | null; investigation?: string | null }

/** The append-only events ledger as a timeline. */
export function EventTimeline({ events, base, linkInvestigation = false, empty = "No activity yet." }: { events: EngineEvent[]; base: string; linkInvestigation?: boolean; empty?: string }) {
  if (!events.length) return <p className="px-4 py-3 text-sm text-muted-foreground">{empty}</p>;
  return (
    <ol className="relative px-4 py-3" data-testid="timeline">
      {events.map((e, i) => {
        const I = EVENT_ICON[e.type] ?? CircleDot;
        return (
          <li key={e.id} className="relative flex gap-3 pb-3">
            {i < events.length - 1 && <span aria-hidden className="absolute top-5 bottom-0 left-[9px] w-px bg-border" />}
            <span className={cn("relative mt-0.5 flex size-[19px] shrink-0 items-center justify-center rounded-full border bg-card", toneFor(e.type))}>
              <I className="size-3" />
            </span>
            <div className="min-w-0 flex-1">
              <p className={cn("text-[13px] leading-snug", e.type === "tool" && "text-xs text-muted-foreground")}>{e.summary}</p>
              <p className="text-[11px] text-muted-foreground">
                {formatDateTime(e.at instanceof Date ? e.at : new Date(e.at))} · {e.agent ? agentName(e.agent) : "Management"} · {words(e.type)}
                {linkInvestigation && e.investigation_id && (
                  <>
                    {" · "}
                    <Link href={`${base}/agents/investigations/${e.investigation_id}`} className="hover:underline">
                      {e.investigation ? (e.investigation.length > 60 ? `${e.investigation.slice(0, 60)}…` : e.investigation) : "investigation"}
                    </Link>
                  </>
                )}
              </p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

const PAYLOAD_LABEL: Record<string, string> = { to_person_id: "To", to_role: "To role", owner_id: "Owner", subject: "Subject", body: "Message", title: "Title", detail: "Detail", description: "Description", due_date: "Due", recipient: "Recipient", channel: "Channel" };

/** Exactly what will happen if the proposal is approved: the authorised payload, field by field. */
export function PayloadView({ payload, people }: { payload: Record<string, unknown>; people?: Map<string, string> }) {
  const entries = Object.entries(payload ?? {});
  if (!entries.length) return <p className="text-xs text-muted-foreground">No payload.</p>;
  return (
    <dl className="grid grid-cols-[96px_1fr] gap-x-3 gap-y-1.5 rounded-md border bg-muted/30 p-3 text-[13px]">
      {entries.map(([k, v]) => {
        const isPerson = /(_person_id|owner_id)$/.test(k) && typeof v === "string";
        const text = isPerson ? (people?.get(v as string) ?? String(v)) : typeof v === "object" && v !== null ? JSON.stringify(v, null, 2) : String(v);
        return (
          <div key={k} className="contents">
            <dt className="text-xs text-muted-foreground">{PAYLOAD_LABEL[k] ?? words(k).replace(/^./, (c) => c.toUpperCase())}</dt>
            <dd className={cn("min-w-0 break-words whitespace-pre-wrap", k === "subject" || k === "title" ? "font-medium" : "", typeof v === "object" && v !== null && "font-mono text-xs")}>{text}</dd>
          </div>
        );
      })}
    </dl>
  );
}

export function outcomeLine(measure: string | undefined, o: { baseline: number | null; actual: number | null; target: number | null }) {
  return `baseline ${measureValue(measure, o.baseline)} → actual ${measureValue(measure, o.actual)} (target ${measureValue(measure, o.target)})`;
}
