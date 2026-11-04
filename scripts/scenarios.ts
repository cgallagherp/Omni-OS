// Runs the five Infoshare+ acceptance scenarios end to end on SIMULATED data, through the real
// runtime and real management operations, over three simulated months:
//   observe → detect → triage → investigate → review → decide → act → (approve) → verify → learn
// Output: a narrative per scenario plus outcome tables. `npm run scenarios`
import "./env";
import { closePools, pool, q } from "../src/lib/db";
import { migrate } from "./migrate";
import { seed } from "./seed";
import { Scenario } from "../simulation/infoshare/scenario";

const CEO = "ceo@infoshare.example", COO = "coo@infoshare.example", CRO = "cro@infoshare.example", ENG = "platform@infoshare.example";
const log = (s = "") => console.log(s);
const h = (s: string) => log(`\n${"=".repeat(100)}\n${s}\n${"=".repeat(100)}`);

export async function runScenarios(verbose = true) {
  await migrate({ reset: true, quiet: true });
  await seed({ today: "2026-11-03" });
  const s = new Scenario("2026-11-03T08:00:00Z");

  h("DAY 0 — 3 Nov 2026: the runtime wakes on its schedule (no one asked it to)");
  await s.run();
  const invs = await q<{ id: string; subject: string; title: string; status: string }>(pool("app"), "select id, subject, title, status from investigations order by severity desc, opened_at");
  for (const i of invs) log(`  [${i.status}] ${i.title}`);

  h("MANAGEMENT DECISIONS — 3 Nov (CEO in the Decisions queue)");
  const pending = await q<{ id: string; category: string; summary: string }>(pool("app"), "select id, category, summary from agent_actions where status = 'awaiting_approval' order by created_at");
  for (const a of pending) {
    const reject = a.category === "commercial_concession";
    await s.decide(CEO, a.id, reject ? "rejected" : "approved", reject ? "No concessions until the service problems are fixed." : undefined);
    log(`  ${reject ? "REJECTED" : "approved"}  ${a.category.padEnd(24)} ${a.summary}`);
  }
  const pb = await q<{ id: string }>(pool("app"), "select id from integration_playbooks where status = 'draft'");
  const ops = await import("../src/lib/app/operations");
  for (const p of pb) log(`  approved integration playbook (${await ops.approvePlaybook(await s.user(CEO), p.id)} plan items materialised)`);

  h("PEOPLE DO THE WORK — staff complete agent-created tasks and reply to follow-ups");
  log(`  CS team completed ${await s.completeTasks(CEO, "Account recovery plan:%")} account recovery plans`);
  log(`  Platform completed ${await s.completeTasks(ENG, "Decommission duplicated hosting environments%")} decommissioning task(s)`);
  log(`  Procurement completed ${await s.completeTasks(CEO, "Hosting contracts: notice periods%")} contract check(s)`);
  log(`  CRO's team completed ${await s.completeTasks(CRO, "Renewal-loss review%")} renewal-loss review(s)`);
  log(`  Sales completed ${await s.completeTasks(CRO, "Re-engage%stale deals%")} stale-deal task(s) (the cross-sell campaign is NOT done)`);
  log(`  Replies sent to ${await s.replyAll(ENG, "What would unblock%", "Read access to the two legacy billing databases arrives 18 Nov; tooling restarts the same day.")} follow-up(s)`);
  await s.advanceTo("2026-11-03T10:00:00Z");
  await s.run();

  h("18–28 Nov — work progresses on the Flight Plan");
  await s.advanceTo("2026-11-18T09:00:00Z");
  const uidEng = await s.user(ENG), uidCoo = await s.user(COO);
  const ms = await q<{ id: string; key: string }>(pool("app"), "select id, key from priority_milestones where key in ('m_migration_tooling','m_billing_migration')");
  await ops.updateMilestone(uidEng, { milestoneId: ms.find((m) => m.key === "m_migration_tooling")!.id, status: "done", progress: 100, blocker: null });
  await s.completeTasks(CEO, "Unblock:%");
  await s.run();
  await s.advanceTo("2026-11-28T09:00:00Z");
  await ops.updateMilestone(uidCoo, { milestoneId: ms.find((m) => m.key === "m_billing_migration")!.id, status: "done", progress: 100 });
  await s.completeTasks(CEO, "Approved: Give notice on the second disaster-recovery%", "Notice served");
  await s.run();

  h("2 Dec — November data arrives (simulated finance, CRM, Pendo sync)");
  await s.advanceTo("2026-12-02T08:00:00Z", "2026-11-01");
  await s.run();
  h("5 Jan 2027 — December data arrives");
  await s.advanceTo("2027-01-05T08:00:00Z", "2026-12-01");
  await s.run();
  h("20 Jan 2027 — further review dates fall due");
  await s.advanceTo("2027-01-20T08:00:00Z");
  await s.run();

  const results: Record<string, unknown> = {};
  for (const [name, subj] of [["Revenue deterioration", "arr:segment:%"], ["Customer retention", "retention:%"], ["Execution failure", "execution:%"], ["Cost opportunity", "cost:category:hosting"], ["M&A integration (plan)", "integration:plan:%"], ["M&A integration (delivery)", "integration:delivery:%"], ["Commercial (pipeline)", "commercial:%"], ["Cost (contractors)", "cost:category:contractors"]]) {
    const inv = await s.investigation(subj);
    if (!inv) { h(`${name}: no investigation`); results[name] = null; continue; }
    h(`${name.toUpperCase()} — ${inv.title}\n  status: ${inv.status}${inv.reopen_count ? ` (reopened ${inv.reopen_count}×)` : ""}`);
    if (verbose) for (const e of await s.timeline(inv.id)) log(`  ${e.at.toISOString().slice(0, 10)} ${(e.agent ?? "management").padEnd(11)} ${e.type.padEnd(12)} ${e.summary.slice(0, 160)}`);
    log("  outcomes:");
    const outs = await s.outcomes(inv.id);
    for (const o of outs) log(`   • ${o.title} → ${o.status}${o.verdict ? ` (${o.verdict}: actual ${o.actual}, target ${o.target})` : ""}`);
    results[name] = { status: inv.status, reopen: inv.reopen_count, outcomes: outs };
  }
  const lessons = await q<{ scope: string; lesson: string }>(pool("app"), "select scope, lesson from lessons order by created_at");
  h(`LESSONS (${lessons.length})`);
  for (const l of lessons) log(`  [${l.scope}] ${l.lesson}`);
  const failed = await q(pool("app"), "select kind, agent, last_error from runs where status = 'failed'");
  h(`Runs failed: ${failed.length}`);
  for (const f of failed) log(`  ${JSON.stringify(f)}`);
  return results;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runScenarios(!process.argv.includes("--quiet")).then(closePools).catch(async (e) => { console.error(e); await closePools(); process.exit(1); });
}
