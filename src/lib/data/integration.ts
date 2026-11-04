// M&A integration data for the Integrations screens, read through the signed-in user's query
// builder (os_app). Status is derived from the plan items: done ≠ complete — only items whose
// completion criteria are verified count as complete — and synergies count verified actuals only.
import "server-only";
import type { Supabase } from "@/lib/supabase/server";
import type { Database, Json } from "@/lib/supabase/database.types";
import { integrationHealth, type IntegrationItemRow } from "@/lib/metrics/operating";
import { daysBetween, rollup, type Health } from "@/lib/domain/integration";
import { Playbook as PlaybookSchema, type Playbook } from "@/lib/agents/playbook";

type T = Database["public"]["Tables"];
export type Acquisition = T["acquisitions"]["Row"];
export type IntegrationItem = T["integration_items"]["Row"];
export type PlaybookRow = T["integration_playbooks"]["Row"];
export type Synergy = T["synergies"]["Row"];
export type DocumentRow = Omit<T["documents"]["Row"], "content">;
export type Passage = T["document_passages"]["Row"];
export type Investigation = Pick<T["investigations"]["Row"], "id" | "subject" | "title" | "status" | "severity" | "summary" | "opened_at" | "next_review_at" | "resolved_at" | "lead_agent">;
export type AgentEvent = Pick<T["events"]["Row"], "id" | "at" | "investigation_id" | "agent" | "type" | "summary">;
export type AgentActionRow = Pick<T["agent_actions"]["Row"], "id" | "investigation_id" | "agent" | "category" | "summary" | "status" | "mode_applied" | "created_at">;
export interface Person { id: string; full_name: string; title: string; avatar_color: string | null; is_open_seat: boolean }
export interface Citation { passage_id: string; quote: string }
export interface CitedPassage { id: string; document_id: string; heading: string | null; document_title: string }

export const ACQ_STATUS_LABEL: Record<string, string> = { pre_completion: "Pre-completion", integrating: "Integrating", integrated: "Integrated" };
export const ITEM_STATUS_LABEL: Record<string, string> = { not_started: "Not started", in_progress: "In progress", blocked: "Blocked", done: "Done", cancelled: "Cancelled" };
export const BASIS_LABEL: Record<string, string> = { stated: "Stated in documents", inferred: "Inferred from documents", recommendation: "AI recommendation" };
export const BASIS_HELP: Record<string, string> = {
  stated: "Written in the acquisition documents or management's objectives; cites the passage.",
  inferred: "Follows from what the documents say; cites the passage it is inferred from.",
  recommendation: "Not evidenced in the documents — a suggestion that needs an explicit management decision.",
};
export const DOC_KIND_LABEL: Record<string, string> = { spa: "SPA", diligence: "Due diligence", integration_objectives: "Integration objectives" };
export const docKind = (k: string) => DOC_KIND_LABEL[k] ?? k.replace(/_/g, " ");

export const today = () => new Date().toISOString().slice(0, 10);

export function citationsOf(v: Json): Citation[] {
  return Array.isArray(v) ? v.flatMap((c) => (c && typeof c === "object" && !Array.isArray(c) && typeof c.passage_id === "string" ? [{ passage_id: c.passage_id, quote: String(c.quote ?? "") }] : [])) : [];
}
export function objectivesOf(v: Json): string[] {
  return Array.isArray(v) ? v.map((x) => (typeof x === "string" ? x : JSON.stringify(x))) : [];
}
/** Playbook content, validated against the agent's schema. Invalid content is reported, never repaired here. */
export function playbookContent(v: Json): { ok: true; content: Playbook } | { ok: false; error: string } {
  const r = PlaybookSchema.safeParse(v);
  return r.success ? { ok: true, content: r.data } : { ok: false, error: r.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
}

const asRow = (i: IntegrationItem): IntegrationItemRow => ({ id: i.id, acquisition_id: i.acquisition_id, key: i.key, workstream: i.workstream, title: i.title, owner_id: i.owner_id, due_date: i.due_date, status: i.status, criteria_verified: i.criteria_verified, human_only: i.human_only, depends_on: i.depends_on });
const isOpen = (i: Pick<IntegrationItem, "status">) => i.status !== "done" && i.status !== "cancelled";

export interface ItemAssessment {
  health: Health;
  overdueDays: number;
  /** Prerequisites (by key) that are unfinished, late, blocked or due after this item */
  waitingOn: string[];
  unverified: boolean;
}

/** Pure: per-item health and the acquisition rollup, from integrationHealth (src/lib/metrics/operating.ts). */
export function assessIntegration(items: IntegrationItem[], on = today()) {
  const h = integrationHealth(items.map(asRow), on);
  const byKey = new Map(items.map((i) => [i.key, i]));
  const overdue = new Set(h.overdue.map((i) => i.id));
  const depRisk = new Set(h.dependencyRisk.map((i) => i.id));
  const assessments = new Map<string, ItemAssessment>();
  for (const i of items) {
    const waitingOn = isOpen(i) ? i.depends_on.filter((k) => { const u = byKey.get(k); return u && isOpen(u); }) : [];
    const unverified = i.status === "done" && !i.criteria_verified;
    let health: Health;
    if (i.status === "cancelled") health = "not_started";
    else if (i.status === "done") health = i.criteria_verified ? "done" : "at_risk";
    else if (overdue.has(i.id) || i.status === "blocked") health = "off_track";
    else if (depRisk.has(i.id)) health = "at_risk";
    else if (i.status === "in_progress") health = "on_track";
    else health = daysBetween(on, i.due_date) <= 14 ? "on_track" : "not_started";
    assessments.set(i.id, { health, overdueDays: overdue.has(i.id) ? daysBetween(i.due_date, on) : 0, waitingOn, unverified });
  }
  const live = items.filter((i) => i.status !== "cancelled");
  const health = live.length ? rollup(live.map((i) => assessments.get(i.id)!.health)) : "not_started";
  const workstreams = [...new Set(items.map((i) => i.workstream))];
  const workstreamHealth = new Map(workstreams.map((w) => [w, rollup(live.filter((i) => i.workstream === w).map((i) => assessments.get(i.id)!.health))]));
  const next = items.filter(isOpen).sort((a, b) => a.due_date.localeCompare(b.due_date))[0] ?? null;
  return { ...h, health, assessments, workstreams, workstreamHealth, next };
}
export type IntegrationAssessment = ReturnType<typeof assessIntegration>;

/** Pure: the longest chain of dependent open work, ending at the latest due date (the critical path). */
export function criticalPath(items: IntegrationItem[]): IntegrationItem[] {
  const byKey = new Map(items.map((i) => [i.key, i]));
  const memo = new Map<string, IntegrationItem[]>();
  const chain = (i: IntegrationItem, seen: Set<string>): IntegrationItem[] => {
    if (memo.has(i.key)) return memo.get(i.key)!;
    let best: IntegrationItem[] = [];
    for (const k of i.depends_on) {
      const u = byKey.get(k);
      if (!u || seen.has(k)) continue;
      const c = chain(u, new Set([...seen, k]));
      if (c.length > best.length || (c.length === best.length && (c.at(-1)?.due_date ?? "") > (best.at(-1)?.due_date ?? ""))) best = c;
    }
    const out = [...best, i];
    memo.set(i.key, out);
    return out;
  };
  let path: IntegrationItem[] = [];
  for (const i of items.filter((x) => x.status !== "cancelled")) {
    const c = chain(i, new Set([i.key]));
    if (c.length > path.length || (c.length === path.length && i.due_date > (path.at(-1)?.due_date ?? ""))) path = c;
  }
  return path;
}

/** Everything that depends, directly or transitively, on an item (by key). */
export function downstreamOf(key: string, items: IntegrationItem[]): IntegrationItem[] {
  const out: IntegrationItem[] = [];
  const queue = [key];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const i of items) if (i.depends_on.includes(cur) && i.key !== key && !out.includes(i)) { out.push(i); queue.push(i.key); }
  }
  return out;
}

export type SynergyStatus = "achieved" | "in_progress" | "not_yet_due" | "below_plan";
export const SYNERGY_LABEL: Record<SynergyStatus, string> = { achieved: "Achieved", in_progress: "Part realised", not_yet_due: "Not yet due", below_plan: "Below plan" };
export const SYNERGY_TONE: Record<SynergyStatus, "done" | "on" | "none" | "off"> = { achieved: "done", in_progress: "on", not_yet_due: "none", below_plan: "off" };
export function synergyStatus(s: Synergy, on = today()): SynergyStatus {
  if (s.verified_actual_pence >= s.target_pence && s.target_pence > 0) return "achieved";
  if (s.due_date && s.due_date < on) return "below_plan";
  return s.verified_actual_pence > 0 ? "in_progress" : "not_yet_due";
}
export function synergyTotals(synergies: Synergy[]) {
  return { target: synergies.reduce((n, s) => n + s.target_pence, 0), verified: synergies.reduce((n, s) => n + s.verified_actual_pence, 0) };
}

export const integrationSubjects = (acquisitionId: string) => [`integration:plan:${acquisitionId}`, `integration:delivery:${acquisitionId}`];

async function people(supabase: Supabase): Promise<Map<string, Person>> {
  const { data } = await supabase.from("crew_members").select("id, full_name, title, avatar_color, is_open_seat").order("sort_order");
  return new Map(((data ?? []) as Person[]).map((p) => [p.id, p]));
}

/** Home list: every acquisition with its derived health, synergy totals and playbook state. */
export async function loadIntegrationHome(supabase: Supabase) {
  const [{ data: acqs }, { data: items }, { data: playbooks }, { data: synergies }, { data: docs }, crew, { data: invs }] = await Promise.all([
    supabase.from("acquisitions").select("*").order("completion_date", { ascending: false }),
    supabase.from("integration_items").select("*"),
    supabase.from("integration_playbooks").select("id, acquisition_id, version, status, generated_by, approved_by, approved_at, created_at").order("version", { ascending: false }),
    supabase.from("synergies").select("*"),
    supabase.from("documents").select("id, acquisition_id"),
    people(supabase),
    supabase.from("investigations").select("id, subject, status").like("subject", "integration:%"),
  ]);
  const on = today();
  const pbs = (playbooks ?? []) as Omit<PlaybookRow, "content">[];
  const rows = ((acqs ?? []) as Acquisition[]).map((a) => {
    const its = ((items ?? []) as IntegrationItem[]).filter((i) => i.acquisition_id === a.id);
    const syn = ((synergies ?? []) as Synergy[]).filter((s) => s.acquisition_id === a.id);
    const mine = pbs.filter((p) => p.acquisition_id === a.id);
    return {
      a,
      items: its,
      sum: assessIntegration(its, on),
      synergies: syn,
      totals: synergyTotals(syn),
      approved: mine.find((p) => p.status === "approved") ?? null,
      drafts: mine.filter((p) => p.status === "draft"),
      docs: (docs ?? []).filter((d) => d.acquisition_id === a.id).length,
      openCases: (invs ?? []).filter((x) => integrationSubjects(a.id).includes(x.subject) && !["resolved", "dismissed"].includes(x.status)).length,
    };
  });
  return { rows, playbooks: pbs, crew, today: on };
}

/** Passages cited anywhere on the page, with their document titles, for linking citations. */
async function citedPassages(supabase: Supabase, ids: string[]): Promise<Map<string, CitedPassage>> {
  const uniq = [...new Set(ids)];
  if (!uniq.length) return new Map();
  const { data: ps } = await supabase.from("document_passages").select("id, document_id, heading").in("id", uniq);
  const docIds = [...new Set((ps ?? []).map((p) => p.document_id))];
  const { data: ds } = docIds.length ? await supabase.from("documents").select("id, title").in("id", docIds) : { data: [] as { id: string; title: string }[] };
  const title = new Map((ds ?? []).map((d) => [d.id, d.title]));
  return new Map((ps ?? []).map((p) => [p.id, { id: p.id, document_id: p.document_id, heading: p.heading, document_title: title.get(p.document_id) ?? "Source document" }]));
}

/** One acquisition: plan items, playbooks, synergies, documents, and the agent's work on it. */
export async function loadAcquisition(supabase: Supabase, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const { data: a } = await supabase.from("acquisitions").select("*").eq("id", id).maybeSingle();
  if (!a) return null;
  const subjects = integrationSubjects(id);
  const [{ data: items }, { data: playbooks }, { data: synergies }, { data: docs }, crew, { data: invs }] = await Promise.all([
    supabase.from("integration_items").select("*").eq("acquisition_id", id).order("due_date"),
    supabase.from("integration_playbooks").select("*").eq("acquisition_id", id).order("version", { ascending: false }),
    supabase.from("synergies").select("*").eq("acquisition_id", id).order("due_date"),
    supabase.from("documents").select("id, source_key, external_id, title, kind, acquisition_id, imported_at, synthetic").eq("acquisition_id", id).order("title"),
    people(supabase),
    supabase.from("investigations").select("id, subject, title, status, severity, summary, opened_at, next_review_at, resolved_at, lead_agent").in("subject", subjects).order("opened_at", { ascending: false }),
  ]);
  const its = (items ?? []) as IntegrationItem[];
  const cases = (invs ?? []) as Investigation[];
  const caseIds = cases.map((c) => c.id);
  const docIds = (docs ?? []).map((d) => d.id);
  const [{ data: events }, { data: actions }, { data: passages }] = await Promise.all([
    caseIds.length ? supabase.from("events").select("id, at, investigation_id, agent, type, summary").in("investigation_id", caseIds).order("at", { ascending: false }).limit(200) : Promise.resolve({ data: [] }),
    caseIds.length ? supabase.from("agent_actions").select("id, investigation_id, agent, category, summary, status, mode_applied, created_at").in("investigation_id", caseIds).order("created_at", { ascending: false }).limit(100) : Promise.resolve({ data: [] }),
    docIds.length ? supabase.from("document_passages").select("*").in("document_id", docIds).order("seq") : Promise.resolve({ data: [] }),
  ]);
  const pbs = (playbooks ?? []) as PlaybookRow[];
  const approved = pbs.find((p) => p.status === "approved") ?? null;
  const approvedContent = approved ? playbookContent(approved.content) : null;
  const cites = its.flatMap((i) => citationsOf(i.citations).map((c) => c.passage_id));
  if (approvedContent?.ok) approvedContent.content.risks.forEach((r) => r.citations.forEach((c) => cites.push(c.passage_id)));
  const on = today();
  const syn = (synergies ?? []) as Synergy[];
  return {
    a: a as Acquisition,
    items: its,
    sum: assessIntegration(its, on),
    critical: criticalPath(its),
    playbooks: pbs,
    approved,
    approvedContent: approvedContent?.ok ? approvedContent.content : null,
    synergies: syn,
    totals: synergyTotals(syn),
    docs: (docs ?? []) as DocumentRow[],
    passages: (passages ?? []) as Passage[],
    cited: await citedPassages(supabase, cites),
    crew,
    cases,
    events: (events ?? []) as AgentEvent[],
    actions: (actions ?? []) as AgentActionRow[],
    today: on,
  };
}
export type AcquisitionBundle = NonNullable<Awaited<ReturnType<typeof loadAcquisition>>>;

/** A playbook version, its validated content and the passages it cites. */
export async function loadPlaybook(supabase: Supabase, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const { data: pb } = await supabase.from("integration_playbooks").select("*").eq("id", id).maybeSingle();
  if (!pb) return null;
  const [{ data: a }, { data: versions }, crew, { data: approver }] = await Promise.all([
    supabase.from("acquisitions").select("*").eq("id", pb.acquisition_id).maybeSingle(),
    supabase.from("integration_playbooks").select("id, version, status, generated_by, approved_at, created_at").eq("acquisition_id", pb.acquisition_id).order("version", { ascending: false }),
    people(supabase),
    pb.approved_by ? supabase.from("users").select("id, name").eq("id", pb.approved_by).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const parsed = playbookContent(pb.content);
  const cites = parsed.ok ? [...parsed.content.items.flatMap((i) => i.citations.map((c) => c.passage_id)), ...parsed.content.risks.flatMap((r) => r.citations.map((c) => c.passage_id))] : [];
  return {
    pb: pb as PlaybookRow,
    a: (a ?? null) as Acquisition | null,
    parsed,
    versions: (versions ?? []) as Omit<PlaybookRow, "content" | "acquisition_id" | "approved_by">[],
    crew,
    approverName: (approver as { name?: string } | null)?.name ?? null,
    cited: await citedPassages(supabase, cites),
  };
}

/** A source document and its passages (citations link to #p-<passage id>). */
export async function loadDocument(supabase: Supabase, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const { data: doc } = await supabase.from("documents").select("id, source_key, external_id, title, kind, acquisition_id, imported_at, synthetic").eq("id", id).maybeSingle();
  if (!doc) return null;
  const [{ data: passages }, { data: a }] = await Promise.all([
    supabase.from("document_passages").select("*").eq("document_id", id).order("seq"),
    doc.acquisition_id ? supabase.from("acquisitions").select("id, name").eq("id", doc.acquisition_id).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  return { doc: doc as DocumentRow, passages: (passages ?? []) as Passage[], acquisition: a as { id: string; name: string } | null };
}

/** All integration documents, for the Documents tab. */
export async function loadDocuments(supabase: Supabase) {
  const [{ data: docs }, { data: acqs }, { data: passages }] = await Promise.all([
    supabase.from("documents").select("id, source_key, external_id, title, kind, acquisition_id, imported_at, synthetic").order("title"),
    supabase.from("acquisitions").select("id, name"),
    supabase.from("document_passages").select("id, document_id"),
  ]);
  const count = new Map<string, number>();
  for (const p of passages ?? []) count.set(p.document_id, (count.get(p.document_id) ?? 0) + 1);
  return { docs: (docs ?? []) as DocumentRow[], acquisitions: new Map((acqs ?? []).map((x) => [x.id, x.name])), passageCount: count };
}
