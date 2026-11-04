// Durable runtime: leases and recovery, exactly-once effects, retries and failure detection,
// cost controls, and the Claude reasoning path (against a scripted client — no network).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentDb, appDb, freshDb, one, q } from "./helpers";
import { closePools } from "../../src/lib/db";
import { Runtime } from "../../src/lib/runtime/engine";
import { STEPS } from "../../src/lib/runtime/steps";
import { RulesReasoner } from "../../src/lib/agents/reasoners/rules";
import { ClaudeReasoner } from "../../src/lib/agents/reasoners/claude";
import type { Reasoner } from "../../src/lib/agents/types";

const at = (iso: string) => ({ now: () => new Date(iso) });
beforeAll(freshDb);
afterAll(closePools);

describe("autonomous loop", () => {
  it("runs on its own schedule: observes, triages, investigates and acts without a prompt", async () => {
    const rt = new Runtime({ db: agentDb(), reasoner: new RulesReasoner(), clock: at("2026-11-03T08:00:00Z") });
    const ran = await rt.drain();
    expect(ran.filter((r) => r.status === "failed")).toEqual([]);
    const kinds = new Set(ran.map((r) => r.kind));
    for (const k of ["monitor", "investigate", "review", "decide", "act"]) expect(kinds.has(k)).toBe(true);
    const inv = await q<{ subject: string; status: string }>(appDb(), "select subject, status from investigations");
    expect(inv.map((i) => i.subject)).toEqual(expect.arrayContaining(["arr:segment:policing", "retention:renewal_risk", "cost:category:hosting"]));
    // not every agent for every issue: the hosting case only involved the Cost agent
    const hosting = await one<{ agents: string[] }>(appDb(), "select array_agg(distinct to_agent) agents from commissions c join investigations i on i.id = c.investigation_id where i.subject = 'cost:category:hosting'");
    expect(hosting!.agents).toEqual(["cost"]);
    // specialist → Principal → specialist commissioning is recorded with its chain
    const req = await one<{ requested_by: string; to_agent: string }>(appDb(), "select requested_by, to_agent from commissions where requested_by = 'revenue' limit 1");
    expect(req).toMatchObject({ requested_by: "revenue", to_agent: "retention" });
    // every finding cites evidence produced by tools
    const ungrounded = await one<{ n: number }>(appDb(), "select count(*)::int n from findings where kind = 'confirmed' and cardinality(evidence_ids) = 0");
    expect(ungrounded!.n).toBe(0);
  });

  it("a second pass with no new data does not duplicate investigations or actions", async () => {
    const before = await one<{ i: number; a: number }>(appDb(), "select (select count(*)::int from investigations) i, (select count(*)::int from agent_actions) a");
    const rt = new Runtime({ db: agentDb(), reasoner: new RulesReasoner(), clock: at("2026-11-03T10:00:00Z") });
    await rt.drain();
    const after = await one<{ i: number; a: number }>(appDb(), "select (select count(*)::int from investigations) i, (select count(*)::int from agent_actions) a");
    expect(after).toEqual(before);
  });
});

describe("recovery", () => {
  it("a crashed worker's run is reclaimed after its lease expires", async () => {
    const rt = new Runtime({ db: agentDb(), reasoner: new RulesReasoner(), clock: at("2026-11-03T11:00:00Z"), workerId: "w1" });
    const id = await rt.enqueue("learn", "principal", { dedupe: "crash-test" });
    await q(agentDb(), "update runs set status = 'running', locked_by = 'dead-worker', lease_until = '2026-11-03T10:59:00Z' where id = $1", [id]);
    await rt.tick();
    expect((await one<{ status: string; locked_by: string }>(agentDb(), "select status, locked_by from runs where id = $1", [id]))).toMatchObject({ status: "done", locked_by: "w1" });
  });
  it("re-running an act step after an interruption never repeats a side effect", async () => {
    const inv = await one<{ id: string }>(appDb(), "select investigation_id id from agent_actions where category = 'internal_task' and status = 'executed' limit 1");
    const tasksBefore = await one<{ n: number }>(appDb(), "select count(*)::int n from actions where investigation_id = $1", [inv!.id]);
    // simulate a crash after the effect but before the action was marked complete
    const a = await one<{ id: string }>(appDb(), "select id from agent_actions where investigation_id = $1 and category = 'internal_task' limit 1", [inv!.id]);
    await q(agentDb(), "delete from side_effects where key = $1", [`action:${a!.id}`]).catch(() => {});
    await q(await import("../../src/lib/db").then((m) => m.pool("owner")), "update agent_actions set status = 'executing' where id = $1", [a!.id]);
    const rt = new Runtime({ db: agentDb(), reasoner: new RulesReasoner(), clock: at("2026-11-03T12:00:00Z") });
    await STEPS.act({ rt, run: { id: "00000000-0000-4000-8000-000000000000", kind: "act", agent: "principal", investigation_id: inv!.id, commission_id: null, attempts: 1, state: {} }, db: agentDb(), reasoner: rt.reasoner, now: rt.now(), today: rt.today() });
    const tasksAfter = await one<{ n: number }>(appDb(), "select count(*)::int n from actions where investigation_id = $1", [inv!.id]);
    expect(tasksAfter!.n).toBe(tasksBefore!.n);
    expect((await one<{ status: string }>(appDb(), "select status from agent_actions where id = $1", [a!.id]))!.status).toBe("executed");
  });
  it("failing runs back off, then fail, and the Principal detects and escalates the failure", async () => {
    const broken: Reasoner = { ...new RulesReasoner(), kind: "rules", triage: async () => { throw new Error("simulated outage"); } } as unknown as Reasoner;
    let now = new Date("2026-11-04T08:00:00Z");
    const rt = new Runtime({ db: agentDb(), reasoner: broken, clock: { now: () => now } });
    await q(await import("../../src/lib/db").then((m) => m.pool("owner")), "insert into signals(source, kind) values ('arr_monthly','update')");
    await q(await import("../../src/lib/db").then((m) => m.pool("owner")), "update observations set observed_at = '2026-10-01'");
    for (let i = 0; i < 6; i++) { await rt.tick(); now = new Date(now.getTime() + 70 * 60_000); }
    const failed = await one<{ n: number }>(agentDb(), "select count(*)::int n from runs where status = 'failed'");
    expect(failed!.n).toBeGreaterThan(0);
    const healthy = new Runtime({ db: agentDb(), reasoner: new RulesReasoner(), clock: { now: () => now } });
    await q(await import("../../src/lib/db").then((m) => m.pool("owner")), "update runtime_settings set monitor_interval_minutes = 1");
    await healthy.drain();
    const ops = await one<{ status: string }>(appDb(), "select status from investigations where subject = 'ops:agent_failures'");
    expect(ops).not.toBeNull();
    const esc = await one<{ n: number }>(appDb(), "select count(*)::int n from messages where to_role = 'owner_admin' and kind = 'escalation'");
    expect(esc!.n).toBeGreaterThan(0);
  });
});

describe("cost controls", () => {
  it("a run is deferred, not executed, when the agent's daily budget is spent", async () => {
    const owner = (await import("../../src/lib/db")).pool("owner");
    await q(owner, "insert into usage(agent, reasoner, model, input_tokens, output_tokens, cost_micro_gbp, at) values ('principal','claude','claude-opus-5-5',1,1,999999999,'2026-11-05T01:00:00Z')");
    const fake = { ...new RulesReasoner(), kind: "claude" } as unknown as Reasoner;
    const rt = new Runtime({ db: agentDb(), reasoner: fake, clock: at("2026-11-05T09:00:00Z") });
    await q(owner, "insert into signals(source, kind) values ('cost_ledger','update')");
    await q(owner, "delete from observations");
    const ran = await rt.tick();
    expect(ran.ran.find((r) => r.kind === "monitor")?.status).toBe("deferred");
    const ev = await one<{ summary: string }>(appDb(), "select summary from events where type = 'budget' order by id desc limit 1");
    expect(ev!.summary).toMatch(/budget reached/);
    await q(owner, "delete from usage");
  });
});

describe("Claude reasoner (scripted client, no network)", () => {
  it("investigates through registered tools, cites evidence, and invented numbers are downgraded", async () => {
    const calls: unknown[] = [];
    const responses = [
      { stop_reason: "tool_use", usage: { input_tokens: 1000, output_tokens: 100 }, content: [{ type: "tool_use", id: "t1", name: "cost_variance", input: { months: 3, by: "category" } }] },
      { stop_reason: "tool_use", usage: { input_tokens: 1500, output_tokens: 200 }, content: [{ type: "tool_use", id: "t2", name: "arr_bridge", input: {} }] }, // not permitted for Cost
      { stop_reason: "tool_use", usage: { input_tokens: 2000, output_tokens: 300 }, content: [{ type: "tool_use", id: "t3", name: "submit_findings", input: {
        summary: "Hosting overspend explained.",
        findings: [
          { kind: "confirmed", statement: "Hosting is over budget.", evidenceIds: ["__EV__"], figures: [] },
          { kind: "confirmed", statement: "Removing it will save £9,999,999 a year.", evidenceIds: ["__EV__"], figures: [] },
        ] } }] },
    ];
    let evId = "";
    const client = { beta: { messages: {
      create: async (p: { messages: { content: unknown }[] }) => {
        calls.push(p);
        const r = JSON.parse(JSON.stringify(responses.shift()));
        const last = p.messages[p.messages.length - 1].content;
        if (Array.isArray(last) && (last[0] as { content?: string }).content?.includes("evidence_id")) evId = JSON.parse((last[0] as { content: string }).content).evidence_id;
        if (r.content[0].name === "submit_findings") for (const f of r.content[0].input.findings) f.evidenceIds = [evId];
        return r;
      },
      parse: async () => { throw new Error("not used"); },
    } } };
    const reasoner = new ClaudeReasoner({ client: client as never });
    const inv = await one<{ id: string }>(appDb(), "select id from investigations where subject = 'cost:category:hosting'");
    const owner = (await import("../../src/lib/db")).pool("owner");
    await q(owner, "update investigations set status = 'investigating' where id = $1", [inv!.id]);
    const cm = await one<{ id: string }>(owner, "insert into commissions(investigation_id, to_agent, question, round) values ($1,'cost','Explain hosting overspend',5) returning id", [inv!.id]);
    const rt = new Runtime({ db: agentDb(), reasoner, clock: at("2026-11-05T12:00:00Z") });
    await STEPS.investigate({ rt, run: { id: "00000000-0000-4000-8000-000000000001", kind: "investigate", agent: "cost", investigation_id: inv!.id, commission_id: cm!.id, attempts: 1, state: {} }, db: agentDb(), reasoner, now: rt.now(), today: rt.today() });
    expect(calls.length).toBe(3);
    const toolErr = JSON.stringify((calls[2] as { messages: unknown[] }).messages);
    expect(toolErr).toMatch(/not permitted to use arr_bridge/);
    const f = await q<{ kind: string; statement: string }>(appDb(), "select kind, statement from findings where commission_id = $1 order by statement", [cm!.id]);
    expect(f.find((x) => x.statement.startsWith("Hosting"))!.kind).toBe("confirmed");
    expect(f.find((x) => x.statement.startsWith("Removing"))!.kind).toBe("hypothesis");
    const u = await one<{ n: number; cost: number }>(appDb(), "select count(*)::int n, sum(cost_micro_gbp)::int cost from usage where agent = 'cost'");
    expect(u!.n).toBe(1);
    expect(u!.cost).toBeGreaterThan(0);
  });
});
