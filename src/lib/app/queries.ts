// Read model for the management interface over the v2 engine (os_app role).
// Agent work: investigations, observations, commissions, evidence, findings, interventions,
// the authorised-action ledger (agent_actions), outcomes, lessons and the events ledger.
// Management actions (tasks) are the operating model's `actions`; people are `crew_members`.
import "server-only";
import { one, pool, q } from "../db";

const db = () => pool("app");

export async function isSimulated() {
  return (await one<{ n: number }>(db(), "select count(*)::int n from data_sources where mode = 'simulated'"))!.n > 0;
}

// ---- Investigations -------------------------------------------------------------------------
export interface InvestigationRow {
  id: string; subject: string; title: string; domain: string; kind: string; severity: number; status: string; why: string | null; summary: string | null;
  opened_at: Date; updated_at: Date; resolved_at: Date | null; next_review_at: Date | null; reopen_count: number; agents: string[]; actions: number; awaiting: number;
}
export async function investigations(filter: "open" | "all" = "all", agent?: string) {
  const where: string[] = [];
  const params: unknown[] = [];
  if (filter === "open") where.push("i.status not in ('resolved','dismissed')");
  if (agent && agent !== "principal") { params.push(agent); where.push(`exists (select 1 from commissions c where c.investigation_id = i.id and c.to_agent = $${params.length})`); }
  return q<InvestigationRow>(db(),
    `select i.id, i.subject, i.title, i.domain, i.kind, i.severity, i.status, i.why, i.summary, i.opened_at, i.updated_at, i.resolved_at, i.next_review_at, i.reopen_count,
       coalesce((select array_agg(distinct c.to_agent) from commissions c where c.investigation_id = i.id), '{}') agents,
       (select count(*)::int from agent_actions a where a.investigation_id = i.id and a.category <> 'commission_investigation') actions,
       (select count(*)::int from agent_actions a where a.investigation_id = i.id and a.status = 'awaiting_approval') awaiting
     from investigations i ${where.length ? `where ${where.join(" and ")}` : ""}
     order by (i.status in ('resolved','dismissed')), i.severity desc, i.updated_at desc`, params);
}

export interface Commission { id: string; investigation_id: string; to_agent: string; from_agent: string; requested_by: string | null; question: string; round: number; challenge: string | null; status: string; result_summary: string | null; requests: { agent: string; reason: string; question: string }[]; created_at: Date; completed_at: Date | null }
export interface FindingRow { id: string; commission_id: string | null; agent: string; kind: "confirmed" | "hypothesis" | "missing"; statement: string; evidence_ids: string[]; figures: { label: string; evidenceId: string; path: string }[]; confidence: string; review: string; review_note: string | null; created_at: Date }
export interface EvidenceRow { id: string; agent: string; tool: string; input: unknown; output: unknown; sources: { system: string; table: string }[]; synthetic: boolean; created_at: Date }
export interface ExpectedOutcome { description: string; target: number; baseline: number | null; byDays: number; direction?: string; spec: { measure: string } }
export interface InterventionRow { id: string; title: string; rationale: string; owner: string | null; priority: number; expected_outcome: ExpectedOutcome; status: string; review_at: Date | null; created_at: Date }
export interface AgentActionRow { id: string; intervention_id: string | null; agent: string; category: string; category_name: string; level: number; summary: string; payload: Record<string, unknown>; payload_hash: string; status: string; chain: string[]; mode_applied: string; rationale: string; evidence_ids: string[]; decided_by_name: string | null; decided_role: string | null; decided_at: Date | null; decision_note: string | null; approver_roles: string[]; created_at: Date; executed_at: Date | null; investigation_id: string | null }
export interface OutcomeRow { intervention_id: string; measured_at: Date; measure: string; baseline: number | null; actual: number | null; target: number | null; verdict: string; activity: { total?: number; done?: number }; note: string | null }
export interface EventRow { id: number; at: Date; agent: string | null; type: string; summary: string; investigation_id: string | null; data: Record<string, unknown> }
export interface ObservationRow { id: string; detector: string; title: string; severity: number; kind: string; materiality: Record<string, unknown>; disposition: string | null; disposition_reason: string | null; observed_at: Date }
export interface TaskRow { id: string; title: string; description: string | null; owner: string | null; owner_id: string; due_date: string | null; status: string; created_by_agent: string | null; investigation_id: string | null; intervention_id: string | null; completion_note: string | null }

const ACTION_COLS = `a.id, a.intervention_id, a.agent, a.category, c.name category_name, c.level, a.summary, a.payload, a.payload_hash, a.status, a.chain, a.mode_applied, a.rationale,
  a.evidence_ids, u.name decided_by_name, a.decided_role, a.decided_at, a.decision_note, c.approver_roles, a.created_at, a.executed_at, a.investigation_id`;
const ACTION_FROM = "agent_actions a join action_categories c on c.key = a.category left join users u on u.id = a.decided_by";

export async function investigation(id: string) {
  const inv = await one<{ id: string; subject: string; title: string; domain: string; kind: string; severity: number; status: string; why: string | null; summary: string | null; baseline: Record<string, unknown>; reasoner: string | null; lead_agent: string; opened_at: Date; resolved_at: Date | null; resolution: string | null; reopen_count: number; next_review_at: Date | null; updated_at: Date }>(db(),
    "select * from investigations where id = $1", [id]);
  if (!inv) return null;
  const [commissions, findings, evidence, interventions, actions, outcomes, events, observations, tasks, messages] = await Promise.all([
    q<Commission>(db(), "select * from commissions where investigation_id = $1 order by created_at", [id]),
    q<FindingRow>(db(), "select * from findings where investigation_id = $1 order by created_at", [id]),
    q<EvidenceRow>(db(), "select id, agent, tool, input, output, sources, synthetic, created_at from evidence where investigation_id = $1 order by created_at", [id]),
    q<InterventionRow>(db(), "select v.id, v.title, v.rationale, p.full_name owner, v.priority, v.expected_outcome, v.status, v.review_at, v.created_at from interventions v left join crew_members p on p.id = v.owner_id where v.investigation_id = $1 order by v.priority, v.created_at", [id]),
    q<AgentActionRow>(db(), `select ${ACTION_COLS} from ${ACTION_FROM} where a.investigation_id = $1 and a.category <> 'commission_investigation' order by a.created_at`, [id]),
    q<OutcomeRow>(db(), "select o.intervention_id, o.measured_at, o.measure, o.baseline, o.actual, o.target, o.verdict, o.activity, o.note from outcomes o join interventions v on v.id = o.intervention_id where v.investigation_id = $1 order by o.measured_at", [id]),
    q<EventRow>(db(), "select id, at, agent, type, summary, investigation_id, data from events where investigation_id = $1 order by id", [id]),
    q<ObservationRow>(db(), "select id, detector, title, severity, kind, materiality, disposition, disposition_reason, observed_at from observations where investigation_id = $1 order by observed_at", [id]),
    q<TaskRow>(db(), "select t.id, t.title, t.description, p.full_name owner, t.owner_id, t.due_date, t.status::text status, t.created_by_agent, t.investigation_id, t.intervention_id, t.completion_note from actions t left join crew_members p on p.id = t.owner_id where t.investigation_id = $1 order by t.created_at", [id]),
    q<{ id: string; subject: string; kind: string; to_name: string | null; to_role: string | null; created_at: Date; reply: string | null; replied_at: Date | null }>(db(),
      "select m.id, m.subject, m.kind, p.full_name to_name, m.to_role, m.created_at, m.reply, m.replied_at from messages m left join crew_members p on p.id = m.to_person_id where m.investigation_id = $1 order by m.created_at", [id]),
  ]);
  return { inv, commissions, findings, evidence, interventions, actions, outcomes, events, observations, tasks, messages };
}

// ---- Decisions -------------------------------------------------------------------------------
export type DecisionRow = AgentActionRow & { investigation: string | null; intervention: string | null };
export async function pendingDecisions() {
  return q<DecisionRow>(db(),
    `select ${ACTION_COLS}, i.title investigation, v.title intervention from ${ACTION_FROM}
     left join investigations i on i.id = a.investigation_id left join interventions v on v.id = a.intervention_id
     where a.status = 'awaiting_approval' order by a.created_at`);
}
export async function decidedRecently(limit = 40) {
  return q<DecisionRow>(db(),
    `select ${ACTION_COLS}, i.title investigation, v.title intervention from ${ACTION_FROM}
     left join investigations i on i.id = a.investigation_id left join interventions v on v.id = a.intervention_id
     where a.category <> 'commission_investigation' and (a.decided_at is not null or a.status in ('blocked','stale'))
     order by coalesce(a.decided_at, a.created_at) desc limit $1`, [limit]);
}
export async function pendingCount() {
  return (await one<{ n: number }>(db(), "select count(*)::int n from agent_actions where status = 'awaiting_approval'"))!.n;
}

// ---- Outcomes and lessons --------------------------------------------------------------------
export async function interventionsList() {
  return q<{ id: string; title: string; status: string; owner: string | null; priority: number; review_at: Date | null; expected_outcome: ExpectedOutcome; investigation_id: string; investigation: string; tasks_total: number; tasks_done: number; last_verdict: string | null; last_actual: number | null; last_measured: Date | null }>(db(),
    `select v.id, v.title, v.status, p.full_name owner, v.priority, v.review_at, v.expected_outcome, v.investigation_id, i.title investigation,
       (select count(*)::int from actions t where t.intervention_id = v.id) tasks_total,
       (select count(*)::int from actions t where t.intervention_id = v.id and t.status = 'done') tasks_done,
       o.verdict last_verdict, o.actual last_actual, o.measured_at last_measured
     from interventions v join investigations i on i.id = v.investigation_id left join crew_members p on p.id = v.owner_id
     left join lateral (select verdict, actual, measured_at from outcomes o where o.intervention_id = v.id order by measured_at desc limit 1) o on true
     order by (v.status in ('succeeded','failed','abandoned')), v.priority, v.created_at desc`);
}
export async function outcomesList() {
  return q<{ title: string; investigation: string; investigation_id: string; measured_at: Date; measure: string; baseline: number | null; actual: number | null; target: number | null; verdict: string; activity: { total?: number; done?: number }; status: string; spec: string | null; note: string | null }>(db(),
    `select v.title, i.title investigation, i.id investigation_id, o.measured_at, o.measure, v.expected_outcome->'spec'->>'measure' spec, o.baseline, o.actual, o.target, o.verdict, o.activity, v.status, o.note
     from outcomes o join interventions v on v.id = o.intervention_id join investigations i on i.id = v.investigation_id order by o.measured_at desc`);
}
export async function lessons(limit = 40) {
  return q<{ id: string; agent: string; scope: string; lesson: string; created_at: Date; investigation_id: string | null }>(db(),
    "select id, agent, scope, lesson, created_at, investigation_id from lessons where active order by created_at desc limit $1", [limit]);
}
export async function detectorStats() {
  return q<{ detector: string; opened: number; confirmed: number; dismissed: number; succeeded: number; failed: number; severity_adjustment: number }>(db(), "select * from detector_stats order by opened desc");
}

// ---- Agents, authority, runtime --------------------------------------------------------------
export interface AgentRow { key: string; name: string; kind: string; remit: string; objectives: string[]; enabled: boolean; data_domains: string[]; tools: string[]; daily_budget_pence: number; max_steps: number; model: string | null; updated_at: Date; updated_by_name: string | null; open_cases: number; findings: number; spend_today: number; spend_month: number; last_event: Date | null }
export async function agents() {
  return q<AgentRow>(db(),
    `select a.key, a.name, a.kind, a.remit, a.objectives, a.enabled, a.data_domains, a.tools, a.daily_budget_pence, a.max_steps, a.model, a.updated_at, u.name updated_by_name,
       case when a.kind = 'principal' then (select count(*)::int from investigations i where i.status not in ('resolved','dismissed'))
            else (select count(distinct c.investigation_id)::int from commissions c join investigations i on i.id = c.investigation_id where c.to_agent = a.key and i.status not in ('resolved','dismissed')) end open_cases,
       (select count(*)::int from findings f where f.agent = a.key) findings,
       (select coalesce(sum(cost_micro_gbp),0)::bigint from usage s where s.agent = a.key and s.at >= current_date) spend_today,
       (select coalesce(sum(cost_micro_gbp),0)::bigint from usage s where s.agent = a.key and s.at >= date_trunc('month', now())) spend_month,
       (select max(at) from events e where e.agent = a.key) last_event
     from agents a left join users u on u.id = a.updated_by order by a.kind, a.name`);
}
export async function authorityMatrix() {
  const cats = await q<{ key: string; level: number; name: string; description: string; max_mode: string; approver_roles: string[] }>(db(), "select * from action_categories order by level, key");
  const pols = await q<{ agent_key: string; category: string; mode: string; limits: Record<string, unknown> }>(db(), "select agent_key, category, mode, limits from authority_policies");
  return { cats, pols };
}
export async function runtimeHealth() {
  return one<{ paused: boolean; reasoner: string; default_model: string; daily_budget_pence: number; monthly_budget_pence: number; monitor_interval_minutes: number; last_beat: Date | null; beat_age_min: number | null; workers: number; queued: number; running: number; deferred: number; failed: number; spend_today: number; spend_month: number; last_monitor: Date | null; last_error: string | null }>(db(),
    `select s.paused, s.reasoner, s.default_model, s.daily_budget_pence, s.monthly_budget_pence, s.monitor_interval_minutes,
       (select max(beat_at) from worker_heartbeats) last_beat, (select extract(epoch from now() - max(beat_at)) / 60 from worker_heartbeats)::float8 beat_age_min,
       (select count(*)::int from worker_heartbeats where beat_at > now() - interval '10 minutes') workers,
       (select count(*)::int from runs where status = 'queued') queued, (select count(*)::int from runs where status in ('running','waiting')) running,
       (select count(*)::int from runs where status = 'deferred') deferred, (select count(*)::int from runs where status = 'failed') failed,
       (select coalesce(sum(cost_micro_gbp),0)::bigint from usage where at >= current_date) spend_today,
       (select coalesce(sum(cost_micro_gbp),0)::bigint from usage where at >= date_trunc('month', now())) spend_month,
       (select max(updated_at) from runs where kind = 'monitor' and status = 'done') last_monitor,
       (select last_error from runs where status = 'failed' order by updated_at desc limit 1) last_error
     from runtime_settings s`);
}
export async function failedRuns(limit = 10) {
  return q<{ id: string; kind: string; agent: string; investigation_id: string | null; attempts: number; last_error: string | null; updated_at: Date }>(db(),
    "select id, kind, agent, investigation_id, attempts, last_error, updated_at from runs where status = 'failed' order by updated_at desc limit $1", [limit]);
}
export async function dataSources() {
  return q<{ key: string; name: string; provider: string; domains: string[]; mode: string; status: string; last_sync_at: Date | null; last_error: string | null; write_approved_by: string | null; write_approved_at: Date | null }>(db(),
    "select key, name, provider, domains, mode, status, last_sync_at, last_error, write_approved_by, write_approved_at from data_sources order by name");
}
export async function configHistory(limit = 20) {
  return q<{ id: number; actor: string; actor_name: string | null; entity_type: string; action: string; changes: Record<string, unknown>; created_at: Date }>(db(),
    `select l.id, l.actor, u.name actor_name, l.entity_type, l.action, l.changes, l.created_at from audit_log l left join users u on u.id = l.actor_id
     where l.entity_type in ('agents','authority_policies','runtime_settings','data_sources') order by l.id desc limit $1`, [limit]);
}

// ---- People, users, requests -----------------------------------------------------------------
export async function users() {
  return q<{ id: string; email: string; name: string; role: string; active: boolean; last_login_at: Date | null; created_at: Date; person_id: string | null; title: string | null }>(db(),
    "select u.id, u.email, u.name, u.role, u.active, u.last_login_at, u.created_at, u.person_id, p.title from users u left join crew_members p on p.id = u.person_id order by u.active desc, u.name");
}
export async function roles() { return q<{ key: string; name: string; description: string | null }>(db(), "select key, name, description from roles order by key"); }
export async function people() { return q<{ id: string; name: string; title: string | null }>(db(), "select id, full_name name, title from crew_members where active order by full_name"); }

export async function tasks(opts: { personId?: string | null; agentOnly?: boolean; open?: boolean } = {}) {
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.personId) { params.push(opts.personId); where.push(`t.owner_id = $${params.length}`); }
  if (opts.agentOnly) where.push("t.created_by_agent is not null");
  if (opts.open) where.push("t.status = 'open'");
  return q<TaskRow>(db(),
    `select t.id, t.title, t.description, p.full_name owner, t.owner_id, t.due_date, t.status::text status, t.created_by_agent, t.investigation_id, t.intervention_id, t.completion_note
     from actions t left join crew_members p on p.id = t.owner_id ${where.length ? `where ${where.join(" and ")}` : ""}
     order by (t.status in ('done','cancelled')), t.due_date nulls last limit 200`, params);
}
export interface MessageRow { id: string; subject: string; body: string; kind: string; from_agent: string | null; created_at: Date; read_at: Date | null; reply: string | null; replied_at: Date | null; investigation_id: string | null; action_id: string | null; to_name: string | null; to_role: string | null }
/** Agent requests addressed to a person or to their role. */
export async function messagesFor(personId: string | null, role: string) {
  return q<MessageRow>(db(),
    `select m.id, m.subject, m.body, m.kind, m.from_agent, m.created_at, m.read_at, m.reply, m.replied_at, m.investigation_id, m.action_id, p.full_name to_name, m.to_role
     from messages m left join crew_members p on p.id = m.to_person_id
     where m.to_person_id = $1 or m.to_role = $2 or ($2 in ('ceo','owner_admin') and m.to_role = 'management')
     order by m.created_at desc limit 100`, [personId, role]);
}

// ---- Activity --------------------------------------------------------------------------------
export async function recentActivity(opts: { limit?: number; agent?: string; type?: string; search?: string; includeTools?: boolean } = {}) {
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.agent === "management") where.push("e.agent is null");
  else if (opts.agent) { params.push(opts.agent); where.push(`e.agent = $${params.length}`); }
  if (opts.type) { params.push(opts.type); where.push(`e.type = $${params.length}`); }
  else if (!opts.includeTools) where.push("e.type <> 'tool'");
  if (opts.search) { params.push(`%${opts.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`); where.push(`(e.summary ilike $${params.length} or i.title ilike $${params.length})`); }
  params.push(opts.limit ?? 50);
  return q<EventRow & { investigation: string | null }>(db(),
    `select e.id, e.at, e.agent, e.type, e.summary, e.investigation_id, e.data, i.title investigation from events e left join investigations i on i.id = e.investigation_id
     ${where.length ? `where ${where.join(" and ")}` : ""} order by e.id desc limit $${params.length}`, params);
}
export async function eventTypes() {
  return (await q<{ type: string }>(db(), "select distinct type from events order by type")).map((r) => r.type);
}
export async function counts() {
  return one<{ decisions: number; open: number; monitoring: number; escalated: number; active: number; tasks: number; resolved30: number; failed: number }>(db(), `select
     (select count(*)::int from agent_actions where status = 'awaiting_approval') decisions,
     (select count(*)::int from investigations where status not in ('resolved','dismissed')) open,
     (select count(*)::int from investigations where status = 'monitoring') monitoring,
     (select count(*)::int from investigations where status = 'escalated') escalated,
     (select count(*)::int from interventions where status = 'active') active,
     (select count(*)::int from actions where status = 'open' and created_by_agent is not null) tasks,
     (select count(*)::int from investigations where status = 'resolved' and resolved_at > now() - interval '30 days') resolved30,
     (select count(*)::int from runs where status = 'failed') + (select count(*)::int from agent_actions where status in ('blocked','failed') and created_at > now() - interval '30 days') failed`);
}

// ---- Integration (playbooks and items) -------------------------------------------------------
export async function playbooks() {
  return q<{ id: string; acquisition: string; acquisition_id: string; version: number; status: string; content: { summary: string; workstreams: string[]; items: { key: string; workstream: string; title: string; owner_role: string; due_date: string; human_only: boolean; basis: string; completion_criteria: string; citations: { passage_id: string; quote: string }[]; depends_on: string[] }[]; risks: { risk: string }[] }; generated_by: string; created_at: Date }>(db(),
    "select p.*, a.name acquisition from integration_playbooks p join acquisitions a on a.id = p.acquisition_id order by p.created_at desc");
}
export async function integrationItems() {
  return q<{ id: string; acquisition: string; key: string; workstream: string; title: string; owner: string | null; due_date: string; status: string; criteria_verified: boolean; human_only: boolean; depends_on: string[] }>(db(),
    "select i.*, a.name acquisition, p.full_name owner from integration_items i join acquisitions a on a.id = i.acquisition_id left join crew_members p on p.id = i.owner_id order by i.due_date");
}

// ---- One agent -------------------------------------------------------------------------------
export async function agentFindings(agent: string, limit = 10) {
  const findings = await q<FindingRow & { investigation_id: string; investigation: string }>(db(),
    "select f.*, i.title investigation from findings f join investigations i on i.id = f.investigation_id where f.agent = $1 order by f.created_at desc limit $2", [agent, limit]);
  const ids = [...new Set(findings.flatMap((f) => f.figures.map((g) => g.evidenceId)))];
  const evidence = ids.length ? await q<EvidenceRow>(db(), "select id, agent, tool, input, output, sources, synthetic, created_at from evidence where id = any($1::uuid[])", [ids]) : [];
  return { findings, evidence };
}
export async function agentActions(agent: string, limit = 12) {
  return q<DecisionRow>(db(),
    `select ${ACTION_COLS}, i.title investigation, v.title intervention from ${ACTION_FROM}
     left join investigations i on i.id = a.investigation_id left join interventions v on v.id = a.intervention_id
     where (a.agent = $1 or $1 = any(a.chain)) and a.category <> 'commission_investigation' order by (a.status = 'awaiting_approval') desc, a.created_at desc limit $2`, [agent, limit]);
}
export async function agentCommissions(agent: string, limit = 12) {
  return q<Commission & { investigation: string; investigation_status: string }>(db(),
    `select c.*, i.title investigation, i.status investigation_status from commissions c join investigations i on i.id = c.investigation_id
     where c.to_agent = $1 order by c.created_at desc limit $2`, [agent, limit]);
}
