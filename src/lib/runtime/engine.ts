// The autonomous runtime: a durable, restart-safe loop that runs independently of any open
// session. State lives in Postgres (runs, investigations, actions); a worker claims runs with
// FOR UPDATE SKIP LOCKED and a lease, so several workers can run and a crashed worker's runs
// are resumed. Retries back off exponentially; exhausted runs become failures that the
// Principal itself detects and escalates.
import os from "node:os";
import type pg from "pg";
import { q, one } from "../db";
import type { Reasoner } from "../agents/types";
import { STEPS, type StepContext } from "./steps";

export interface Clock { now(): Date }
export const systemClock: Clock = { now: () => new Date() };

export interface RuntimeOptions {
  db: pg.Pool;                 // the os_agent pool
  reasoner: Reasoner;
  clock?: Clock;
  workerId?: string;
  leaseSeconds?: number;
  batch?: number;
}

export interface TickReport { signals: number; enqueued: number; ran: { id: string; kind: string; agent: string; status: string; error?: string }[] }

export class Runtime {
  db: pg.Pool;
  reasoner: Reasoner;
  clock: Clock;
  workerId: string;
  leaseSeconds: number;
  batch: number;
  private started = new Date();

  constructor(o: RuntimeOptions) {
    this.db = o.db;
    this.reasoner = o.reasoner;
    this.clock = o.clock ?? systemClock;
    this.workerId = o.workerId ?? `${os.hostname()}:${process.pid}`;
    this.leaseSeconds = o.leaseSeconds ?? 300;
    this.batch = o.batch ?? 10;
  }

  now() { return this.clock.now(); }
  today() { return this.now().toISOString().slice(0, 10); }

  async enqueue(kind: string, agent: string, opts: { investigationId?: string | null; commissionId?: string | null; dedupe?: string; runAfter?: Date; state?: unknown } = {}) {
    const r = await one<{ id: string }>(this.db,
      `insert into runs(kind, agent, investigation_id, commission_id, dedupe_key, run_after, state) values ($1,$2,$3,$4,$5,$6,$7)
       on conflict (dedupe_key) where dedupe_key is not null and status in ('queued','running','waiting','deferred') do nothing returning id`,
      [kind, agent, opts.investigationId ?? null, opts.commissionId ?? null, opts.dedupe ?? null, opts.runAfter ?? this.now(), opts.state ?? {}]);
    return r?.id ?? null;
  }

  /** One pass: signals → schedules → claim and execute ready runs. */
  async tick(): Promise<TickReport> {
    const now = this.now();
    await q(this.db, `insert into worker_heartbeats(worker_id, started_at, beat_at, ticks) values ($1,$2,$3,1)
      on conflict (worker_id) do update set beat_at = excluded.beat_at, ticks = worker_heartbeats.ticks + 1`, [this.workerId, this.started, now]);
    const settings = await one<{ paused: boolean; monitor_interval_minutes: number }>(this.db, "select paused, monitor_interval_minutes from runtime_settings");
    if (settings?.paused) return { signals: 0, enqueued: 0, ran: [] };
    let enqueued = 0;
    const signals = await this.processSignals();
    enqueued += signals.enqueued;
    enqueued += await this.schedule(settings?.monitor_interval_minutes ?? 60);
    const ran: TickReport["ran"] = [];
    for (let guard = 0; guard < 50; guard++) {
      const claimed = await q<{ id: string; kind: string; agent: string; investigation_id: string | null; commission_id: string | null; attempts: number; max_attempts: number; state: Record<string, unknown> }>(this.db,
        `update runs set status = 'running', lease_until = $2::timestamptz + make_interval(secs => $3), locked_by = $4, attempts = attempts + 1, updated_at = now()
         where id in (select id from runs where ((status in ('queued','deferred') and run_after <= $2) or (status = 'running' and lease_until < $2))
                      order by run_after, created_at limit $1 for update skip locked)
         returning id, kind, agent, investigation_id, commission_id, attempts, max_attempts, state`,
        [this.batch, now, this.leaseSeconds, this.workerId]);
      if (!claimed.length) break;
      for (const run of claimed) ran.push(await this.execute(run));
    }
    return { signals: signals.count, enqueued, ran };
  }

  /** Run ticks until nothing is ready (used by tests, scenarios and the --once worker). */
  async drain(maxTicks = 40) {
    const all: TickReport["ran"] = [];
    for (let i = 0; i < maxTicks; i++) {
      const r = await this.tick();
      all.push(...r.ran);
      if (!r.ran.length && !r.enqueued) break;
    }
    return all;
  }

  private async execute(run: { id: string; kind: string; agent: string; investigation_id: string | null; commission_id: string | null; attempts: number; max_attempts: number; state: Record<string, unknown> }) {
    const step = STEPS[run.kind];
    const ctx: StepContext = { rt: this, run, db: this.db, reasoner: this.reasoner, now: this.now(), today: this.today() };
    try {
      if (!step) throw new Error(`unknown run kind ${run.kind}`);
      const res = await step(ctx);
      if (res?.defer) {
        await q(this.db, "update runs set status='deferred', run_after=$2, lease_until=null, attempts = attempts - 1, last_error=$3, updated_at=now() where id=$1", [run.id, res.defer.until, res.defer.reason]);
        return { id: run.id, kind: run.kind, agent: run.agent, status: "deferred" };
      }
      await q(this.db, "update runs set status='done', lease_until=null, state=$2, updated_at=now() where id=$1", [run.id, res?.state ?? run.state]);
      return { id: run.id, kind: run.kind, agent: run.agent, status: "done" };
    } catch (e) {
      const msg = (e as Error).message ?? String(e);
      const final = run.attempts >= run.max_attempts;
      const backoffMin = Math.min(60, 2 ** run.attempts);
      await q(this.db, `update runs set status=$2, run_after=$3, lease_until=null, last_error=$4, updated_at=now() where id=$1`,
        [run.id, final ? "failed" : "queued", new Date(this.now().getTime() + backoffMin * 60_000), msg.slice(0, 2000)]);
      await q(this.db, "insert into events(investigation_id, run_id, agent, type, summary, data) values ($1,$2,$3,'error',$4,$5)",
        [run.investigation_id, run.id, run.agent, `${run.kind} ${final ? "failed after " + run.attempts + " attempts" : `failed (attempt ${run.attempts}); retrying in ${backoffMin} min`}: ${msg.slice(0, 300)}`, { stack: (e as Error).stack?.split("\n").slice(0, 6) }]);
      return { id: run.id, kind: run.kind, agent: run.agent, status: final ? "failed" : "retry", error: msg };
    }
  }

  private async processSignals() {
    const sigs = await q<{ id: number; source: string; kind: string; ref: string | null; data: Record<string, unknown> }>(this.db,
      "select id, source, kind, ref, data from signals where processed_at is null order by id limit 500");
    let enqueued = 0;
    const governed = ["arr_monthly", "support_tickets", "usage_monthly", "cost_ledger", "finance_monthly", "web_analytics_daily", "enquiries", "case_stages", "calls", "complaints", "deals", "headcount_monthly", "documents", "integration_items", "priority_milestones", "integration_playbooks"];
    let wantMonitor = false;
    const touched = new Set<string>();
    for (const s of sigs) {
      if (governed.includes(s.source) || s.source === "manual") wantMonitor = true;
      if (s.source === "agent_actions" && s.kind === "decided" && s.ref) {
        const a = await one<{ investigation_id: string | null }>(this.db, "select investigation_id from agent_actions where id = $1", [s.ref]);
        if (a?.investigation_id) touched.add(`act:${a.investigation_id}`);
      }
      if (s.source === "investigations" && s.kind === "dismissed" && s.data.detector) {
        // management judged this kind of case not worth pursuing; the Principal learns from it
        await q(this.db, "insert into detector_stats(detector, dismissed) values ($1,1) on conflict (detector) do update set dismissed = detector_stats.dismissed + 1, updated_at = now()", [s.data.detector]);
      }
      if (s.source === "manual" && s.kind === "investigate") {
        if (await this.enqueue("monitor", "principal", { dedupe: "monitor", state: { manual: s.data } })) enqueued++;
      }
      // people updating a task or replying to an agent wake the investigation it belongs to
      if ((s.source === "actions" || s.source === "messages") && s.kind === "update" && s.ref) {
        const t = await one<{ investigation_id: string | null }>(this.db, `select investigation_id from ${s.source} where id = $1`, [s.ref]);
        if (t?.investigation_id) touched.add(`verify:${t.investigation_id}`);
      }
    }
    if (wantMonitor && (await this.enqueue("monitor", "principal", { dedupe: "monitor" }))) enqueued++;
    for (const k of touched) {
      const [kind, inv] = k.split(":");
      if (await this.enqueue(kind, "principal", { investigationId: inv, dedupe: k })) enqueued++;
    }
    if (sigs.length) await q(this.db, "update signals set processed_at = now() where id = any($1::bigint[])", [sigs.map((s) => s.id)]);
    return { count: sigs.length, enqueued };
  }

  private async schedule(intervalMin: number) {
    let n = 0;
    const now = this.now();
    const last = await one<{ at: Date }>(this.db, "select max(run_after) at from runs where kind = 'monitor'");
    if (!last?.at || now.getTime() - new Date(last.at).getTime() >= intervalMin * 60_000) {
      if (await this.enqueue("monitor", "principal", { dedupe: "monitor" })) n++;
    }
    const due = await q<{ id: string }>(this.db,
      `select distinct i.id from investigations i left join interventions v on v.investigation_id = i.id
       where i.status in ('monitoring','awaiting_approval','acting') and (i.next_review_at <= $1 or (v.status in ('active','awaiting_approval') and v.review_at <= $1))`, [now]);
    for (const d of due) if (await this.enqueue("verify", "principal", { investigationId: d.id, dedupe: `verify:${d.id}` })) n++;
    return n;
  }
}
