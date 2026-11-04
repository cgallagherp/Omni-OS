// Acceptance-scenario harness: drives the real runtime and the real application operations
// (as named management users) through simulated time. Used by `npm run scenarios` and by the
// acceptance tests. Nothing here bypasses the authority layer: approvals go through
// decide_action as a user, task updates through the app role.
import { pool, q, one } from "../../src/lib/db";
import { Runtime } from "../../src/lib/runtime/engine";
import type { Reasoner } from "../../src/lib/agents/types";
import { RulesReasoner } from "../../src/lib/agents/reasoners/rules";
import * as ops from "../../src/lib/app/operations";
import { advanceMonth } from "./advance";

export class Scenario {
  clockNow: Date;
  rt: Runtime;
  constructor(start = "2026-11-03T08:00:00Z", reasoner: Reasoner = new RulesReasoner()) {
    this.clockNow = new Date(start);
    this.rt = new Runtime({ db: pool("agent"), reasoner, clock: { now: () => this.clockNow }, workerId: "scenario" });
  }
  today() { return this.clockNow.toISOString().slice(0, 10); }
  async run() { return this.rt.drain(60); }
  async user(email: string) { return (await one<{ id: string }>(pool("app"), "select id from users where email = $1", [email]))!.id; }

  async investigation(subjectLike: string) {
    return one<{ id: string; status: string; title: string; reopen_count: number; summary: string | null }>(pool("app"),
      "select id, status, title, reopen_count, summary from investigations where subject like $1 order by opened_at limit 1", [subjectLike]);
  }
  async actions(invId: string) {
    return q<{ id: string; category: string; status: string; summary: string; payload_hash: string; chain: string[]; mode_applied: string }>(pool("app"),
      "select id, category, status, summary, payload_hash, chain, mode_applied from actions where investigation_id = $1 and category <> 'commission_investigation' order by created_at", [invId]);
  }
  async decide(email: string, actionId: string, decision: "approved" | "rejected", note?: string) {
    const a = await one<{ payload_hash: string }>(pool("app"), "select payload_hash from actions where id = $1", [actionId]);
    return ops.decideAction(await this.user(email), { actionId, decision, note, payloadHash: a!.payload_hash });
  }
  /** People do the work the agents asked for (matching task titles). */
  async completeTasks(email: string, titleLike: string, note = "Done") {
    const uid = await this.user(email);
    const tasks = await q<{ id: string }>(pool("app"), "select id from tasks where status in ('open','in_progress') and title ilike $1", [titleLike]);
    for (const t of tasks) await ops.updateTask(uid, { taskId: t.id, status: "done", note });
    return tasks.length;
  }
  async replyAll(email: string, subjectLike: string, reply: string) {
    const uid = await this.user(email);
    const ms = await q<{ id: string }>(pool("app"), "select id from messages where reply is null and subject ilike $1", [subjectLike]);
    for (const m of ms) await ops.replyToMessage(uid, { messageId: m.id, reply });
    return ms.length;
  }
  /** Move the clock and load the next month of simulated governed data. */
  async advanceTo(iso: string, loadMonth?: string) {
    this.clockNow = new Date(iso);
    if (loadMonth) {
      const sync = await pool("sync").connect();
      const owner = await pool("owner").connect();
      try { await sync.query("begin"); await advanceMonth(sync, owner, loadMonth); await sync.query("commit"); }
      catch (e) { await sync.query("rollback"); throw e; }
      finally { sync.release(); owner.release(); }
    }
  }
  async outcomes(invId: string) {
    return q<{ title: string; status: string; verdict: string | null; actual: number | null; target: number | null }>(pool("app"),
      `select v.title, v.status, o.verdict, o.actual, o.target from interventions v left join lateral (select * from outcomes o where o.intervention_id = v.id order by measured_at desc limit 1) o on true
       where v.investigation_id = $1 order by v.created_at`, [invId]);
  }
  async timeline(invId: string) {
    return q<{ at: Date; agent: string | null; type: string; summary: string }>(pool("app"), "select at, agent, type, summary from events where investigation_id = $1 and type <> 'tool' order by id", [invId]);
  }
}
