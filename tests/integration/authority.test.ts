// Authority is enforced by the database, not by agent code. These tests act as the os_agent
// and os_app roles directly, the way a compromised or mistaken agent or app would.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentDb, appDb, freshDb, ownerDb, one, personId, q, requestAction, userId } from "./helpers";
import { closePools } from "../../src/lib/db";
import * as ops from "../../src/lib/app/operations";

let ceo: string, manager: string, owner: string;
beforeAll(async () => {
  await freshDb();
  ceo = await userId("ceo@infoshare.example");
  manager = await userId("platform@infoshare.example");
  owner = await personId("Head of Platform Engineering");
});
afterAll(closePools);

const task = () => ({ title: "Check the thing", detail: "detail", owner_id: owner, due_date: "2026-11-20" });

describe("the agent role cannot act directly", () => {
  it.each([
    ["insert into actions(title, owner_id) values ('sneaky', gen_random_uuid())"],
    ["insert into messages(subject, body) values ('x','y')"],
    ["insert into external_outbox(action_id, channel, recipient, body) values (gen_random_uuid(), 'email', 'x', 'y')"],
    ["update priority_milestones set due_date = '2030-01-01'"],
    ["update agent_actions set status = 'approved'"],
    ["insert into agent_actions(agent, chain, category, summary, payload, payload_hash, rationale, mode_applied, status) values ('principal','{principal}','external_communication','x','{}','x','xxxxxxxxxxxx','auto','authorised')"],
    ["update authority_policies set mode = 'auto'"],
    ["insert into arr_monthly(month, customer_id, product_key, arr_pence) values ('2026-10-01','C0001','analytics',1)"],
    ["select password_hash from users"],
  ])("refuses: %s", async (sql) => {
    await expect(q(agentDb(), sql)).rejects.toThrow(/permission denied/);
  });
  it("events are append-only even for the owner", async () => {
    await q(ownerDb(), "insert into events(type, summary) values ('test','original')");
    await expect(q(ownerDb(), "update events set summary = 'rewritten'")).rejects.toThrow(/append-only/);
    await expect(q(ownerDb(), "delete from events")).rejects.toThrow(/append-only/);
  });
});

describe("authority gateway", () => {
  it("internal tasks run automatically within authority; Level 5 always needs approval", async () => {
    expect((await requestAction(["principal"], "internal_task", task())).status).toBe("authorised");
    expect((await requestAction(["principal"], "external_communication", { recipient: "x", subject: "s", body: "b", owner_id: owner, channel: "email" })).status).toBe("awaiting_approval");
    expect((await requestAction(["principal"], "personnel_decision", { description: "x", owner_id: owner })).status).toBe("blocked");
  });
  it("Level 5 categories can never be configured as automatic", async () => {
    await expect(q(ownerDb(), "update authority_policies set mode = 'auto' where agent_key = '*' and category = 'commercial_concession'")).rejects.toThrow(/ceiling is approval/);
    await expect(ops.setAuthority(ceo, { agent: "*", category: "external_communication", mode: "auto" })).rejects.toThrow(/ceiling is approval/);
  });
  it("delegation cannot widen authority: the most restrictive agent in the chain applies", async () => {
    await ops.setAuthority(ceo, { agent: "retention", category: "internal_task", mode: "approval" });
    expect((await requestAction(["principal"], "internal_task", task())).status).toBe("authorised");
    expect((await requestAction(["retention", "principal"], "internal_task", task(), "principal")).status).toBe("awaiting_approval");
    await ops.setAuthority(ceo, { agent: "retention", category: "internal_task", mode: "auto" });
  });
  it("a disabled agent in the chain blocks the action", async () => {
    await ops.updateAgent(ceo, { key: "cost", enabled: false });
    expect((await requestAction(["cost", "principal"], "internal_task", task(), "principal")).status).toBe("blocked");
    await ops.updateAgent(ceo, { key: "cost", enabled: true });
  });
  it("authority is re-checked at execution: a tightened policy sends an authorised action back for approval", async () => {
    const a = await requestAction(["principal"], "internal_message", { to_person_id: owner, subject: "Hello", body: "b" });
    await ops.setAuthority(ceo, { agent: "*", category: "internal_message", mode: "approval" });
    const r = await one<{ status: string }>(agentDb(), "select (begin_action($1,'principal')).status", [a.id]);
    expect(r!.status).toBe("awaiting_approval");
    await ops.setAuthority(ceo, { agent: "*", category: "internal_message", mode: "auto" });
  });
  it("effects only run for an executing action of the right category, and only once", async () => {
    const a = await requestAction(["principal"], "internal_task", task());
    await expect(q(agentDb(), "select effect_create_task($1)", [a.id])).rejects.toThrow(/not executing/);
    await q(agentDb(), "select begin_action($1,'principal')", [a.id]);
    await expect(q(agentDb(), "select effect_internal_message($1)", [a.id])).rejects.toThrow(/cannot produce this effect/);
    const t1 = await one<{ t: string }>(agentDb(), "select effect_create_task($1) t", [a.id]);
    const t2 = await one<{ t: string }>(agentDb(), "select effect_create_task($1) t", [a.id]);
    expect(t1!.t).toBe(t2!.t);
  });
});

describe("management approval", () => {
  it("only an approver role may decide, on the exact payload shown, and rejection needs a reason", async () => {
    const a = await requestAction(["principal"], "commercial_concession", { description: "3 months free support", owner_id: owner });
    await expect(ops.decideAction(manager, { actionId: a.id, decision: "approved", payloadHash: a.payload_hash })).rejects.toThrow(/permission/);
    await expect(ops.decideAction(ceo, { actionId: a.id, decision: "approved", payloadHash: "0".repeat(64) })).rejects.toThrow(/changed since it was shown/);
    await expect(ops.decideAction(ceo, { actionId: a.id, decision: "rejected", payloadHash: a.payload_hash })).rejects.toThrow(/reason is required/);
    const r = await ops.decideAction(ceo, { actionId: a.id, decision: "approved", payloadHash: a.payload_hash });
    expect(r!.status).toBe("approved");
    await expect(q(ownerDb(), "update agent_actions set payload = '{}' where id = $1", [a.id])).rejects.toThrow(/immutable/);
  });
  it("approved Level 5 actions are handed to a person, never applied by the agent", async () => {
    const a = await requestAction(["principal"], "contract_change", { description: "Serve notice on supplier", owner_id: owner });
    await ops.decideAction(ceo, { actionId: a.id, decision: "approved", payloadHash: a.payload_hash });
    await q(agentDb(), "select begin_action($1,'principal')", [a.id]);
    const t = await one<{ t: string }>(agentDb(), "select effect_handover($1) t", [a.id]);
    const row = await one<{ title: string; owner_id: string }>(appDb(), "select title, owner_id from actions where id = $1", [t!.t]);
    expect(row!.title).toMatch(/^Approved:/);
    expect(row!.owner_id).toBe(owner);
  });
  it("approved external messages are handed to their owner, not sent, unless live write is explicitly approved", async () => {
    const a = await requestAction(["principal"], "external_communication", { recipient: "sponsor@council.example", subject: "Review", body: "Dear…", owner_id: owner, channel: "email" });
    await ops.decideAction(ceo, { actionId: a.id, decision: "approved", payloadHash: a.payload_hash });
    await q(agentDb(), "select begin_action($1,'principal')", [a.id]);
    const o = await one<{ o: string }>(agentDb(), "select effect_external_message($1) o", [a.id]);
    expect((await one<{ status: string }>(appDb(), "select status from external_outbox where id = $1", [o!.o]))!.status).toBe("handed_to_owner");
  });
  it("only the CEO or an administrator can grant live write access to a system", async () => {
    await expect(ops.setDataSourceMode(manager, { key: "hubspot_crm", mode: "live_write" })).rejects.toThrow(/permission/);
    const cfo = await userId("cfo@infoshare.example");
    await expect(ops.setDataSourceMode(cfo, { key: "hubspot_crm", mode: "live_write" })).rejects.toThrow(/permission/);
  });
  it("configuration changes are audited with the acting user", async () => {
    await ops.updateAgent(ceo, { key: "commercial", objectives: ["Protect next-quarter pipeline coverage of at least 3x."] });
    const a = await one<{ actor: string }>(ownerDb(), "select actor from audit_log where entity_type = 'agents' order by id desc limit 1");
    expect(a!.actor).toBe(`user:${ceo}`);
  });
});
