// Call labelling. New call transcripts are marked against the active script for their call type
// (each step covered / partial / missed, plus objections raised and handled) and written to
// call_assessments as the agent principal. The deterministic rules labeller is used unless the
// reasoner offers a model labeller; a model only labels — every rate, lift and comparison is
// computed afterwards by the metric functions. Idempotent: a call already assessed against a
// script is never relabelled (primary key + on conflict do nothing). Labels are about script
// steps on a call, never about the advisor who made it.
import { z } from "zod";
import { q, type Queryable } from "../db";
import { labelTranscript, type CallLabels, type Objection, type Script, type StepMark, type Turn } from "../metrics/calls";
import type { LabelCallInput, Reasoner, Usage } from "./types";

export interface LabelResult { labelled: number; byLabeller: Record<string, number>; remaining: number; usage: Usage[] }

/** Model output schema: step marks and objection keys only. Unknown keys are dropped afterwards. */
export const ModelCallLabels = z.object({
  steps: z.array(z.object({ step: z.string(), mark: z.enum(["covered", "partial", "missed"]) })),
  objections: z.array(z.string()),
  handled: z.array(z.string()),
});

/** Turn a model's labels into the stored shape, keeping only known step / objection keys and
 *  computing the talk ratio deterministically from the transcript. Missing steps are "missed". */
export function normaliseModelLabels(raw: z.infer<typeof ModelCallLabels>, i: LabelCallInput): CallLabels {
  const marks = new Map(raw.steps.map((s) => [s.step, s.mark]));
  const steps: Record<string, StepMark> = {};
  for (const s of i.script.steps) steps[s.key] = marks.get(s.key) ?? "missed";
  const known = new Set(i.objections.map((o) => o.key));
  const objections = [...new Set(raw.objections.filter((k) => known.has(k)))];
  const handled = [...new Set(raw.handled.filter((k) => objections.includes(k)))];
  return { steps, features: { objections, handled, advisorTalkPct: labelTranscript(i.turns, { ...i.script, steps: [] }, []).features.advisorTalkPct } };
}

interface Opts {
  reasoner: Reasoner;
  today: string;
  /** most calls labelled per pass by a model labeller (rules has no practical limit) */
  modelBatch?: number;
  /** called before each model label; return false to stop (budget reached) */
  canSpend?: () => Promise<boolean>;
  onUsage?: (u: Usage) => Promise<void>;
}

/** Label calls (up to today) that have a transcript but no assessment for their active script. */
export async function labelNewCalls(db: Queryable, opts: Opts): Promise<LabelResult> {
  const res: LabelResult = { labelled: 0, byLabeller: {}, remaining: 0, usage: [] };
  const [company] = await q<{ objections: Objection[] | null }>(db, "select business_model->'revenueEngine'->'objections' as objections from companies limit 1");
  const objections = company?.objections ?? [];
  const scripts = await q<{ id: string; key: string; name: string; call_type: string; version: number; steps: Script["steps"] }>(db,
    "select distinct on (call_type) id, key, name, call_type, version, steps from call_scripts where active order by call_type, version desc");
  const model = opts.reasoner.labelCall?.bind(opts.reasoner);
  const limit = model ? (opts.modelBatch ?? Number(process.env.OS_LABEL_BATCH ?? 40)) : 100_000;
  for (const s of scripts) {
    const script: Script = { key: s.key, name: s.name, callType: s.call_type, version: s.version, steps: s.steps };
    const pending = await q<{ id: string; transcript: Turn[] }>(db,
      `select c.id, t.transcript from calls c join call_transcripts t on t.call_id = c.id
        where c.call_type = $1 and c.started_at < $3::date + 1
          and not exists (select 1 from call_assessments a where a.call_id = c.id and a.script_id = $2)
        order by c.started_at limit $4`, [s.call_type, s.id, opts.today, limit + 1]);
    const batch = pending.slice(0, limit);
    res.remaining += pending.length - batch.length;
    const rows: unknown[][] = [];
    for (const c of batch) {
      let labels: CallLabels, labeller = "rules";
      if (model) {
        if (opts.canSpend && !(await opts.canSpend())) { res.remaining += batch.length - rows.length; break; }
        const { out, usage } = await model({ turns: c.transcript, script, objections });
        labels = out; labeller = `${opts.reasoner.kind}:${usage?.model ?? "model"}`;
        if (usage) { res.usage.push(usage); await opts.onUsage?.(usage); }
      } else labels = labelTranscript(c.transcript, script, objections);
      rows.push([c.id, s.id, labeller, JSON.stringify(labels.steps), JSON.stringify(labels.features)]);
      res.byLabeller[labeller] = (res.byLabeller[labeller] ?? 0) + 1;
    }
    for (let i = 0; i < rows.length; i += 1000) {
      const chunk = rows.slice(i, i + 1000), params: unknown[] = [];
      const values = chunk.map((r) => `(${r.map((v) => { params.push(v); return `$${params.length}`; }).join(",")})`).join(",");
      await q(db, `insert into call_assessments(call_id, script_id, labeller, steps, features) values ${values} on conflict do nothing`, params);
    }
    res.labelled += rows.length;
  }
  return res;
}
