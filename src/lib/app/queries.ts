// Read model for the management interface (os_app role).
import "server-only";
import { one, pool, q } from "../db";

const db = () => pool("app");

export async function company() {
  return one<{ name: string; sector: string; description: string; branding: { primary: string; secondary: string; accent: string; logoText: string }; reporting: { provenance?: string } }>(db(),
    "select name, sector, description, branding, reporting from company");
}
export async function isSimulated() {
  return (await one<{ n: number }>(db(), "select count(*)::int n from data_sources where mode = 'simulated'"))!.n > 0;
}
export async function northStar() {
  return one<{ vision: string; mission: string; core_values: { name: string; description: string }[]; destination: string; horizon: string; financial_objectives: { kpi: string; label: string; target: number; by: string }[]; operating_model: string; version: number; updated_at: Date }>(db(), "select * from north_star");
}
export async function plan() {
  return q<{ id: string; key: string; kind: string; parent_id: string | null; title: string; owner: string | null; measure: string | null; kpi_key: string | null; due_date: string | null; status: string }>(db(),
    "select i.id, i.key, i.kind, i.parent_id, i.title, p.name owner, i.measure, i.kpi_key, i.due_date, i.status from flight_plan_items i left join people p on p.id = i.owner_id order by i.sort");
}
export async function milestones() {
  return q<{ id: string; item_id: string; title: string; owner: string | null; owner_id: string | null; due_date: string; original_due_date: string | null; status: string; progress_pct: number; blocker: string | null; last_update_at: Date | null }>(db(),
    "select m.id, m.item_id, m.title, p.name owner, m.owner_id, m.due_date, m.original_due_date, m.status, m.progress_pct, m.blocker, m.last_update_at from milestones m left join people p on p.id = m.owner_id order by m.due_date");
}
export interface KpiRow { key: string; name: string; domain: string; unit: string; direction: string; definition: string; owner: string | null; on_scorecard: boolean; period: string | null; actual: number | null; target: number | null; status: string | null; history: { period: string; actual: number | null }[] }
export async function kpis(): Promise<KpiRow[]> {
  return q<KpiRow>(db(), `select k.key, k.name, k.domain, k.unit, k.direction, k.definition, p.name owner, k.on_scorecard, v.period, v.actual, v.target, v.status,
      coalesce((select json_agg(json_build_object('period', h.period, 'actual', h.actual) order by h.period) from kpi_values h where h.kpi_key = k.key), '[]') history
    from kpis k left join people p on p.id = k.owner_id
    left join lateral (select * from kpi_values v where v.kpi_key = k.key order by period desc limit 1) v on true order by k.sort`);
}
export async function investigations(filter: "open" | "all" = "all") {
  return q<{ id: string; subject: string; title: string; domain: string; kind: string; severity: number; status: string; why: string | null; summary: string | null; opened_at: Date; updated_at: Date; next_review_at: Date | null; reopen_count: number; agents: string[]; actions: number; awaiting: number }>(db(),
    `select i.*, coalesce((select array_agg(distinct to_agent) from commissions c where c.investigation_id = i.id), '{}') agents,
       (select count(*)::int from actions a where a.investigation_id = i.id and a.category <> 'commission_investigation') actions,
       (select count(*)::int from actions a where a.investigation_id = i.id and a.status = 'awaiting_approval') awaiting
     from investigations i ${filter === "open" ? "where i.status not in ('resolved','dismissed')" : ""} order by (i.status in ('resolved','dismissed')), i.severity desc, i.updated_at desc`);
}
export async function investigation(id: string) {
  const inv = await one<{ id: string; subject: string; title: string; domain: string; kind: string; severity: number; status: string; why: string | null; summary: string | null; baseline: Record<string, unknown>; reasoner: string | null; opened_at: Date; resolved_at: Date | null; resolution: string | null; reopen_count: number; next_review_at: Date | null }>(db(), "select * from investigations where id = $1", [id]);
  if (!inv) return null;
  const [commissions, findings, evidence, interventions, actions, outcomes, events, observations] = await Promise.all([
    q<{ id: string; to_agent: string; requested_by: string | null; question: string; round: number; challenge: string | null; status: string; result_summary: string | null }>(db(), "select * from commissions where investigation_id = $1 order by created_at", [id]),
    q<{ id: string; agent: string; kind: string; statement: string; evidence_ids: string[]; figures: { label: string; evidenceId: string; path: string }[]; confidence: string; review: string; review_note: string | null }>(db(), "select * from findings where investigation_id = $1 order by created_at", [id]),
    q<{ id: string; agent: string; tool: string; input: unknown; output: unknown; sources: { system: string; table: string }[]; synthetic: boolean; created_at: Date }>(db(), "select * from evidence where investigation_id = $1 order by created_at", [id]),
    q<{ id: string; title: string; rationale: string; owner: string | null; priority: number; expected_outcome: { description: string; target: number; baseline: number | null; byDays: number; spec: { measure: string } }; status: string; review_at: Date | null }>(db(), "select v.*, p.name owner from interventions v left join people p on p.id = v.owner_id where investigation_id = $1 order by priority, created_at", [id]),
    q<{ id: string; intervention_id: string | null; category: string; summary: string; status: string; chain: string[]; mode_applied: string; rationale: string; decided_role: string | null; decision_note: string | null; created_at: Date }>(db(), "select * from actions where investigation_id = $1 and category <> 'commission_investigation' order by created_at", [id]),
    q<{ intervention_id: string; measured_at: Date; measure: string; baseline: number | null; actual: number | null; target: number | null; verdict: string; activity: { total: number; done: number } }>(db(), "select o.* from outcomes o join interventions v on v.id = o.intervention_id where v.investigation_id = $1 order by measured_at", [id]),
    q<{ id: number; at: Date; agent: string | null; type: string; summary: string }>(db(), "select id, at, agent, type, summary from events where investigation_id = $1 order by id", [id]),
    q<{ detector: string; title: string; severity: number; disposition: string | null; disposition_reason: string | null; observed_at: Date }>(db(), "select detector, title, severity, disposition, disposition_reason, observed_at from observations where investigation_id = $1 order by observed_at", [id]),
  ]);
  return { inv, commissions, findings, evidence, interventions, actions, outcomes, events, observations };
}
export async function pendingDecisions() {
  return q<{ id: string; category: string; summary: string; payload: Record<string, unknown>; payload_hash: string; rationale: string; chain: string[]; created_at: Date; investigation_id: string | null; investigation: string | null; intervention: string | null; level: number; category_name: string; approver_roles: string[] }>(db(),
    `select a.*, i.title investigation, v.title intervention, c.level, c.name category_name, c.approver_roles from actions a join action_categories c on c.key = a.category
     left join investigations i on i.id = a.investigation_id left join interventions v on v.id = a.intervention_id where a.status = 'awaiting_approval' order by a.created_at`);
}
export async function decidedRecently() {
  return q<{ id: string; category: string; summary: string; status: string; decided_at: Date | null; decided_by_name: string | null; decision_note: string | null; mode_applied: string; investigation_id: string | null }>(db(),
    `select a.id, a.category, a.summary, a.status, a.decided_at, u.name decided_by_name, a.decision_note, a.mode_applied, a.investigation_id from actions a left join users u on u.id = a.decided_by
     where a.category <> 'commission_investigation' and (a.decided_at is not null or a.status = 'blocked') order by coalesce(a.decided_at, a.created_at) desc limit 30`);
}
export async function interventionsList() {
  return q<{ id: string; title: string; status: string; owner: string | null; priority: number; review_at: Date | null; expected_outcome: { description: string; target: number; baseline: number | null }; investigation_id: string; investigation: string; tasks_total: number; tasks_done: number; last_verdict: string | null; last_actual: number | null }>(db(),
    `select v.id, v.title, v.status, p.name owner, v.priority, v.review_at, v.expected_outcome, v.investigation_id, i.title investigation,
       (select count(*)::int from tasks t where t.intervention_id = v.id) tasks_total, (select count(*)::int from tasks t where t.intervention_id = v.id and t.status = 'done') tasks_done,
       o.verdict last_verdict, o.actual last_actual
     from interventions v join investigations i on i.id = v.investigation_id left join people p on p.id = v.owner_id
     left join lateral (select verdict, actual from outcomes o where o.intervention_id = v.id order by measured_at desc limit 1) o on true
     order by (v.status in ('succeeded','failed','abandoned')), v.priority, v.created_at desc`);
}
export async function tasks(personId?: string | null) {
  return q<{ id: string; title: string; detail: string | null; owner: string | null; owner_id: string | null; due_date: string | null; status: string; created_by_agent: string | null; investigation_id: string | null; completion_note: string | null }>(db(),
    `select t.*, p.name owner from tasks t left join people p on p.id = t.owner_id ${personId ? "where t.owner_id = $1" : ""} order by (t.status in ('done','cancelled')), t.due_date nulls last`, personId ? [personId] : []);
}
export async function messagesFor(personId: string | null, role: string) {
  return q<{ id: string; subject: string; body: string; kind: string; from_agent: string | null; created_at: Date; reply: string | null; investigation_id: string | null; to_name: string | null }>(db(),
    `select m.*, p.name to_name from messages m left join people p on p.id = m.to_person_id where m.to_person_id = $1 or m.to_role = $2 or ($2 in ('ceo','owner_admin') and m.kind = 'escalation') order by m.created_at desc limit 50`, [personId, role]);
}
export async function outcomesList() {
  return q<{ title: string; investigation: string; investigation_id: string; measured_at: Date; measure: string; baseline: number | null; actual: number | null; target: number | null; verdict: string; activity: { total: number; done: number }; status: string; spec: string }>(db(),
    `select v.title, i.title investigation, i.id investigation_id, o.measured_at, o.measure, v.expected_outcome->'spec'->>'measure' spec, o.baseline, o.actual, o.target, o.verdict, o.activity, v.status
     from outcomes o join interventions v on v.id = o.intervention_id join investigations i on i.id = v.investigation_id order by o.measured_at desc`);
}
export async function lessons() {
  return q<{ scope: string; lesson: string; created_at: Date }>(db(), "select scope, lesson, created_at from lessons where active order by created_at desc limit 30");
}
export async function agents() {
  return q<{ key: string; name: string; kind: string; remit: string; objectives: string[]; enabled: boolean; data_domains: string[]; tools: string[]; daily_budget_pence: number; open_cases: number; findings: number; spend_today: number }>(db(),
    `select a.*, (select count(distinct c.investigation_id)::int from commissions c join investigations i on i.id = c.investigation_id where c.to_agent = a.key and i.status not in ('resolved','dismissed')) open_cases,
       (select count(*)::int from findings f where f.agent = a.key) findings,
       (select coalesce(sum(cost_micro_gbp),0)::bigint from usage u where u.agent = a.key and u.at > current_date) spend_today
     from agents a order by a.kind desc, a.name`);
}
export async function authorityMatrix() {
  const cats = await q<{ key: string; level: number; name: string; description: string; max_mode: string; approver_roles: string[] }>(db(), "select * from action_categories order by level, key");
  const pols = await q<{ agent_key: string; category: string; mode: string }>(db(), "select agent_key, category, mode from authority_policies");
  return { cats, pols };
}
export async function runtimeHealth() {
  return one<{ paused: boolean; reasoner: string; default_model: string; daily_budget_pence: number; monthly_budget_pence: number; monitor_interval_minutes: number; last_beat: Date | null; beat_age_min: number | null; queued: number; failed: number; spend_today: number; spend_month: number; last_monitor: Date | null }>(db(),
    `select s.*, (select max(beat_at) from worker_heartbeats) last_beat, (select extract(epoch from now() - max(beat_at)) / 60 from worker_heartbeats)::float8 beat_age_min, (select count(*)::int from runs where status in ('queued','deferred','running')) queued,
       (select count(*)::int from runs where status = 'failed') failed, (select coalesce(sum(cost_micro_gbp),0)::bigint from usage where at > current_date) spend_today,
       (select coalesce(sum(cost_micro_gbp),0)::bigint from usage where at > date_trunc('month', now())) spend_month, (select max(updated_at) from runs where kind = 'monitor' and status = 'done') last_monitor
     from runtime_settings s`);
}
export async function dataSources() {
  return q<{ key: string; name: string; provider: string; domains: string[]; mode: string; status: string; last_sync_at: Date | null; write_approved_by: string | null }>(db(), "select key, name, provider, domains, mode, status, last_sync_at, write_approved_by from data_sources order by name");
}
export async function users() {
  return q<{ id: string; email: string; name: string; role: string; active: boolean; last_login_at: Date | null }>(db(), "select id, email, name, role, active, last_login_at from users order by name");
}
export async function roles() { return q<{ key: string; name: string; description: string }>(db(), "select key, name, description from roles order by key"); }
export async function people() { return q<{ id: string; name: string; title: string | null }>(db(), "select id, name, title from people where active order by name"); }
export async function playbooks() {
  return q<{ id: string; acquisition: string; acquisition_id: string; version: number; status: string; content: { summary: string; workstreams: string[]; items: { key: string; workstream: string; title: string; owner_role: string; due_date: string; human_only: boolean; basis: string; completion_criteria: string; citations: { passage_id: string; quote: string }[]; depends_on: string[] }[]; risks: { risk: string }[] }; generated_by: string; created_at: Date }>(db(),
    "select p.*, a.name acquisition from integration_playbooks p join acquisitions a on a.id = p.acquisition_id order by p.created_at desc");
}
export async function integrationItems() {
  return q<{ id: string; acquisition: string; key: string; workstream: string; title: string; owner: string | null; due_date: string; status: string; criteria_verified: boolean; human_only: boolean; depends_on: string[] }>(db(),
    "select i.*, a.name acquisition, p.name owner from integration_items i join acquisitions a on a.id = i.acquisition_id left join people p on p.id = i.owner_id order by i.due_date");
}
export async function counts() {
  return one<{ decisions: number; open: number; active: number; tasks: number }>(db(), `select (select count(*)::int from actions where status = 'awaiting_approval') decisions,
     (select count(*)::int from investigations where status not in ('resolved','dismissed')) open, (select count(*)::int from interventions where status = 'active') active,
     (select count(*)::int from tasks where status in ('open','in_progress')) tasks`);
}
export async function recentActivity(limit = 25) {
  return q<{ id: number; at: Date; agent: string | null; type: string; summary: string; investigation_id: string | null }>(db(),
    "select id, at, agent, type, summary, investigation_id from events where type not in ('tool') order by id desc limit $1", [limit]);
}
