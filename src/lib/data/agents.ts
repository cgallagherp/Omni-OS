// Agent work attached to the records people already use (KPIs, priorities, actions, meetings),
// read from the v2 engine: investigations, the agent action ledger and interventions.
import "server-only";
import { pool, q } from "@/lib/db";
import { ACTIVE_INVESTIGATION } from "@/lib/agents/registry";
import type { Supabase } from "@/lib/supabase/server";

export interface AgentWorkItem {
  id: string;
  agent_key: string;
  title: string;
  status: string;
  severity: "low" | "medium" | "high" | "critical";
  summary: string | null;
  subject: string;
  opened_at: string;
  updated_at: string;
  resolved_at: string | null;
  next_review_at: string | null;
  outcome: { interventions: number; succeeded: number; failed: number; actionsExecuted: number };
}

const sev = (n: number): AgentWorkItem["severity"] => (n >= 5 ? "critical" : n >= 4 ? "high" : n >= 3 ? "medium" : "low");
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : (v as string | null));

/**
 * Investigations (active, and recently changed), proposals awaiting management, and an index of
 * active work by the record it concerns: plan items, metrics in the same domain, and the
 * management actions an intervention created.
 */
export async function loadAgentWork(_supabase: Supabase, _cid?: string, opts: { since?: string } = {}) {
  const since = opts.since ?? new Date(Date.now() - 14 * 86400000).toISOString();
  const db = pool("app");
  const rows = await q<Record<string, unknown>>(db, `
    select i.id, i.title, i.status, i.severity, i.summary, i.subject, i.domain, i.baseline, i.opened_at, i.updated_at, i.resolved_at, i.next_review_at,
      coalesce((select c.to_agent from commissions c where c.investigation_id = i.id order by c.created_at limit 1), 'principal') agent_key,
      (select count(*)::int from interventions v where v.investigation_id = i.id) interventions,
      (select count(*)::int from interventions v where v.investigation_id = i.id and v.status = 'succeeded') succeeded,
      (select count(*)::int from interventions v where v.investigation_id = i.id and v.status = 'failed') failed,
      (select count(*)::int from agent_actions a where a.investigation_id = i.id and a.status = 'executed' and a.category <> 'commission_investigation') executed
    from investigations i where i.status = any($1) or i.updated_at >= $2 or i.opened_at >= $2 order by i.updated_at desc limit 300`, [[...ACTIVE_INVESTIGATION], since]);
  const all: AgentWorkItem[] = rows.map((r) => ({
    id: r.id as string, agent_key: r.agent_key as string, title: r.title as string, status: r.status as string, severity: sev(Number(r.severity)),
    summary: (r.summary as string | null) ?? null, subject: r.subject as string, opened_at: iso(r.opened_at)!, updated_at: iso(r.updated_at)!,
    resolved_at: iso(r.resolved_at), next_review_at: iso(r.next_review_at),
    outcome: { interventions: Number(r.interventions), succeeded: Number(r.succeeded), failed: Number(r.failed), actionsExecuted: Number(r.executed) },
  }));
  const active = all.filter((i) => (ACTIVE_INVESTIGATION as readonly string[]).includes(i.status));
  const pending = await q<{ id: string; agent_key: string; title: string; investigation_id: string | null; created_at: string }>(db,
    "select id, agent agent_key, summary title, investigation_id, created_at::text from agent_actions where status = 'awaiting_approval' order by created_at desc");

  // index active work by the records it concerns
  const bySubject = new Map<string, AgentWorkItem[]>();
  const add = (id: string | null | undefined, i: AgentWorkItem) => { if (id) bySubject.set(id, [...(bySubject.get(id) ?? []), i]); };
  const byId = new Map(active.map((i) => [i.id, i]));
  for (const r of rows) {
    const i = byId.get(r.id as string);
    if (!i) continue;
    const b = (r.baseline ?? {}) as Record<string, unknown>;
    add(b.priorityId as string, i);
    add(b.itemId as string, i);
  }
  if (active.length) {
    const ids = active.map((i) => i.id);
    for (const a of await q<{ id: string; investigation_id: string }>(db, "select id, investigation_id from actions where investigation_id = any($1) and status = 'open'", [ids])) add(a.id, byId.get(a.investigation_id)!);
    const domains = await q<{ id: string; domain: string | null }>(db, "select id, domain from metrics where domain is not null");
    for (const i of active) {
      const dom = (rows.find((r) => r.id === i.id)?.domain as string) ?? "";
      for (const m of domains) if (m.domain === dom) add(m.id, i);
    }
  }
  return { all, active, recentlyResolved: all.filter((i) => i.status === "resolved" && (i.resolved_at ?? i.updated_at) >= since), pending, bySubject };
}
export type AgentWork = Awaited<ReturnType<typeof loadAgentWork>>;
