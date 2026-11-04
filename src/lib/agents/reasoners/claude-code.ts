// Local-development reasoner: makes the structured judgments (triage, review, decide, reflect)
// with Claude Code in headless mode, so a developer can exercise model reasoning under their own
// Claude Code access where permitted. Investigations run the deterministic routines (tool use
// stays inside this process). Never used in production — see makeReasoner().
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { RulesReasoner } from "./rules";
import { DecisionOut, ReflectOut, ReviewDecision, TriageDecision, type DecideInput, type InvestigateInput, type Reasoner, type ReflectInput, type ReviewInput, type ToolCaller, type TriageInput } from "../types";

const run = promisify(execFile);

async function ask<S extends z.ZodType>(prompt: string, schema: S): Promise<z.infer<S>> {
  const { stdout } = await run("claude", ["-p", `${prompt}\n\nRespond with only a JSON object matching this JSON Schema:\n${JSON.stringify(z.toJSONSchema(schema))}`, "--output-format", "json"], { maxBuffer: 20 * 1024 * 1024, timeout: 600_000 });
  const envelope = JSON.parse(stdout) as { result?: string };
  const text = (envelope.result ?? "").replace(/^```(?:json)?\s*|\s*```$/g, "");
  return schema.parse(JSON.parse(text));
}

export class ClaudeCodeReasoner implements Reasoner {
  kind = "claude_code" as const;
  private rules = new RulesReasoner();
  async triage(i: TriageInput) {
    return { out: await ask(`You are the Principal Operating Agent of ${i.b.company.name}. Decide for each observation: open, attach, ignore or reopen, and which specialists (if any) to commission.\nObservations: ${JSON.stringify(i.observations.map(({ id, detector, subject, domain, title, severity, materiality }) => ({ id, detector, subject, domain, title, severity, materiality })))}\nOpen: ${JSON.stringify(i.open)}\nSpecialists: ${JSON.stringify(i.specialists.map((s) => ({ key: s.key, enabled: s.enabled })))}`, TriageDecision) };
  }
  investigate(i: InvestigateInput, t: ToolCaller) { return this.rules.investigate(i, t); }
  async review(i: ReviewInput) { return { out: await ask(`Review these findings as the Principal Operating Agent; accept, challenge or reject each.\n${JSON.stringify(i)}`, ReviewDecision) }; }
  async decide(i: DecideInput) {
    const { b, ...rest } = i;
    return { out: await ask(`Decide interventions as the Principal Operating Agent (today ${b.today}). Use only people ids given and numbers from evidence.\n${JSON.stringify({ ...rest, people: i.people }).slice(0, 60000)}`, DecisionOut) };
  }
  async reflect(i: ReflectInput) { return { out: await ask(`Record reusable lessons from this closed case.\n${JSON.stringify(i)}`, ReflectOut) }; }
}
