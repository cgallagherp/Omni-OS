// Operations people perform in the management interface. Every function runs as the os_app
// database role, checks the signed-in user's permission, validates input, and records the user
// as the audit actor. Authority-sensitive decisions are made by database functions
// (decide_action, approve_playbook) that re-check the user's role themselves.
import { z } from "zod";
import { one, q, tx } from "../db";
import type pg from "pg";

export class PermissionError extends Error {}

export async function permissionsOf(c: pg.ClientBase | pg.Pool, userId: string): Promise<Set<string>> {
  const rows = await q<{ permission: string }>(c, "select rp.permission from users u join role_permissions rp on rp.role = u.role where u.id = $1 and u.active", [userId]);
  return new Set(rows.map((r) => r.permission));
}

async function as<T>(userId: string, permission: string, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  return tx("app", async (c) => {
    const perms = await permissionsOf(c, userId);
    if (!perms.has(permission)) throw new PermissionError(`You do not have permission to ${permission.replace("_", " ")}`);
    return fn(c);
  }, `user:${userId}`);
}

const uuid = z.string().uuid();

export async function decideAction(userId: string, input: { actionId: string; decision: "approved" | "rejected"; note?: string; payloadHash: string }) {
  const i = z.object({ actionId: uuid, decision: z.enum(["approved", "rejected"]), note: z.string().max(2000).optional(), payloadHash: z.string().length(64) }).parse(input);
  return as(userId, "approve_actions", (c) => one<{ id: string; status: string }>(c, "select id, status from decide_action($1,$2,$3,$4,$5)", [i.actionId, userId, i.decision, i.note ?? null, i.payloadHash]));
}

/** Management actions (the operating model's `actions`), including those agents created. */
export async function updateTask(userId: string, input: { taskId: string; status: "open" | "in_progress" | "done" | "cancelled"; note?: string }) {
  const i = z.object({ taskId: uuid, status: z.enum(["open", "in_progress", "done", "cancelled"]).transform((v) => (v === "in_progress" ? "open" : v)), note: z.string().max(4000).optional() }).parse(input);
  return as(userId, "update_tasks", (c) => one(c, `update actions set status = $2::action_status, completion_note = coalesce($3, completion_note),
      completed_at = case when $2 = 'done' then now() else null end, updated_at = now() where id = $1 returning id, status`, [i.taskId, i.status, i.note ?? null]));
}

export async function replyToMessage(userId: string, input: { messageId: string; reply: string }) {
  const i = z.object({ messageId: uuid, reply: z.string().min(1).max(4000) }).parse(input);
  return as(userId, "update_tasks", (c) => one(c, "update messages set reply = $2, replied_at = now(), read_at = coalesce(read_at, now()) where id = $1 returning id", [i.messageId, i.reply]));
}

export async function updateMilestone(userId: string, input: { milestoneId: string; status?: string; progress?: number; blocker?: string | null }) {
  const i = z.object({ milestoneId: uuid, status: z.enum(["not_started", "in_progress", "blocked", "done", "cancelled"]).optional(), progress: z.number().int().min(0).max(100).optional(), blocker: z.string().max(500).nullable().optional() }).parse(input);
  return as(userId, "update_tasks", (c) => one(c, `update priority_milestones set status = coalesce($2, status), progress_pct = coalesce($3, progress_pct),
      blocker = case when $4::boolean then $5 else blocker end, last_update_at = now()
      where id = $1 returning id`, [i.milestoneId, i.status ?? null, i.progress ?? null, i.blocker !== undefined, i.blocker ?? null]));
}

export async function updateIntegrationItem(userId: string, input: { itemId: string; status?: string; criteriaVerified?: boolean }) {
  const i = z.object({ itemId: uuid, status: z.enum(["not_started", "in_progress", "blocked", "done", "cancelled"]).optional(), criteriaVerified: z.boolean().optional() }).parse(input);
  return as(userId, "update_tasks", (c) => one(c, "update integration_items set status = coalesce($2, status), criteria_verified = coalesce($3, criteria_verified), last_update_at = now() where id = $1 returning id", [i.itemId, i.status ?? null, i.criteriaVerified ?? null]));
}

export async function approvePlaybook(userId: string, playbookId: string) {
  uuid.parse(playbookId);
  return as(userId, "approve_integration", async (c) => (await one<{ n: number }>(c, "select approve_playbook($1,$2) n", [playbookId, userId]))!.n);
}

export async function updateAgent(userId: string, input: { key: string; enabled?: boolean; objectives?: string[]; dailyBudgetPence?: number }) {
  const i = z.object({ key: z.string(), enabled: z.boolean().optional(), objectives: z.array(z.string().min(5).max(400)).min(1).max(10).optional(), dailyBudgetPence: z.number().int().min(0).max(1_000_000).optional() }).parse(input);
  return as(userId, "configure_agents", (c) => one(c, `update agents set enabled = coalesce($2, enabled), objectives = coalesce($3, objectives),
      daily_budget_pence = coalesce($4, daily_budget_pence), updated_by = $5, updated_at = now() where key = $1 returning key`, [i.key, i.enabled ?? null, i.objectives ?? null, i.dailyBudgetPence ?? null, userId]));
}

export async function setAuthority(userId: string, input: { agent: string; category: string; mode: "off" | "approval" | "auto" }) {
  const i = z.object({ agent: z.string(), category: z.string(), mode: z.enum(["off", "approval", "auto"]) }).parse(input);
  return as(userId, "configure_authority", (c) => one(c, `insert into authority_policies(agent_key, category, mode, updated_by) values ($1,$2,$3,$4)
      on conflict (agent_key, category) do update set mode = excluded.mode, updated_by = excluded.updated_by, updated_at = now() returning agent_key`, [i.agent, i.category, i.mode, userId]));
}

export async function setRuntime(userId: string, input: { paused?: boolean; reasoner?: "rules" | "claude"; dailyBudgetPence?: number; monthlyBudgetPence?: number }) {
  const i = z.object({ paused: z.boolean().optional(), reasoner: z.enum(["rules", "claude"]).optional(), dailyBudgetPence: z.number().int().min(0).optional(), monthlyBudgetPence: z.number().int().min(0).optional() }).parse(input);
  return as(userId, "configure_agents", (c) => one(c, `update runtime_settings set paused = coalesce($1, paused), reasoner = coalesce($2, reasoner),
      daily_budget_pence = coalesce($3, daily_budget_pence), monthly_budget_pence = coalesce($4, monthly_budget_pence), updated_at = now() returning paused`, [i.paused ?? null, i.reasoner ?? null, i.dailyBudgetPence ?? null, i.monthlyBudgetPence ?? null]));
}

export async function dismissInvestigation(userId: string, input: { investigationId: string; reason: string }) {
  const i = z.object({ investigationId: uuid, reason: z.string().min(5).max(1000) }).parse(input);
  return as(userId, "approve_actions", async (c) => {
    const inv = await one<{ detector: string | null }>(c, "update investigations set status = 'dismissed', resolution = $2, resolved_at = now(), updated_at = now() where id = $1 and status not in ('resolved','dismissed') returning baseline->>'detector' detector", [i.investigationId, `Dismissed by management: ${i.reason}`]);
    await q(c, "insert into events(investigation_id, agent, type, summary) values ($1, null, 'dismissed', $2)", [i.investigationId, `Dismissed by management: ${i.reason}`]);
    await q(c, "insert into signals(source, kind, ref, data) values ('investigations','dismissed',$1,$2)", [i.investigationId, { detector: inv?.detector }]);
    return inv;
  });
}

export async function requestInvestigation(userId: string, input: { question: string }) {
  const i = z.object({ question: z.string().min(10).max(1000) }).parse(input);
  return as(userId, "run_investigation", (c) => one(c, "insert into signals(source, kind, data) values ('manual','investigate',$1) returning id", [{ question: i.question, by: userId }]));
}

export async function setDataSourceMode(userId: string, input: { key: string; mode: "disabled" | "simulated" | "read_only" | "live_write" }) {
  const i = z.object({ key: z.string(), mode: z.enum(["disabled", "simulated", "read_only", "live_write"]) }).parse(input);
  return as(userId, "manage_integrations", async (c) => {
    const u = await one<{ name: string; role: string }>(c, "select name, role from users where id = $1", [userId]);
    if (i.mode === "live_write" && !["ceo", "owner_admin"].includes(u!.role)) throw new PermissionError("Only the CEO or an administrator can approve live write access");
    return one(c, `update data_sources set mode = $2, write_approved_by = case when $2 = 'live_write' then $3 else null end,
        write_approved_at = case when $2 = 'live_write' then now() else null end where key = $1 returning key`, [i.key, i.mode, u!.name]);
  });
}

export async function createUser(userId: string, input: { email: string; name: string; role: string; password: string }) {
  const i = z.object({ email: z.string().email(), name: z.string().min(2).max(200), role: z.string(), password: z.string().min(12) }).parse(input);
  const { hashPassword } = await import("../auth/password");
  return as(userId, "manage_users", async (c) => {
    const person = await one<{ id: string }>(c, "select id from crew_members where lower(email) = lower($1)", [i.email]);
    return one(c, "insert into users(email, name, role, person_id, password_hash) values ($1,$2,$3,$4,$5) returning id", [i.email, i.name, i.role, person?.id ?? null, hashPassword(i.password)]);
  });
}

/** Change a user's role. A user cannot change their own role, and the last active administrator keeps theirs. */
export async function setUserRole(userId: string, input: { targetId: string; role: string }) {
  const i = z.object({ targetId: uuid, role: z.string().min(1).max(50) }).parse(input);
  if (i.targetId === userId) throw new PermissionError("You cannot change your own role");
  return as(userId, "manage_users", async (c) => {
    const admins = await one<{ n: number }>(c, "select count(*)::int n from users where role = 'owner_admin' and active and id <> $1", [i.targetId]);
    const cur = await one<{ role: string }>(c, "select role from users where id = $1", [i.targetId]);
    if (cur?.role === "owner_admin" && i.role !== "owner_admin" && admins!.n === 0) throw new PermissionError("The company needs at least one active administrator");
    return one(c, "update users set role = $2 where id = $1 returning id", [i.targetId, i.role]);
  });
}

/** Deactivate or reactivate a user. Deactivation ends their sessions immediately. */
export async function setUserActive(userId: string, input: { targetId: string; active: boolean }) {
  const i = z.object({ targetId: uuid, active: z.boolean() }).parse(input);
  if (i.targetId === userId) throw new PermissionError("You cannot deactivate yourself");
  return as(userId, "manage_users", async (c) => {
    if (!i.active) {
      const cur = await one<{ role: string }>(c, "select role from users where id = $1", [i.targetId]);
      const admins = await one<{ n: number }>(c, "select count(*)::int n from users where role = 'owner_admin' and active and id <> $1", [i.targetId]);
      if (cur?.role === "owner_admin" && admins!.n === 0) throw new PermissionError("The company needs at least one active administrator");
      await q(c, "delete from sessions where user_id = $1", [i.targetId]);
    }
    return one(c, "update users set active = $2 where id = $1 returning id", [i.targetId, i.active]);
  });
}
