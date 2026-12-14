// The operating loop: Observe → Detect → (Principal triage) → Investigate → Review → Decide →
// Act → Verify → Learn. Each step is idempotent at the level of its run and checkpoints its
// effects in the database, so a run that is interrupted can be resumed.
import crypto from "node:crypto";
import type pg from "pg";
import { q, one } from "../db";
import { AGENTS, SPECIALISTS } from "../agents/registry";
import type { AgentKey } from "../config/schema";
import { loadBusiness } from "../data/business";
import { latestKpis, refreshKpis } from "../metrics/kpis";
import { detectAll, type Observation } from "../agents/detectors";
import { TOOL_MAP } from "../agents/tools";
import { labelNewCalls } from "../agents/labeller";
import { checkFinding } from "../agents/grounding";
import { validatePlaybook, type Passage } from "../agents/playbook";
import { measure, verdict, ExpectedOutcome, type MeasureExtra } from "../agents/measures";
import { assessmentGuard, DecisionOut, InvestigationOut, ReflectOut, ReviewDecision, TriageDecision, PAYLOADS, type Category, type FindingOut, type Reasoner, type Usage } from "../agents/types";
import type { Runtime } from "./engine";
import { measureValue } from "../format";

export interface StepContext {
  rt: Runtime;
  run: { id: string; kind: string; agent: string; investigation_id: string | null; commission_id: string | null; attempts: number; state: Record<string, unknown> };
  db: pg.Pool;
  reasoner: Reasoner;
  now: Date;
  today: string;
}
export type StepResult = void | { state?: unknown; defer?: { until: Date; reason: string } };
type Step = (c: StepContext) => Promise<StepResult>;

const CAPACITY = 8;
const MAX_ROUNDS = 3;
const MAX_REOPENS = 2;
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);

async function event(c: StepContext, type: string, summary: string, data: unknown = {}, investigationId = c.run.investigation_id, agent = c.run.agent) {
  await q(c.db, "insert into events(at, investigation_id, run_id, agent, type, summary, data) values ($1,$2,$3,$4,$5,$6,$7)", [c.now, investigationId, c.run.id, agent, type, summary, data]);
}

async function agentRow(c: StepContext, key: string) {
  return one<{ key: AgentKey; name: string; enabled: boolean; objectives: string[]; data_domains: string[]; tools: string[]; max_steps: number; daily_budget_pence: number; remit: string }>(c.db,
    "select key, name, enabled, objectives, data_domains, tools, max_steps, daily_budget_pence, remit from agents where key = $1", [key]);
}

/** Cost controls: per-agent and whole-system daily budgets, and the monthly system budget. */
async function budgetCheck(c: StepContext, agent: string): Promise<StepResult | null> {
  if (c.reasoner.kind === "rules") return null;
  const a = await agentRow(c, agent);
  const s = await one<{ daily_budget_pence: number; monthly_budget_pence: number }>(c.db, "select daily_budget_pence, monthly_budget_pence from runtime_settings");
  const dayStart = new Date(c.today + "T00:00:00Z");
  const monthStart = new Date(c.today.slice(0, 7) + "-01T00:00:00Z");
  const [u] = await q<{ agent_day: number; all_day: number; all_month: number }>(c.db,
    `select coalesce(sum(cost_micro_gbp) filter (where agent = $1 and at >= $2), 0) agent_day, coalesce(sum(cost_micro_gbp) filter (where at >= $2), 0) all_day,
            coalesce(sum(cost_micro_gbp) filter (where at >= $3), 0) all_month from usage where at >= $3`, [agent, dayStart, monthStart]);
  const over = (a && u.agent_day >= a.daily_budget_pence * 10_000) ? `${agent} daily budget` : s && u.all_day >= s.daily_budget_pence * 10_000 ? "system daily budget" : s && u.all_month >= s.monthly_budget_pence * 10_000 ? "system monthly budget" : null;
  if (!over) return null;
  const until = over.includes("monthly") ? new Date(Date.UTC(dayStart.getUTCFullYear(), dayStart.getUTCMonth() + 1, 1, 0, 5)) : addDays(dayStart, 1);
  await event(c, "budget", `Paused ${c.run.kind}: ${over} reached; resumes ${until.toISOString().slice(0, 16)}`, { agent, usage: u });
  return { defer: { until, reason: `${over} reached` } };
}

async function recordUsage(c: StepContext, agent: string, usage?: Usage) {
  if (!usage) return;
  await q(c.db, "insert into usage(run_id, agent, reasoner, model, input_tokens, output_tokens, cost_micro_gbp) values ($1,$2,$3,$4,$5,$6,$7)",
    [c.run.id, agent, c.reasoner.kind, usage.model, usage.inputTokens, usage.outputTokens, usage.costMicroGbp]);
}

async function lessons(c: StepContext, scopes: string[]) {
  return q<{ scope: string; lesson: string }>(c.db, "select scope, lesson from lessons where active and scope = any($1) order by created_at desc limit 8", [[...scopes, "all"]]);
}

async function enabledSpecialists(c: StepContext) {
  const rows = await q<{ key: AgentKey; enabled: boolean }>(c.db, "select key, enabled from agents where kind = 'specialist'");
  return rows.filter((r) => r.enabled).map((r) => r.key);
}

/** Commissioning is itself an authorised action (Level 2), so it appears in the ledger with its chain. */
async function commission(c: StepContext, invId: string, agent: AgentKey, question: string, round: number, opts: { challenge?: string | null; requestedBy?: string | null } = {}) {
  const chain = opts.requestedBy ? [opts.requestedBy, "principal"] : ["principal"];
  const [a] = await q<{ status: string }>(c.db, "select (request_action($1,$2,'commission_investigation',$3,$4,$5,'{}',$6)).status", [
    "principal", chain, `Commission the ${AGENTS[agent].name}`, { agent, question, round }, `Investigation needs ${AGENTS[agent].name} expertise: ${question}`, invId]);
  if (a.status !== "authorised") { await event(c, "commission", `Commission to ${agent} not permitted (${a.status})`, {}, invId, "principal"); return null; }
  const cm = await one<{ id: string }>(c.db, "insert into commissions(investigation_id, to_agent, requested_by, question, round, challenge) values ($1,$2,$3,$4,$5,$6) returning id",
    [invId, agent, opts.requestedBy ?? null, question, round, opts.challenge ?? null]);
  await event(c, "commission", `Principal commissioned the ${AGENTS[agent].name}${opts.challenge ? " (challenge)" : ""}: ${question}`, { commission_id: cm!.id, agent, round, challenge: opts.challenge, requestedBy: opts.requestedBy }, invId, "principal");
  await c.rt.enqueue("investigate", agent, { investigationId: invId, commissionId: cm!.id, dedupe: `investigate:${cm!.id}` });
  return cm!.id;
}

// ===================================================================================== monitor
/** Label new call transcripts against the active script for their call type (as os_agent).
 *  Rules labelling is free; a model labeller is budget-gated against the Conversion agent. */
async function labelCalls(c: StepContext) {
  const [has] = await q<{ n: number }>(c.db, "select count(*)::int n from call_scripts where active");
  if (!has?.n) return;
  let allowed: boolean | null = null;
  const r = await labelNewCalls(c.db, {
    reasoner: c.reasoner, today: c.today,
    canSpend: async () => (allowed ??= (await budgetCheck(c, "conversion")) === null),
    onUsage: (u) => recordUsage(c, "conversion", u),
  });
  if (r.labelled) await event(c, "label", `Labelled ${r.labelled} call${r.labelled === 1 ? "" : "s"} against the active script${r.remaining ? ` (${r.remaining} still to label)` : ""}`, { byLabeller: r.byLabeller, remaining: r.remaining }, null, "conversion");
}

const monitor: Step = async (c) => {
  await labelCalls(c);
  const b = await loadBusiness(c.db, c.today);
  const kpis = await refreshKpis(c.db, c.today, b);
  const playbooks = await q<{ acquisition_id: string; status: string }>(c.db, "select acquisition_id, status from integration_playbooks");
  const failed = await q<{ id: string; kind: string; agent: string; last_error: string | null }>(c.db, "select id, kind, agent, last_error from runs where status = 'failed' and updated_at > $1", [addDays(c.now, -7)]);
  const obs: Observation[] = await detectAll(b, { playbooks, kpis, failed });
  // Only put an observation in front of the Principal if it is new information: not already under
  // investigation, and not recently ignored at the same or lower severity.
  const fresh: (Observation & { id: string })[] = [];
  for (const o of obs) {
    const open = await one<{ id: string }>(c.db, "select id from investigations where subject = $1 and status not in ('resolved','dismissed')", [o.subject]);
    if (open) { await q(c.db, "update investigations set baseline = baseline || jsonb_build_object('latest', $2::jsonb), updated_at = now() where id = $1", [open.id, o.materiality]); continue; }
    const recent = await one<{ id: string; severity: number; disposition: string | null }>(c.db,
      "select id, severity, disposition from observations where subject = $1 and observed_at > $2 order by observed_at desc limit 1", [o.subject, addDays(c.now, -7)]);
    if (recent && recent.disposition === "ignored" && o.severity <= recent.severity) continue;
    const r = await one<{ id: string }>(c.db, "insert into observations(detector, subject, domain, kind, title, severity, materiality, data, observed_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id",
      [o.detector, o.subject, o.domain, o.kind, o.title, o.severity, o.materiality, o.data ?? {}, c.now]);
    fresh.push({ ...o, id: r!.id });
    await event(c, "observe", `Detected: ${o.title}`, { observation_id: r!.id, detector: o.detector, severity: o.severity, materiality: o.materiality }, null, "principal");
  }
  if (!fresh.length) return { state: { observations: obs.length, fresh: 0 } };
  const budget = await budgetCheck(c, "principal");
  if (budget) return budget;

  const open = await q<{ id: string; subject: string; title: string; status: string; severity: number; domain: string }>(c.db, "select id, subject, title, status, severity, domain from investigations where status not in ('resolved','dismissed')");
  const resolved = await q<{ id: string; subject: string; title: string; resolution: string | null; resolved_at: string; status: string; severity: number; baseline: Record<string, unknown> }>(c.db,
    "select distinct on (subject) id, subject, title, resolution, coalesce(resolved_at, updated_at)::text resolved_at, status, severity, baseline from investigations where status in ('resolved','escalated') and coalesce(resolved_at, updated_at) > $1 order by subject, updated_at desc", [addDays(c.now, -90)]);
  const stats = Object.fromEntries((await q<{ detector: string; opened: number; confirmed: number; dismissed: number; succeeded: number; failed: number; severity_adjustment: number }>(c.db, "select * from detector_stats")).map((s) => [s.detector, s]));
  const ns = await one<{ vision: string; destination: string }>(c.db, "select vision, target_end_state as destination from north_stars");
  const principal = await agentRow(c, "principal");
  const enabled = await enabledSpecialists(c);
  const { out: rawTriage, usage } = await c.reasoner.triage({
    observations: fresh, open, recentlyResolved: resolved, detectorStats: stats,
    specialists: SPECIALISTS.map((s) => ({ key: s.key, remit: s.remit, enabled: enabled.includes(s.key), handles: s.handles })),
    northStar: { vision: ns?.vision ?? "", destination: ns?.destination ?? "", objectives: principal?.objectives ?? [] },
    lessons: await lessons(c, [...new Set(fresh.map((o) => o.detector))]), b, capacity: CAPACITY,
  });
  await recordUsage(c, "principal", usage);
  const out = TriageDecision.parse(rawTriage);
  const openedNow = new Map<string, string>(); // observation id → investigation id
  const ordered = [...out.decisions].sort((a, z) => Number(a.disposition === "attach") - Number(z.disposition === "attach"));
  for (const d of ordered) {
    const o = fresh.find((x) => x.id === d.observationId);
    if (!o) continue;
    if (d.investigationId?.startsWith("new:")) d.investigationId = openedNow.get(d.investigationId.slice(4));
    const commissions = d.commission.filter((x) => enabled.includes(x.agent));
    if (d.disposition === "ignore" || d.disposition === "attach") {
      await q(c.db, "update observations set disposition = $2, disposition_reason = $3, investigation_id = $4 where id = $1", [o.id, d.disposition === "ignore" ? "ignored" : "attached", d.reason, d.investigationId ?? null]);
      await event(c, "triage", `${d.disposition === "ignore" ? "Not investigating" : "Attached to an open investigation"}: ${o.title} — ${d.reason}`, { observation_id: o.id }, d.investigationId ?? null, "principal");
      continue;
    }
    let invId: string;
    if (d.disposition === "reopen" && d.investigationId) {
      await q(c.db, "update investigations set status = 'investigating', reopen_count = reopen_count + 1, resolved_at = null, why = $2, severity = $3, baseline = $4, updated_at = now() where id = $1",
        [d.investigationId, d.reason, o.severity, { ...o.materiality, ...(o.data ?? {}), detector: o.detector }]);
      invId = d.investigationId;
      await event(c, "triage", `Reopened: ${o.title} — ${d.reason}`, { observation_id: o.id }, invId, "principal");
    } else {
      const inv = await one<{ id: string }>(c.db,
        `insert into investigations(subject, title, domain, kind, severity, status, why, baseline, reasoner, next_review_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id`,
        [o.subject, d.title ?? o.title, o.domain, o.kind, o.severity, commissions.length ? "investigating" : "deciding", d.reason, { ...o.materiality, ...(o.data ?? {}), detector: o.detector }, c.reasoner.kind, addDays(c.now, 7)]);
      invId = inv!.id;
      await q(c.db, "insert into detector_stats(detector, opened) values ($1, 1) on conflict (detector) do update set opened = detector_stats.opened + 1, updated_at = now()", [o.detector]);
      await event(c, "triage", `Opened investigation: ${o.title} — ${d.reason}`, { observation_id: o.id, commissions }, invId, "principal");
    }
    openedNow.set(o.id, invId);
    await q(c.db, "update observations set disposition = $2, disposition_reason = $3, investigation_id = $4 where id = $1", [o.id, d.disposition === "reopen" ? "reopened" : "opened", d.reason, invId]);
    const round = d.disposition === "reopen" ? ((await one<{ r: number }>(c.db, "select coalesce(max(round),0) + 1 r from commissions where investigation_id = $1", [invId]))!.r) : 1;
    for (const cm of commissions) await commission(c, invId, cm.agent, cm.question, round);
    if (!commissions.length) await c.rt.enqueue("decide", "principal", { investigationId: invId, dedupe: `decide:${invId}` });
  }
  return { state: { observations: obs.length, fresh: fresh.length, decisions: out.decisions.length } };
};

// ================================================================================= investigate
const investigate: Step = async (c) => {
  const cm = await one<{ id: string; investigation_id: string; to_agent: AgentKey; question: string; challenge: string | null; round: number; status: string }>(c.db,
    "select id, investigation_id, to_agent, question, challenge, round, status from commissions where id = $1", [c.run.commission_id]);
  if (!cm || cm.status === "done" || cm.status === "cancelled") return;
  const agent = await agentRow(c, cm.to_agent);
  if (!agent?.enabled) {
    await q(c.db, "update commissions set status = 'cancelled', result_summary = 'Agent disabled by management' where id = $1", [cm.id]);
    await event(c, "commission", `${cm.to_agent} is disabled; commission cancelled`, {}, cm.investigation_id);
    await afterCommission(c, cm.investigation_id);
    return;
  }
  const budget = await budgetCheck(c, cm.to_agent);
  if (budget) return budget;
  await q(c.db, "update commissions set status = 'running' where id = $1", [cm.id]);
  const inv = await one<{ id: string; title: string; subject: string; domain: string; baseline: Record<string, unknown>; why: string | null }>(c.db,
    "select id, title, subject, domain, baseline, why from investigations where id = $1", [cm.investigation_id]);
  const b = await loadBusiness(c.db, c.today);
  // Evidence from earlier attempts of this commission is reused, so a retried run does not repeat tool work it already recorded.
  const evidence = new Map<string, unknown>((await q<{ id: string; output: unknown }>(c.db, "select id, output from evidence where investigation_id = $1", [inv!.id])).map((e) => [e.id, e.output]));
  let calls = 0;
  const caller = {
    call: async (name: string, input: unknown) => {
      const tool = TOOL_MAP.get(name);
      if (!tool) throw new Error(`unknown tool ${name}`);
      if (!agent.tools.includes(name)) throw new Error(`${agent.key} is not permitted to use ${name}`);
      if (!tool.domains.some((d) => agent.data_domains.includes(d))) throw new Error(`${agent.key} has no access to the ${tool.domains.join("/")} data domain`);
      if (++calls > agent.max_steps) throw new Error(`${agent.key} exceeded its step limit of ${agent.max_steps}`);
      const parsed = tool.input.parse(input ?? {});
      const res = await tool.run({ b, db: c.db }, parsed);
      const ev = await one<{ id: string }>(c.db, "insert into evidence(investigation_id, commission_id, agent, tool, input, output, sources, synthetic) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id",
        [inv!.id, cm.id, agent.key, name, parsed, JSON.stringify(res.output), JSON.stringify(res.sources), b.synthetic]);
      evidence.set(ev!.id, JSON.parse(JSON.stringify(res.output)));
      await event(c, "tool", `${agent.name} used ${name}`, { evidence_id: ev!.id, input: parsed }, inv!.id, agent.key);
      return { evidenceId: ev!.id, output: res.output };
    },
  };
  const prior = await q<{ agent: string; kind: string; statement: string }>(c.db, "select agent, kind, statement from findings where investigation_id = $1 and review <> 'rejected'", [inv!.id]);
  const obs = await one<{ detector: string; materiality: unknown; data: unknown }>(c.db, "select detector, materiality, data from observations where investigation_id = $1 order by observed_at desc limit 1", [inv!.id]);
  const { out: raw, usage } = await c.reasoner.investigate({
    agent: { key: agent.key, name: agent.name, remit: agent.remit, objectives: agent.objectives, tools: agent.tools, maxSteps: agent.max_steps },
    investigation: { id: inv!.id, title: inv!.title, subject: inv!.subject, domain: inv!.domain, baseline: inv!.baseline, why: inv!.why },
    commission: { id: cm.id, question: cm.question, challenge: cm.challenge, round: cm.round },
    observation: obs ? { detector: obs.detector, materiality: obs.materiality, data: obs.data } : null,
    priorFindings: prior, lessons: await lessons(c, [agent.key, String(inv!.baseline.detector ?? "")]), b,
  }, caller);
  const out = InvestigationOut.parse(raw); // every reasoner's output is validated, not trusted
  await recordUsage(c, agent.key, usage);
  for (const f of out.findings) {
    const g = checkFinding(f, evidence);
    await q(c.db, "insert into findings(investigation_id, commission_id, agent, kind, statement, evidence_ids, figures, confidence) values ($1,$2,$3,$4,$5,$6,$7,$8)",
      [inv!.id, cm.id, agent.key, g.finding.kind, g.finding.statement, g.finding.evidenceIds, JSON.stringify(g.finding.figures), g.finding.confidence]);
    await event(c, "finding", `${agent.name} (${g.finding.kind}): ${g.finding.statement.slice(0, 240)}`, { grounding: g.notes }, inv!.id, agent.key);
  }
  if (out.playbook) {
    const docs = [...evidence.entries()].filter(([, o]) => (o as { passages?: unknown[] }).passages).flatMap(([, o]) => (o as { passages: Passage[] }).passages);
    try {
      const { playbook, notes } = validatePlaybook(out.playbook, docs);
      const acqId = String(inv!.baseline.acquisitionId);
      const v = await one<{ v: number }>(c.db, "select coalesce(max(version),0) + 1 v from integration_playbooks where acquisition_id = $1", [acqId]);
      const pb = await one<{ id: string }>(c.db, "insert into integration_playbooks(acquisition_id, version, status, content, generated_by) values ($1,$2,'draft',$3,$4) returning id",
        [acqId, v!.v, playbook, `${agent.key}:${c.reasoner.kind}`]);
      await event(c, "playbook", `Draft integration playbook v${v!.v} saved for management approval (${playbook.items.length} items)`, { playbook_id: pb!.id, validation: notes }, inv!.id, agent.key);
    } catch (e) {
      await event(c, "error", `Draft playbook rejected by validation: ${(e as Error).message.slice(0, 300)}`, {}, inv!.id, agent.key);
    }
  }
  await q(c.db, "update commissions set status = 'done', result_summary = $2, requests = $3, completed_at = now() where id = $1", [cm.id, out.summary, JSON.stringify(out.requests)]);
  for (const r of out.requests) await event(c, "request", `${agent.name} asked the Principal to commission the ${AGENTS[r.agent].name}: ${r.question}`, r, inv!.id, agent.key);
  await afterCommission(c, inv!.id);
};

async function afterCommission(c: StepContext, invId: string) {
  const open = await one<{ n: number }>(c.db, "select count(*)::int n from commissions where investigation_id = $1 and status in ('open','running')", [invId]);
  if (open!.n === 0) {
    await q(c.db, "update investigations set status = 'reviewing', updated_at = now() where id = $1 and status = 'investigating'", [invId]);
    await c.rt.enqueue("review", "principal", { investigationId: invId, dedupe: `review:${invId}` });
  }
}

// ====================================================================================== review
const review: Step = async (c) => {
  const invId = c.run.investigation_id!;
  const inv = await one<{ id: string; title: string; subject: string; domain: string; status: string }>(c.db, "select id, title, subject, domain, status from investigations where id = $1", [invId]);
  if (!inv || !["reviewing", "investigating"].includes(inv.status)) return;
  const budget = await budgetCheck(c, "principal");
  if (budget) return budget;
  const round = (await one<{ r: number }>(c.db, "select coalesce(max(round),1) r from commissions where investigation_id = $1", [invId]))!.r;
  const evidence = new Map((await q<{ id: string; output: unknown }>(c.db, "select id, output from evidence where investigation_id = $1", [invId])).map((e) => [e.id, e.output]));
  const pending = await q<{ id: string; agent: string; kind: FindingOut["kind"]; statement: string; evidence_ids: string[]; figures: FindingOut["figures"]; confidence: FindingOut["confidence"] }>(c.db,
    "select id, agent, kind, statement, evidence_ids, figures, confidence from findings where investigation_id = $1 and review = 'pending'", [invId]);
  const requests = (await q<{ to_agent: string; requests: { agent: AgentKey; question: string; reason: string }[] }>(c.db,
    "select to_agent, requests from commissions where investigation_id = $1 and round = $2 and status = 'done'", [invId, round])).flatMap((r) => r.requests.map((x) => ({ ...x, from: r.to_agent })));
  const commissioned = (await q<{ to_agent: AgentKey }>(c.db, "select distinct to_agent from commissions where investigation_id = $1", [invId])).map((r) => r.to_agent);
  const { out: rawReview, usage } = await c.reasoner.review({
    investigation: inv, round,
    findings: pending.map((f) => { const g = checkFinding({ kind: f.kind, statement: f.statement, evidenceIds: f.evidence_ids, figures: f.figures, confidence: f.confidence }, evidence); return { id: f.id, agent: f.agent, kind: f.kind, statement: f.statement, evidenceIds: f.evidence_ids, confidence: f.confidence, grounded: g.ok, groundingNote: g.notes.join("; ") || undefined }; }),
    requests, enabledSpecialists: await enabledSpecialists(c), commissionedAgents: commissioned,
  });
  await recordUsage(c, "principal", usage);
  const out = ReviewDecision.parse(rawReview);
  for (const r of out.reviews) {
    if (!pending.some((p) => p.id === r.findingId)) continue;
    await q(c.db, "update findings set review = $2, review_note = $3 where id = $1", [r.findingId, r.review, r.note]);
    if (r.review !== "accepted") await event(c, "challenge", `Principal ${r.review} a finding: ${r.note}`, { finding_id: r.findingId }, invId, "principal");
  }
  await q(c.db, "update investigations set summary = $2, updated_at = now() where id = $1", [invId, out.conclusion]);
  await event(c, "review", `Principal review: ${out.conclusion}`, {}, invId, "principal");
  const enabled = await enabledSpecialists(c);
  const more = round < MAX_ROUNDS ? out.recommission.filter((r) => enabled.includes(r.agent)) : [];
  if (more.length) {
    await q(c.db, "update investigations set status = 'investigating', updated_at = now() where id = $1", [invId]);
    for (const r of more) {
      const requestedBy = requests.find((x) => x.agent === r.agent)?.from ?? null;
      await commission(c, invId, r.agent, r.question, round + 1, { challenge: r.challenge, requestedBy });
    }
    return;
  }
  const accepted = await one<{ n: number }>(c.db, "select count(*)::int n from findings where investigation_id = $1 and review = 'accepted' and kind = 'confirmed'", [invId]);
  if (accepted!.n > 0) {
    const det = await one<{ d: string }>(c.db, "select baseline->>'detector' d from investigations where id = $1", [invId]);
    if (det?.d) await q(c.db, "insert into detector_stats(detector, confirmed) values ($1,1) on conflict (detector) do update set confirmed = detector_stats.confirmed + 1, updated_at = now()", [det.d]);
  }
  await q(c.db, "update investigations set status = 'deciding', updated_at = now() where id = $1", [invId]);
  await c.rt.enqueue("decide", "principal", { investigationId: invId, dedupe: `decide:${invId}` });
};

// ====================================================================================== decide
const decide: Step = async (c) => {
  const invId = c.run.investigation_id!;
  const inv = await one<{ id: string; title: string; subject: string; domain: string; baseline: Record<string, unknown>; reopen_count: number; status: string }>(c.db,
    "select id, title, subject, domain, baseline, reopen_count, status from investigations where id = $1", [invId]);
  if (!inv || inv.status !== "deciding") return;
  const budget = await budgetCheck(c, "principal");
  if (budget) return budget;
  const b = await loadBusiness(c.db, c.today);
  const findings = await q<{ id: string; agent: string; kind: string; statement: string; evidence_ids: string[] }>(c.db,
    `select f.id, f.agent, f.kind, f.statement, f.evidence_ids from findings f left join commissions c on c.id = f.commission_id
     where f.investigation_id = $1 and f.review = 'accepted'
       and (c.id is null or c.round = (select max(c2.round) from commissions c2 where c2.investigation_id = c.investigation_id and c2.to_agent = c.to_agent and c2.status = 'done'))
     order by f.created_at`, [invId]); // each specialist's latest round only: superseded findings stay on record but do not drive new decisions
  const evidence = await q<{ id: string; tool: string; agent: string; output: unknown }>(c.db, "select id, tool, agent, output from evidence where investigation_id = $1 order by created_at", [invId]);
  const evIds = new Set(evidence.map((e) => e.id));
  const cats = Object.keys(PAYLOADS) as Category[];
  const agents = ["principal", ...new Set(findings.map((f) => f.agent))];
  const authority: Record<string, Record<string, "off" | "approval" | "auto">> = {};
  for (const a of agents) {
    authority[a] = {};
    const chain = a === "principal" ? ["principal"] : [a, "principal"];
    for (const cat of cats) authority[a][cat] = (await one<{ m: "off" | "approval" | "auto" }>(c.db, "select effective_mode($1, $2) m", [chain, cat]))!.m;
  }
  const previousOutcomes = await q<{ intervention: string; verdict: string }>(c.db,
    "select v.title intervention, o.verdict from outcomes o join interventions v on v.id = o.intervention_id where v.investigation_id = $1 order by o.measured_at", [invId]);
  const { out: rawDecision, usage } = await c.reasoner.decide({
    investigation: { id: inv.id, title: inv.title, subject: inv.subject, domain: inv.domain, baseline: inv.baseline, reopenCount: inv.reopen_count },
    findings: findings.map((f) => ({ id: f.id, agent: f.agent, kind: f.kind, statement: f.statement, evidenceIds: f.evidence_ids })),
    evidence, people: b.people, authority, previousOutcomes, lessons: await lessons(c, [inv.domain, String(inv.baseline.detector ?? "")]), b,
  });
  await recordUsage(c, "principal", usage);
  const out = DecisionOut.parse(rawDecision);
  const people = new Set(b.people.map((p) => p.id));
  let created = 0;
  for (const iv of out.interventions) {
    const valid: typeof iv.actions = [];
    for (const a of iv.actions) {
      const parsed = PAYLOADS[a.category].safeParse(a.payload);
      const problem = !parsed.success ? `payload invalid: ${parsed.error.issues.map((x) => `${x.path.join(".")} ${x.message}`).join("; ")}`
        : assessmentGuard(a.payload)
        ?? (["owner_id", "to_person_id", "new_owner_id"].map((k) => (a.payload as Record<string, unknown>)[k]).filter(Boolean).some((id) => !people.has(String(id))) ? "names a person who is not in the company directory" : null)
        ?? (a.evidenceIds.some((e) => !evIds.has(e)) ? "cites evidence outside this investigation" : null);
      if (problem) { await event(c, "error", `Proposed action dropped (${a.category}: ${a.summary}): ${problem}`, { action: a }, invId, "principal"); continue; }
      valid.push({ ...a, payload: parsed.data as Record<string, unknown> });
    }
    if (!valid.length || !people.has(iv.ownerId)) { await event(c, "error", `Intervention dropped: "${iv.title}" has no valid actions or owner`, {}, invId, "principal"); continue; }
    const eo = ExpectedOutcome.parse(iv.expectedOutcome);
    const ivr = await one<{ id: string }>(c.db,
      "insert into interventions(investigation_id, title, rationale, owner_id, priority, expected_outcome, status, review_at) values ($1,$2,$3,$4,$5,$6,'planned',$7) returning id",
      [invId, iv.title, iv.rationale, iv.ownerId, iv.priority, eo, addDays(c.now, eo.byDays)]);
    await event(c, "intervention", `Intervention: ${iv.title} — expected: ${eo.description} within ${eo.byDays} days`, { intervention_id: ivr!.id, expected: eo }, invId, "principal");
    for (const a of valid) {
      const chain = a.fromAgent && a.fromAgent !== "principal" ? [a.fromAgent, "principal"] : ["principal"];
      await q(c.db, "select request_action('principal', $1, $2, $3, $4, $5, $6, $7, $8)", [chain, a.category, a.summary, a.payload, a.rationale, a.evidenceIds, invId, ivr!.id]);
    }
    created++;
  }
  await q(c.db, "update investigations set status = $2, summary = coalesce($3, summary), updated_at = now() where id = $1", [invId, created ? "acting" : "monitoring", out.summary]);
  await event(c, "decision", `Principal decision: ${out.summary}`, { interventions: created }, invId, "principal");
  if (created) await c.rt.enqueue("act", "principal", { investigationId: invId, dedupe: `act:${invId}` });
  else await q(c.db, "update investigations set next_review_at = $2 where id = $1", [invId, addDays(c.now, 7)]);
};

// ========================================================================================= act
const EFFECTS: Partial<Record<string, string>> = {
  internal_task: "effect_create_task", internal_message: "effect_internal_message", escalation: "effect_internal_message", management_report: "effect_internal_message",
  external_communication: "effect_external_message", crm_internal_task: "effect_crm_task", record_change: "effect_change_milestone", pipeline_update: "effect_add_ma_target",
  commercial_concession: "effect_handover", pricing_change: "effect_handover", financial_commitment: "effect_handover", contract_change: "effect_handover",
  strategy_change: "effect_handover", personnel_decision: "effect_handover",
};

/** Exactly-once side effects: effects are keyed and idempotent in the database, so a resumed run never duplicates them. */
async function once<T>(c: StepContext, key: string, actionId: string, fn: () => Promise<T>): Promise<T> {
  const prior = await one<{ status: string; result: T }>(c.db, "select status, result from side_effects where key = $1", [key]);
  if (prior?.status === "done") return prior.result;
  if (!prior) await q(c.db, "insert into side_effects(key, action_id, status) values ($1,$2,'started') on conflict do nothing", [key, actionId]);
  else await event(c, "effect", `Reconciling an interrupted effect ${key}`, {});
  const result = await fn();
  await q(c.db, "update side_effects set status = 'done', result = $2, finished_at = now() where key = $1", [key, JSON.stringify(result ?? null)]);
  return result;
}

const act: Step = async (c) => {
  const invId = c.run.investigation_id!;
  const actions = await q<{ id: string; agent: string; category: string; status: string; summary: string; intervention_id: string | null }>(c.db,
    "select id, agent, category, status, summary, intervention_id from agent_actions where investigation_id = $1 and status in ('authorised','approved','executing') order by created_at", [invId]);
  for (const a of actions) {
    const [started] = await q<{ status: string }>(c.db, "select (begin_action($1, $2)).status", [a.id, a.agent]);
    if (started.status !== "executing") { await event(c, "action", `${a.summary}: ${started.status} on re-check of authority`, { action_id: a.id }, invId); continue; }
    const fn = EFFECTS[a.category];
    try {
      const result = fn ? await once(c, `action:${a.id}`, a.id, async () => (await one<{ r: unknown }>(c.db, `select ${fn}($1) r`, [a.id]))!.r) : { recorded: true };
      const stale = (result as { stale?: boolean } | null)?.stale;
      await q(c.db, "select complete_action($1, $2, $3, $4)", [a.id, a.agent, stale ? "stale" : "executed", JSON.stringify({ effect: fn ?? null, result })]);
    } catch (e) {
      await q(c.db, "select complete_action($1, $2, 'failed', $3)", [a.id, a.agent, JSON.stringify({ error: (e as Error).message })]);
      throw e;
    }
  }
  await settle(c, invId);
};

/** Roll action states up into interventions and the investigation. */
async function settle(c: StepContext, invId: string) {
  const ivs = await q<{ id: string; status: string; expected_outcome: { byDays: number } }>(c.db, "select id, status, expected_outcome from interventions where investigation_id = $1", [invId]);
  for (const iv of ivs) {
    if (["succeeded", "failed", "abandoned"].includes(iv.status)) continue;
    const st = await q<{ status: string; n: number }>(c.db, "select status, count(*)::int n from agent_actions where intervention_id = $1 group by status", [iv.id]);
    const n = (s: string) => st.find((x) => x.status === s)?.n ?? 0;
    const total = st.reduce((s, x) => s + x.n, 0);
    let next = iv.status;
    if (n("awaiting_approval") > 0 && n("executed") === 0) next = "awaiting_approval";
    else if (n("executed") > 0) next = "active";
    else if (total > 0 && n("rejected") + n("blocked") + n("stale") + n("failed") === total) next = "abandoned";
    if (next !== iv.status) {
      await q(c.db, "update interventions set status = $2, review_at = case when $2 = 'active' and status <> 'active' then $3 else review_at end, updated_at = now() where id = $1",
        [iv.id, next, addDays(c.now, iv.expected_outcome.byDays)]);
      await event(c, "intervention", `Intervention ${next.replace("_", " ")}`, { intervention_id: iv.id }, invId, "principal");
    }
  }
  const after = await q<{ status: string; review_at: Date | null }>(c.db, "select status, review_at from interventions where investigation_id = $1", [invId]);
  const awaiting = await one<{ n: number }>(c.db, "select count(*)::int n from agent_actions where investigation_id = $1 and status = 'awaiting_approval'", [invId]);
  const live = after.filter((x) => ["active", "awaiting_approval", "planned"].includes(x.status));
  // an intervention waiting on approval whose review date has passed must not make the case due on
  // every tick: only active interventions are measured, so only their review dates count
  const nextReview = after.filter((x) => x.status === "active").map((x) => x.review_at).filter(Boolean).map((d) => new Date(d!)).sort((a, b) => a.getTime() - b.getTime())[0];
  const checkpoint = addDays(c.now, 7);
  const status = awaiting!.n > 0 ? "awaiting_approval" : live.length ? "monitoring" : after.length ? "monitoring" : "deciding";
  await q(c.db, "update investigations set status = $2, next_review_at = $3, updated_at = now() where id = $1 and status not in ('resolved','dismissed','escalated')",
    [invId, status, nextReview && nextReview < checkpoint ? nextReview : checkpoint]);
  if (!live.length && after.length) await c.rt.enqueue("verify", "principal", { investigationId: invId, dedupe: `verify:${invId}` });
}

// ====================================================================================== verify
const verify: Step = async (c) => {
  const invId = c.run.investigation_id!;
  const inv = await one<{ id: string; title: string; subject: string; status: string; reopen_count: number; baseline: Record<string, unknown> }>(c.db,
    "select id, title, subject, status, reopen_count, baseline from investigations where id = $1", [invId]);
  if (!inv || ["resolved", "dismissed", "escalated"].includes(inv.status)) return;
  // pick up approvals decided since the last act
  const pendingExec = await one<{ n: number }>(c.db, "select count(*)::int n from agent_actions where investigation_id = $1 and status in ('approved','authorised')", [invId]);
  if (pendingExec!.n) await act(c);
  const b = await loadBusiness(c.db, c.today);
  const playbooks = await q<{ acquisition_id: string; status: string }>(c.db, "select acquisition_id, status from integration_playbooks");
  const kpis = (await latestKpis(c.db)).map((k) => ({ key: k.key, status: k.status }));
  const failedRuns = (await one<{ n: number }>(c.db, "select count(*)::int n from runs where status = 'failed' and updated_at > $1", [addDays(c.now, -7)]))!.n;
  const extra: MeasureExtra = { playbooks, kpis, failedRuns };
  const ivs = await q<{ id: string; title: string; status: string; owner_id: string; expected_outcome: unknown; review_at: Date | null; extensions: number }>(c.db,
    "select v.id, v.title, v.status, v.owner_id, v.expected_outcome, v.review_at, (select count(*)::int from outcomes o where o.intervention_id = v.id and o.verdict = 'improving') extensions from interventions v where investigation_id = $1", [invId]);
  for (const iv of ivs.filter((x) => x.status === "active")) {
    const eo = ExpectedOutcome.parse(iv.expected_outcome);
    // Monitor implementation: chase overdue tasks once, internally.
    const overdue = await q<{ id: string; title: string; owner_id: string; due_date: string }>(c.db,
      "select id, title, owner_id, due_date from actions where intervention_id = $1 and status = 'open' and due_date < $2", [iv.id, c.today]);
    for (const t of overdue) {
      const chased = await one<{ id: string }>(c.db, "select id from agent_actions where investigation_id = $1 and category = 'internal_message' and payload->>'subject' = $2", [invId, `Overdue: ${t.title}`]);
      if (chased || !t.owner_id) continue;
      await q(c.db, "select request_action('principal', array['principal'], 'internal_message', $1, $2, $3, '{}', $4, $5)",
        [`Chase overdue task "${t.title}"`, { to_person_id: t.owner_id, subject: `Overdue: ${t.title}`, body: `This task was due ${t.due_date}. Please update it or reply with a new date and anything blocking you.` }, "Monitoring implementation of an agreed intervention.", invId, iv.id]);
    }
    if (!iv.review_at || new Date(iv.review_at) > c.now) continue;
    const actual = measure(eo.spec, b, extra);
    const v = verdict(eo, actual);
    const tasks = await one<{ total: number; done: number }>(c.db, "select count(*)::int total, count(*) filter (where status = 'done')::int done from actions where intervention_id = $1", [iv.id]);
    const ev = await one<{ id: string }>(c.db, "insert into evidence(investigation_id, agent, tool, input, output, sources, synthetic) values ($1,'principal','measure',$2,$3,$4,$5) returning id",
      [invId, eo.spec, { actual, baseline: eo.baseline, target: eo.target, verdict: v, lastClosedMonth: b.lastMonth }, JSON.stringify([{ system: "governed", table: eo.spec.measure }]), b.synthetic]);
    await q(c.db, "insert into outcomes(intervention_id, measured_at, measure, baseline, actual, target, verdict, activity, evidence_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      [iv.id, c.now, eo.description, eo.baseline, actual, eo.target, v, tasks, ev!.id]);
    let next: string = iv.status;
    if (v === "achieved") next = "succeeded";
    else if (v === "improving" && iv.extensions < 1) {
      await q(c.db, "update interventions set review_at = $2, updated_at = now() where id = $1", [iv.id, addDays(c.now, Math.ceil(eo.byDays / 2))]);
    } else next = "failed";
    if (next !== iv.status) await q(c.db, "update interventions set status = $2, updated_at = now() where id = $1", [iv.id, next]);
    await event(c, "outcome", `Outcome for "${iv.title}": ${v.replace("_", " ")} (actual ${measureValue(eo.spec.measure, actual)}, target ${measureValue(eo.spec.measure, eo.target)}; tasks ${tasks!.done}/${tasks!.total} done)${next === "active" ? " — review extended" : ""}`, { intervention_id: iv.id, actual, verdict: v }, invId, "principal");
  }
  // execute any chase messages just authorised
  const chases = await one<{ n: number }>(c.db, "select count(*)::int n from agent_actions where investigation_id = $1 and status = 'authorised'", [invId]);
  if (chases!.n) await act(c);
  const all = await q<{ status: string; title: string }>(c.db, "select status, title from interventions where investigation_id = $1", [invId]);
  const open = all.filter((x) => ["planned", "active", "awaiting_approval"].includes(x.status));
  if (open.length || !all.length) { await settle(c, invId); return; }
  const failed = all.filter((x) => x.status === "failed");
  const det = String(inv.baseline.detector ?? "");
  if (!failed.length) {
    await q(c.db, "update investigations set status = 'resolved', resolved_at = $2, resolution = $3, updated_at = now() where id = $1",
      [invId, c.now, all.some((x) => x.status === "succeeded") ? "Interventions achieved their expected outcomes." : "Closed: proposed interventions were not approved."]);
    if (det && all.some((x) => x.status === "succeeded")) await q(c.db, "insert into detector_stats(detector, succeeded) values ($1,1) on conflict (detector) do update set succeeded = detector_stats.succeeded + 1, updated_at = now()", [det]);
    await event(c, "resolved", `Resolved: ${inv.title}`, {}, invId, "principal");
  } else {
    if (det) await q(c.db, "insert into detector_stats(detector, failed) values ($1,1) on conflict (detector) do update set failed = detector_stats.failed + 1, updated_at = now()", [det]);
    if (inv.reopen_count < MAX_REOPENS) {
      await q(c.db, "update investigations set status = 'investigating', reopen_count = reopen_count + 1, updated_at = now() where id = $1", [invId]);
      await event(c, "reopen", `Reopened: ${failed.map((f) => `"${f.title}"`).join(", ")} did not achieve the expected outcome; re-investigating with current data`, {}, invId, "principal");
      const agents = (await q<{ to_agent: AgentKey }>(c.db, "select distinct to_agent from commissions where investigation_id = $1 and round = 1", [invId])).map((r) => r.to_agent);
      const round = (await one<{ r: number }>(c.db, "select coalesce(max(round),0) + 1 r from commissions where investigation_id = $1", [invId]))!.r;
      for (const a of agents) await commission(c, invId, a, `The previous intervention (${failed.map((f) => f.title).join("; ")}) did not achieve its outcome. Re-examine the causes with the latest data and say what has changed.`, round, { challenge: "Previous intervention failed" });
      if (!agents.length) await c.rt.enqueue("decide", "principal", { investigationId: invId, dedupe: `decide:${invId}` });
    } else {
      const mgmt = b.people.find((p) => /executive officer/i.test(p.title ?? "")) ?? b.people.find((p) => p.is_management)!;
      await q(c.db, "select request_action('principal', array['principal'], 'escalation', $1, $2, $3, '{}', $4, null)",
        [`Escalate unresolved: ${inv.title}`, { to_person_id: mgmt.id, subject: `Unresolved after ${inv.reopen_count + 1} rounds: ${inv.title}`, body: `Interventions tried: ${all.map((x) => `${x.title} (${x.status})`).join("; ")}. The agents cannot resolve this within their authority; a management decision is needed.` },
         "Repeated interventions failed; management must decide.", invId]);
      await act(c);
      await q(c.db, "update investigations set status = 'escalated', updated_at = now() where id = $1", [invId]);
      await event(c, "escalation", `Escalated to management after ${inv.reopen_count + 1} rounds`, {}, invId, "principal");
    }
  }
  await c.rt.enqueue("learn", "principal", { investigationId: invId, dedupe: `learn:${invId}:${inv.reopen_count}` });
};

// ======================================================================================= learn
const learn: Step = async (c) => {
  const invId = c.run.investigation_id!;
  const inv = await one<{ id: string; title: string; subject: string; domain: string; status: string; reopen_count: number; baseline: Record<string, unknown> }>(c.db,
    "select id, title, subject, domain, status, reopen_count, baseline from investigations where id = $1", [invId]);
  if (!inv) return;
  const findings = await q<{ agent: string; kind: string; statement: string; review: string }>(c.db, "select agent, kind, statement, review from findings where investigation_id = $1", [invId]);
  const ivs = await q<{ id: string; title: string; status: string; tasks_total: number; tasks_done: number }>(c.db,
    "select v.id, v.title, v.status, (select count(*)::int from actions t where t.intervention_id = v.id) tasks_total, (select count(*)::int from actions t where t.intervention_id = v.id and t.status = 'done') tasks_done from interventions v where investigation_id = $1", [invId]);
  const outcomes = await q<{ intervention_id: string; verdict: string; actual: number | null; target: number | null }>(c.db, "select intervention_id, verdict, actual, target from outcomes o join interventions v on v.id = o.intervention_id where v.investigation_id = $1 order by measured_at", [invId]);
  const { out: rawReflect, usage } = await c.reasoner.reflect({
    investigation: { id: inv.id, title: inv.title, subject: inv.subject, domain: inv.domain, detector: String(inv.baseline.detector ?? "") || null, status: inv.status, reopenCount: inv.reopen_count },
    findings, interventions: ivs.map((v) => ({ title: v.title, status: v.status, tasksTotal: v.tasks_total, tasksDone: v.tasks_done, outcomes: outcomes.filter((o) => o.intervention_id === v.id) })),
  });
  await recordUsage(c, "principal", usage);
  const out = ReflectOut.parse(rawReflect);
  for (const l of out.lessons) {
    await q(c.db, "insert into lessons(investigation_id, agent, scope, lesson, adjustment) values ($1,'principal',$2,$3,$4)", [invId, l.scope, l.lesson, l.adjustment]);
    await event(c, "lesson", `Lesson: ${l.lesson}`, l, invId, "principal");
  }
  // detectors whose cases keep failing get more attention; ones management keeps dismissing get less
  const det = String(inv.baseline.detector ?? "");
  if (det) await q(c.db, `update detector_stats set severity_adjustment = greatest(-2, least(2,
      case when dismissed >= 3 and dismissed > confirmed then -1 when failed >= 2 and failed > succeeded then 1 else 0 end)), updated_at = now() where detector = $1`, [det]);
};

export const STEPS: Record<string, Step> = { monitor, investigate, review, decide, act, verify, learn };
export const _internal = { settle, once };
void crypto;
