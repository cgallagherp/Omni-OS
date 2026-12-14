// Sales-call analysis for the revenue engine. A labeller (rules or a model) marks each call's
// script steps covered / partial / missed and the objections raised; everything here is plain
// arithmetic over those labels and the enquiry's real outcome (did the family sign within the
// conversion window). Results are about script steps, call types, channels and teams — never a
// score for a named person. Groups smaller than minSample report a null rate.

export type StepMark = "covered" | "partial" | "missed";
export interface ScriptStep { key: string; title: string; guidance: string; cues: string[]; required: boolean }
export interface Script { key: string; name: string; callType: string; version: number; steps: ScriptStep[] }
export interface Objection { key: string; name: string; cues: string[]; responses: string[] }
export interface Turn { speaker: "advisor" | "client"; text: string }
export interface CallLabels { steps: Record<string, StepMark>; features: { objections?: string[]; handled?: string[]; advisorTalkPct?: number } }

export interface CallRow { id: string; enquiry_id: string | null; started_at: string; call_type: string; team: string | null; duration_s: number; outcome: string | null; direction: string }
/** a call joined to its labels and outcome */
export interface LabelledCall extends CallRow { channel: string | null; labels: CallLabels; converted: boolean | null }

const norm = (s: string) => s.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, " ");
const has = (text: string, cues: string[]) => cues.some((c) => text.includes(norm(c)));

/** Deterministic labeller: a step is covered when the advisor says one of its cues. */
export function labelTranscript(turns: Turn[], script: Script, objections: Objection[]): CallLabels {
  const advisor = norm(turns.filter((t) => t.speaker === "advisor").map((t) => t.text).join(" \n "));
  const steps: Record<string, StepMark> = {};
  for (const s of script.steps) steps[s.key] = has(advisor, s.cues) ? "covered" : "missed";
  const raised: string[] = [], handled: string[] = [];
  for (const o of objections) {
    const i = turns.findIndex((t) => t.speaker === "client" && has(norm(t.text), o.cues));
    if (i < 0) continue;
    raised.push(o.key);
    if (turns.slice(i + 1).some((t) => t.speaker === "advisor" && has(norm(t.text), o.responses))) handled.push(o.key);
  }
  const words = (ts: Turn[]) => ts.reduce((n, t) => n + t.text.split(/\s+/).filter(Boolean).length, 0);
  const total = words(turns);
  return { steps, features: { objections: raised, handled, advisorTalkPct: total ? Math.round((100 * words(turns.filter((t) => t.speaker === "advisor"))) / total) : undefined } };
}

/** Did this call's enquiry sign within the window? null while the window is still open. */
export function callConverted(startedAt: string, signedAt: string | null, today: string, windowDays: number): boolean | null {
  const start = Date.parse(startedAt), end = start + windowDays * 86_400_000;
  if (signedAt) { const s = Date.parse(signedAt); if (s >= start - 86_400_000 && s <= end) return true; }
  return Date.parse(today) > end ? false : null;
}

const rate = (n: number, d: number) => (d ? Math.round((1000 * n) / d) / 10 : null);
function erf(x: number) { // Abramowitz–Stegun 7.1.26
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x >= 0 ? y : -y;
}
/** Two-sided p-value for a difference in two proportions (pooled z-test). */
export function twoProportionP(x1: number, n1: number, x2: number, n2: number): number | null {
  if (!n1 || !n2) return null;
  const p = (x1 + x2) / (n1 + n2), se = Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n2));
  if (!se) return 1;
  const z = Math.abs(x1 / n1 - x2 / n2) / se;
  return Math.round((1 - erf(z / Math.SQRT2)) * 10000) / 10000;
}

export interface Comparison { withN: number; withPct: number | null; withoutN: number; withoutPct: number | null; liftPts: number | null; p: number | null; significant: boolean }
function compare(rows: LabelledCall[], pred: (c: LabelledCall) => boolean, minSample: number): Comparison {
  const a = rows.filter(pred), b = rows.filter((c) => !pred(c));
  const ax = a.filter((c) => c.converted).length, bx = b.filter((c) => c.converted).length;
  const ok = a.length >= minSample && b.length >= minSample;
  const withPct = a.length >= minSample ? rate(ax, a.length) : null, withoutPct = b.length >= minSample ? rate(bx, b.length) : null;
  const p = ok ? twoProportionP(ax, a.length, bx, b.length) : null;
  return { withN: a.length, withPct, withoutN: b.length, withoutPct, liftPts: withPct !== null && withoutPct !== null ? Math.round((withPct - withoutPct) * 10) / 10 : null, p, significant: p !== null && p < 0.05 };
}

const decided = (rows: LabelledCall[]) => rows.filter((c) => c.converted !== null);

/** Conversion when each script step was covered vs missed. */
export function stepConversion(rows: LabelledCall[], script: Script, minSample: number) {
  const r = decided(rows).filter((c) => c.call_type === script.callType);
  return script.steps.map((s) => ({ step: s.key, title: s.title, required: s.required, ...compare(r, (c) => c.labels.steps[s.key] === "covered", minSample) }));
}

/** Coverage of each step by month, and the share of calls covering every required step. */
export function scriptAdherence(rows: LabelledCall[], script: Script, months: string[]) {
  return months.map((m) => {
    const r = rows.filter((c) => c.call_type === script.callType && c.started_at.slice(0, 7) === m.slice(0, 7));
    const steps: Record<string, number | null> = {};
    for (const s of script.steps) steps[s.key] = rate(r.filter((c) => c.labels.steps[s.key] === "covered").length, r.length);
    const req = script.steps.filter((s) => s.required);
    const full = r.filter((c) => req.every((s) => c.labels.steps[s.key] === "covered")).length;
    const covered = r.reduce((n, c) => n + req.filter((s) => c.labels.steps[s.key] === "covered").length, 0);
    return { month: m, calls: r.length, steps, fullAdherencePct: rate(full, r.length), requiredCoveragePct: rate(covered, r.length * req.length) };
  });
}

/** What worked historically: how often converting calls in the baseline covered each step, against
 *  how often recent calls do. A positive gap on a step with real lift is a pattern being lost. */
export function winningProfile(baseline: LabelledCall[], recent: LabelledCall[], script: Script, minSample: number) {
  const base = decided(baseline).filter((c) => c.call_type === script.callType);
  const winners = base.filter((c) => c.converted);
  const rec = recent.filter((c) => c.call_type === script.callType);
  const lift = new Map(stepConversion(baseline, script, minSample).map((s) => [s.step, s]));
  return script.steps.map((s) => {
    const winnersPct = winners.length >= minSample ? rate(winners.filter((c) => c.labels.steps[s.key] === "covered").length, winners.length) : null;
    const recentPct = rec.length >= minSample ? rate(rec.filter((c) => c.labels.steps[s.key] === "covered").length, rec.length) : null;
    const l = lift.get(s.key)!;
    return { step: s.key, title: s.title, winnersPct, recentPct, gapPts: winnersPct !== null && recentPct !== null ? Math.round((winnersPct - recentPct) * 10) / 10 : null,
      historicalLiftPts: l.liftPts, significant: l.significant, winners: winners.length, recentCalls: rec.length };
  }).sort((a, b) => (b.gapPts ?? -999) * Math.max(b.historicalLiftPts ?? 0, 0) - (a.gapPts ?? -999) * Math.max(a.historicalLiftPts ?? 0, 0));
}

/** Pairs of steps whose joint coverage converts best (vs calls covering neither). */
export function stepPairs(rows: LabelledCall[], script: Script, minSample: number, top = 5) {
  const r = decided(rows).filter((c) => c.call_type === script.callType);
  const out: { steps: [string, string]; both: Comparison }[] = [];
  const ks = script.steps.map((s) => s.key);
  for (let i = 0; i < ks.length; i++) for (let j = i + 1; j < ks.length; j++) {
    const [a, b] = [ks[i], ks[j]];
    const sub = r.filter((c) => (c.labels.steps[a] === "covered") === (c.labels.steps[b] === "covered"));
    const cmp = compare(sub, (c) => c.labels.steps[a] === "covered", minSample);
    if (cmp.liftPts !== null) out.push({ steps: [a, b], both: cmp });
  }
  return out.filter((x) => x.both.significant).sort((x, y) => (y.both.liftPts ?? 0) - (x.both.liftPts ?? 0)).slice(0, top);
}

/** Objections: how often raised, conversion when handled vs not. */
export function objectionPatterns(rows: LabelledCall[], objections: Objection[], minSample: number) {
  const r = decided(rows);
  return objections.map((o) => {
    const raised = r.filter((c) => c.labels.features.objections?.includes(o.key));
    return { objection: o.key, name: o.name, raised: raised.length, raisedPct: rate(raised.length, r.length),
      ...compare(raised, (c) => !!c.labels.features.handled?.includes(o.key), minSample) };
  }).sort((a, b) => b.raised - a.raised);
}

/** Conversion by any grouping (call type, channel, team, duration band). */
export function groupConversion(rows: LabelledCall[], key: (c: LabelledCall) => string | null, minSample: number) {
  const g = new Map<string, LabelledCall[]>();
  for (const c of decided(rows)) { const k = key(c) ?? "unknown"; g.set(k, [...(g.get(k) ?? []), c]); }
  return [...g.entries()].map(([k, cs]) => ({ group: k, n: cs.length, convertedPct: cs.length >= minSample ? rate(cs.filter((c) => c.converted).length, cs.length) : null }))
    .sort((a, b) => b.n - a.n);
}

export const durationBand = (s: number) => (s < 300 ? "under 5 min" : s < 900 ? "5–15 min" : s < 1800 ? "15–30 min" : "over 30 min");
