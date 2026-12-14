// The reasoning contract. A reasoner (Claude in production, or the deterministic rule-based
// reasoner) makes the judgments in the loop — triage, investigation, review, decision and
// reflection. Its outputs are validated against these schemas, checked for grounding and passed
// through the authority gateway before anything happens.
import type { CallLabels, Objection, Script, Turn } from "../metrics/calls";
import { z } from "zod";
import { AGENT_KEYS, type AgentKey } from "../config/schema";
import { ExpectedOutcome } from "./measures";
import type { Business } from "../data/business";
import type { Observation } from "./detectors";

export const AGENT_KEY = z.enum(AGENT_KEYS);

// ---- payloads by action category (what an action will do, exactly) -----------------------
const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const PAYLOADS = {
  internal_task: z.object({ title: z.string().min(5).max(200), detail: z.string().max(4000), owner_id: uuid, due_date: date }).strict(),
  internal_message: z.object({ to_person_id: uuid, subject: z.string().min(3).max(200), body: z.string().max(4000) }).strict(),
  escalation: z.object({ to_person_id: uuid.optional(), to_role: z.string().optional(), subject: z.string().min(3).max(200), body: z.string().max(6000) }).strict(),
  management_report: z.object({ to_role: z.string(), subject: z.string(), body: z.string().max(12000) }).strict(),
  crm_internal_task: z.object({ customer_id: z.string(), title: z.string(), detail: z.string().max(4000), owner_id: uuid, due_date: date }).strict(),
  external_communication: z.object({ recipient: z.string(), subject: z.string(), body: z.string().max(6000), owner_id: uuid, channel: z.literal("email"), channel_source: z.string().optional(), customer_id: z.string().optional() }).strict(),
  commercial_concession: z.object({ description: z.string(), owner_id: uuid, customer_id: z.string().optional(), value_pence: z.number().int().optional() }).strict(),
  pricing_change: z.object({ description: z.string(), owner_id: uuid }).strict(),
  financial_commitment: z.object({ description: z.string(), owner_id: uuid, value_pence: z.number().int().optional() }).strict(),
  contract_change: z.object({ description: z.string(), owner_id: uuid, counterparty: z.string().optional() }).strict(),
  strategy_change: z.object({ description: z.string(), owner_id: uuid }).strict(),
  personnel_decision: z.object({ description: z.string(), owner_id: uuid }).strict(),
  record_change: z.object({ milestone_id: uuid, expected_due_date: date, new_due_date: date.optional(), new_owner_id: uuid.optional(), reason: z.string() }).strict(),
  pipeline_update: z.object({ name: z.string(), sector: z.string(), description: z.string(), fit_score: z.number().int().min(0).max(100), source: z.string(), revenue_pence: z.number().int().nullable().optional() }).strict(),
} as const;
export type Category = keyof typeof PAYLOADS;
export const CATEGORY = z.enum(Object.keys(PAYLOADS) as [Category, ...Category[]]);

/** Agents never assess named individuals. Reject payload text that reads as an assessment. */
const ASSESSMENT = /\b(under-?perform\w*|poor perform\w*|performance (review|issue|concern)s?|incompeten\w*|disciplinar\w*|capability procedure|dismiss(al)?|psychometric|360[- ]?(degree )?feedback|succession (risk|plan)|pay rise|salary)\b/i;
export function assessmentGuard(payload: unknown): string | null {
  const text = JSON.stringify(payload);
  const m = text.match(ASSESSMENT);
  return m ? `contains language that reads as an assessment of an individual ("${m[0]}")` : null;
}

// ---- triage --------------------------------------------------------------------------------
export interface TriageInput {
  observations: (Observation & { id: string })[];
  open: { id: string; subject: string; title: string; status: string; severity: number; domain: string }[];
  recentlyResolved: { id: string; subject: string; title: string; resolution: string | null; resolved_at: string; status: string; severity: number; baseline: Record<string, unknown> }[];
  detectorStats: Record<string, { opened: number; confirmed: number; dismissed: number; succeeded: number; failed: number; severity_adjustment: number }>;
  specialists: { key: AgentKey; remit: string; enabled: boolean; handles: string[] }[];
  northStar: { vision: string; destination: string; objectives: string[] };
  lessons: { scope: string; lesson: string }[];
  b: Business;
  capacity: number;
}
export const TriageDecision = z.object({
  decisions: z.array(z.object({
    observationId: z.string(),
    disposition: z.enum(["open", "attach", "ignore", "reopen"]),
    investigationId: z.string().optional(),
    reason: z.string().min(10),
    title: z.string().optional(),
    commission: z.array(z.object({ agent: AGENT_KEY, question: z.string().min(10) })).default([]),
  })),
});
export type TriageDecision = z.infer<typeof TriageDecision>;

// ---- investigation -------------------------------------------------------------------------
export const FindingOut = z.object({
  kind: z.enum(["confirmed", "hypothesis", "missing"]),
  statement: z.string().min(10).max(1200),
  evidenceIds: z.array(z.string()).default([]),
  figures: z.array(z.object({ label: z.string(), evidenceId: z.string(), path: z.string() })).default([]),
  confidence: z.enum(["low", "medium", "high"]).default("medium"),
});
export type FindingOut = z.infer<typeof FindingOut>;
export const InvestigationOut = z.object({
  summary: z.string().min(10),
  findings: z.array(FindingOut).min(1),
  requests: z.array(z.object({ agent: AGENT_KEY, question: z.string().min(10), reason: z.string() })).default([]),
  playbook: z.unknown().optional(),
});
export type InvestigationOut = z.infer<typeof InvestigationOut>;

export interface InvestigateInput {
  agent: { key: AgentKey; name: string; remit: string; objectives: string[]; tools: string[]; maxSteps: number };
  investigation: { id: string; title: string; subject: string; domain: string; baseline: Record<string, unknown>; why: string | null };
  commission: { id: string; question: string; challenge: string | null; round: number };
  observation: Record<string, unknown> | null;
  priorFindings: { agent: string; kind: string; statement: string }[];
  lessons: { scope: string; lesson: string }[];
  b: Business;
}
export interface ToolCaller {
  call(name: string, input: unknown): Promise<{ evidenceId: string; output: unknown }>;
}

// ---- review --------------------------------------------------------------------------------
export interface ReviewInput {
  investigation: { id: string; title: string; subject: string; domain: string };
  round: number;
  findings: { id: string; agent: string; kind: string; statement: string; evidenceIds: string[]; confidence: string; grounded: boolean; groundingNote?: string }[];
  requests: { agent: AgentKey; question: string; reason: string; from: string }[];
  enabledSpecialists: AgentKey[];
  commissionedAgents: AgentKey[];
}
export const ReviewDecision = z.object({
  reviews: z.array(z.object({ findingId: z.string(), review: z.enum(["accepted", "challenged", "rejected"]), note: z.string() })),
  recommission: z.array(z.object({ agent: AGENT_KEY, question: z.string(), challenge: z.string() })).default([]),
  conclusion: z.string().min(10),
});
export type ReviewDecision = z.infer<typeof ReviewDecision>;

// ---- decision -------------------------------------------------------------------------------
export const ActionOut = z.object({
  category: CATEGORY,
  summary: z.string().min(5).max(300),
  payload: z.record(z.string(), z.unknown()),
  rationale: z.string().min(10),
  evidenceIds: z.array(z.string()).default([]),
  fromAgent: AGENT_KEY.default("principal"),
});
export type ActionOut = z.infer<typeof ActionOut>;
export const DecisionOut = z.object({
  summary: z.string().min(10),
  interventions: z.array(z.object({
    title: z.string().min(5),
    rationale: z.string().min(10),
    ownerId: z.string().uuid(),
    priority: z.number().int().min(1).max(5),
    expectedOutcome: ExpectedOutcome,
    actions: z.array(ActionOut).min(1),
  })).max(5),
});
export type DecisionOut = z.infer<typeof DecisionOut>;

export interface DecideInput {
  investigation: { id: string; title: string; subject: string; domain: string; baseline: Record<string, unknown>; reopenCount: number };
  findings: { id: string; agent: string; kind: string; statement: string; evidenceIds: string[] }[];
  evidence: { id: string; tool: string; agent: string; output: unknown }[];
  people: { id: string; name: string; title: string | null; department: string | null; is_management: boolean }[];
  authority: Record<string, Record<string, "off" | "approval" | "auto">>; // agent → category → effective mode
  previousOutcomes: { intervention: string; verdict: string }[];
  lessons: { scope: string; lesson: string }[];
  b: Business;
}

// ---- reflection ----------------------------------------------------------------------------
export interface ReflectInput {
  investigation: { id: string; title: string; subject: string; domain: string; detector: string | null; status: string; reopenCount: number };
  findings: { agent: string; kind: string; statement: string; review: string }[];
  interventions: { title: string; status: string; tasksTotal: number; tasksDone: number; outcomes: { verdict: string; actual: number | null; target: number | null }[] }[];
}
export const ReflectOut = z.object({
  lessons: z.array(z.object({ scope: z.string(), lesson: z.string().min(10), adjustment: z.record(z.string(), z.unknown()).default({}) })).max(5),
});
export type ReflectOut = z.infer<typeof ReflectOut>;

export interface Usage { model: string | null; inputTokens: number; outputTokens: number; costMicroGbp: number }

export interface Reasoner {
  kind: "rules" | "claude" | "claude_code";
  triage(i: TriageInput): Promise<{ out: z.input<typeof TriageDecision>; usage?: Usage }>;
  // outputs are the schemas' *input* types: the runtime parses (and so validates) every one
  investigate(i: InvestigateInput, tools: ToolCaller): Promise<{ out: z.input<typeof InvestigationOut>; usage?: Usage }>;
  review(i: ReviewInput): Promise<{ out: z.input<typeof ReviewDecision>; usage?: Usage }>;
  decide(i: DecideInput): Promise<{ out: z.input<typeof DecisionOut>; usage?: Usage }>;
  reflect(i: ReflectInput): Promise<{ out: z.input<typeof ReflectOut>; usage?: Usage }>;
  /** Optional model labeller for call transcripts: marks script steps and objections only — it
   *  never computes rates. Without it the runtime labels with the deterministic rules labeller. */
  labelCall?(i: LabelCallInput): Promise<{ out: CallLabels; usage?: Usage }>;
}
export interface LabelCallInput { turns: Turn[]; script: Script; objections: Objection[] }
