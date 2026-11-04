// M&A integration playbooks. The Integration Agent drafts a company-specific plan from the
// acquisition's documents; the draft is schema-validated, every stated or inferred item must cite a
// passage whose quoted text is actually in it, and human-only work is flagged by fixed rules
// whatever the drafter said. Only management approval (approve_playbook) turns it into a plan.
import { z } from "zod";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const PlaybookItem = z.object({
  key: z.string().regex(/^[a-z0-9_]+$/),
  workstream: z.string(),
  title: z.string().min(5),
  owner_id: z.string().uuid().nullable(),
  owner_role: z.string(),
  due_date: date,
  completion_criteria: z.string().min(5),
  human_only: z.boolean(),
  basis: z.enum(["stated", "inferred", "recommendation"]),
  citations: z.array(z.object({ passage_id: z.string(), quote: z.string().min(8) })),
  depends_on: z.array(z.string()).default([]),
});
export const Playbook = z.object({
  summary: z.string(),
  workstreams: z.array(z.string()).min(1),
  items: z.array(PlaybookItem).min(1).max(60),
  risks: z.array(z.object({ risk: z.string(), citations: z.array(z.object({ passage_id: z.string(), quote: z.string() })) })).default([]),
});
export type Playbook = z.infer<typeof Playbook>;

export interface Passage { passage_id: string; title: string; heading: string; text: string }

const HUMAN_ONLY = /\b(consent|contract|assignment|staff|employee|harmonis|tupe|consultation|pricing|price|earn-?out|redundan|pay|terms and conditions|disclos)/i;
const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/** Validate citations, enforce human-only rules and dependency integrity. Returns notes on every change made. */
export function validatePlaybook(raw: unknown, passages: Passage[]): { playbook: Playbook; notes: string[] } {
  const pb = Playbook.parse(raw);
  const notes: string[] = [];
  const byId = new Map(passages.map((p) => [p.passage_id, p]));
  const keys = new Set(pb.items.map((i) => i.key));
  for (const it of pb.items) {
    const valid = it.citations.filter((c) => byId.has(c.passage_id) && norm(byId.get(c.passage_id)!.text).includes(norm(c.quote)));
    if (valid.length !== it.citations.length) notes.push(`${it.key}: removed ${it.citations.length - valid.length} citation(s) whose quote is not in the cited passage`);
    it.citations = valid;
    if (it.basis !== "recommendation" && valid.length === 0) {
      notes.push(`${it.key}: no verified citation, so it is an AI recommendation needing an explicit decision`);
      it.basis = "recommendation";
    }
    const mustBeHuman = HUMAN_ONLY.test(`${it.title} ${it.completion_criteria}`);
    if (mustBeHuman && !it.human_only) { it.human_only = true; notes.push(`${it.key}: marked human-only (contracts, people, pricing or consent)`); }
    const deps = it.depends_on.filter((d) => keys.has(d) && d !== it.key);
    if (deps.length !== it.depends_on.length) notes.push(`${it.key}: dropped unknown dependencies`);
    it.depends_on = deps;
  }
  return { playbook: pb, notes };
}

const MONTHS: Record<string, string> = { january: "01", february: "02", march: "03", april: "04", may: "05", june: "06", july: "07", august: "08", september: "09", october: "10", november: "11", december: "12" };
function parseDate(text: string): string | null {
  const m = text.match(/(\d{1,2}) (January|February|March|April|May|June|July|August|September|October|November|December) (\d{4})/i);
  return m ? `${m[3]}-${MONTHS[m[2].toLowerCase()]}-${m[1].padStart(2, "0")}` : null;
}
const addDays = (d: string, n: number) => new Date(new Date(d).getTime() + n * 86_400_000).toISOString().slice(0, 10);

/**
 * Deterministic drafter used by the rule-based reasoner: management objectives become stated
 * items (owner and date as written); diligence prerequisites become inferred items that the
 * stated items depend on. Owners are resolved from the people directory by title.
 */
export function draftPlaybookFromPassages(passages: Passage[], people: { id: string; title: string | null }[], completion: string): Playbook {
  const owner = (text: string) => {
    const m = text.match(/Owner: ([^.]+)\./);
    if (!m) return { owner_id: null, owner_role: "Integration Director" };
    const p = people.find((x) => (x.title ?? "").toLowerCase() === m[1].trim().toLowerCase());
    return { owner_id: p?.id ?? null, owner_role: m[1].trim() };
  };
  const items: Playbook["items"] = [];
  const objectives = passages.filter((p) => /^Objective \d+/.test(p.heading));
  const cite = (p: Passage, sentence?: string) => [{ passage_id: p.passage_id, quote: (sentence ?? p.text.split(/(?<=\.)\s/)[0]).slice(0, 160) }];
  const dataMigration = passages.find((p) => /data migration/i.test(p.text));
  if (dataMigration) items.push({ key: "data_migration", workstream: "Finance & systems", title: "Migrate and reconcile Fernwood customer and billing data", ...owner("Owner: Group Financial Controller."),
    due_date: addDays(completion, 60), completion_criteria: "Customer and billing data migrated to the unified platform and reconciled to the legacy ledger with no unexplained differences",
    human_only: false, basis: "inferred", citations: cite(dataMigration, "A data migration and reconciliation exercise is required before billing can be moved onto the unified platform."), depends_on: [] });
  for (const p of objectives) {
    const n = p.heading.match(/\d+/)![0];
    const text = p.text;
    const title = text.split(" by ")[0].replace(/\.$/, "");
    const ws = /TSA|finance|payroll/i.test(text) ? "Finance & systems" : /hosting|ISMS|cluster/i.test(text) ? "Technology" : /consent|contract/i.test(text) ? "Legal & contracts" : "Commercial";
    items.push({ key: `objective_${n}`, workstream: ws, title, ...owner(text), due_date: parseDate(text) ?? addDays(completion, 120),
      completion_criteria: `${title} — confirmed complete by the owner with evidence`, human_only: false, basis: "stated", citations: cite(p, text.split(". Owner")[0]),
      depends_on: /finance|TSA/i.test(text) && dataMigration ? ["data_migration"] : [] });
  }
  const tsa = passages.find((p) => /Transitional Services Agreement/i.test(p.text));
  if (tsa) items.push({ key: "tsa_extension_decision", workstream: "Finance & systems", title: "Decide whether to extend the TSA if the finance exit is not on track", ...owner("Owner: Chief Financial Officer."),
    due_date: addDays(parseDate(tsa.text) ?? addDays(completion, 90), -21), completion_criteria: "Decision recorded three weeks before the TSA end date", human_only: true, basis: "inferred",
    citations: cite(tsa, "The TSA can be extended once by one month at a cost of £18,000."), depends_on: [] });
  const peopleP = passages.find((p) => /Harmonisation/i.test(p.text));
  if (peopleP) items.push({ key: "people_harmonisation", workstream: "People", title: "Plan consultation on harmonising Fernwood staff terms", ...owner("Owner: Chief Operating Officer."),
    due_date: addDays(completion, 180), completion_criteria: "Consultation plan agreed by management", human_only: true, basis: "inferred", citations: cite(peopleP, "Harmonisation must follow consultation and is a management decision."), depends_on: [] });
  const ws = [...new Set(items.map((i) => i.workstream))];
  const risks = passages.filter((p) => /earn-out|pricing/i.test(p.text)).map((p) => ({ risk: "Pricing changes to Fernwood products need the sellers' representative's agreement (earn-out).", citations: cite(p, "Any change to Fernwood pricing requires the agreement of the sellers' representative.") }));
  return { summary: `Draft integration plan built from ${new Set(passages.map((p) => p.title)).size} acquisition documents: ${items.length} items across ${ws.length} workstreams.`, workstreams: ws, items, risks };
}
