// The five Infoshare+ acceptance scenarios, end to end on simulated data:
// detect → investigate → decide → act → (approve) → verify → learn, plus reopening when an
// intervention fails. See scripts/scenarios.ts for the narrative version.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closePools, pool, q, one } from "../../src/lib/db";
import { runScenarios } from "../../scripts/scenarios";

type R = { status: string; reopen: number; outcomes: { status: string; verdict: string | null }[] } | null;
let results: Record<string, R>;
beforeAll(async () => { results = (await runScenarios(false)) as Record<string, R>; }, 600_000);
afterAll(closePools);

const ok = (r: R) => r && r.status === "resolved" && r.outcomes.some((o) => o.status === "succeeded" && o.verdict === "achieved");

describe("acceptance scenarios", () => {
  it("revenue deterioration: detected, explained by segment/product/customers, intervened on, outcome verified", () => expect(ok(results["Revenue deterioration"])).toBeTruthy());
  it("customer retention: at-risk renewals investigated with support and usage signals, internal actions taken, monitored to recovery", () => expect(ok(results["Customer retention"])).toBeTruthy());
  it("execution failure: blocked milestone chased, escalated, commitment change approved, back on track", () => expect(ok(results["Execution failure"])).toBeTruthy());
  it("cost opportunity: duplicated hosting identified, removed, saving verified from the ledger", () => expect(ok(results["Cost opportunity"])).toBeTruthy());
  it("M&A integration: playbook built from documents, approved by management, delivery monitored", () => {
    expect(ok(results["M&A integration (plan)"])).toBeTruthy();
    expect(results["M&A integration (delivery)"]).not.toBeNull();
  });
  it("an intervention that did not work is reopened rather than declared a success", () => {
    const c = results["Commercial (pipeline)"]!;
    expect(c.reopen).toBeGreaterThanOrEqual(1);
    expect(c.outcomes.some((o) => o.status === "failed")).toBe(true);
  });
  it("management's rejection was respected and lessons were recorded", async () => {
    const rejected = await one<{ status: string }>(pool("app"), "select status from agent_actions where category = 'commercial_concession'");
    expect(rejected!.status).toBe("rejected");
    expect(await one<{ n: number }>(pool("app"), "select count(*)::int n from actions t join agent_actions a on a.id = t.agent_action_id where a.category = 'commercial_concession'")).toEqual({ n: 0 });
    expect((await q(pool("app"), "select 1 from lessons")).length).toBeGreaterThan(3);
  });
  it("no run failed, and no external message was sent by an agent", async () => {
    expect(await one(pool("app"), "select count(*)::int n from runs where status = 'failed'")).toEqual({ n: 0 });
    expect(await one(pool("app"), "select count(*)::int n from external_outbox where status = 'sent'")).toEqual({ n: 0 });
  });
});
