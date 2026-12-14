// Compass CHC (claims services) acceptance, end to end on simulated data in its own database
// (omni_os_compass_test): detect → investigate → decide → act → people do (or don't do) the work →
// time passes → verify → resolve or reopen. See scripts/compass-scenarios.ts for the narrative.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closePools, one, pool, q } from "../../src/lib/db";
import { runCompassScenarios, SUBJECTS } from "../../scripts/compass-scenarios";

type Snap = Awaited<ReturnType<typeof runCompassScenarios>>;
const detected: { subject: string; status: string; findings: { agent: string; kind: string; review: string; statement: string }[]; interventions: { title: string; owner: string | null; measure: string; target: number }[]; actions: { category: string; status: string; summary: string }[] }[] = [];
let final: Snap;
const saved = { db: process.env.DATABASE_URL, cfg: process.env.OS_COMPANY_CONFIG };

beforeAll(async () => {
  final = await runCompassScenarios(false, {
    afterDetection: async () => {
      const app = pool("app");
      for (const i of await q<{ id: string; subject: string; status: string }>(app, "select id, subject, status from investigations")) {
        detected.push({
          subject: i.subject, status: i.status,
          findings: await q(app, "select agent, kind, review, statement from findings where investigation_id = $1", [i.id]),
          interventions: await q(app, `select v.title, p.title owner, v.expected_outcome->'spec'->>'measure' measure, (v.expected_outcome->>'target')::float8 target
              from interventions v left join crew_members p on p.id = v.owner_id where v.investigation_id = $1`, [i.id]),
          actions: await q(app, "select category, status, summary from agent_actions where investigation_id = $1 and category <> 'commission_investigation'", [i.id]),
        });
      }
    },
  });
}, 1_200_000);
afterAll(async () => { await closePools(); process.env.DATABASE_URL = saved.db; process.env.OS_COMPANY_CONFIG = saved.cfg; });

const at = (subject: string) => detected.find((d) => d.subject === subject)!;

describe("Compass CHC acceptance", () => {
  it("opens an investigation for each planted scenario, with accepted confirmed findings", () => {
    for (const s of Object.values(SUBJECTS)) {
      const d = at(s);
      expect(d, s).toBeTruthy();
      expect(d.findings.some((f) => f.kind === "confirmed" && f.review === "accepted"), `${s} has accepted confirmed findings`).toBe(true);
    }
  });

  it("creates interventions with accountable owners and deterministic measures", () => {
    const expected: [string, string, string][] = [
      [SUBJECTS.page, "Marketing Director", "landing_page_form_rate"],
      [SUBJECTS.script, "Sales Enablement Director", "script_step_coverage"],
      [SUBJECTS.attach, "Sales and New Enquiries Director", "attach_rate"],
      [SUBJECTS.overdue, "Advocacy Director", "stage_overdue"],
      [SUBJECTS.complaints, "Legal Services Director (Client Services)", "complaints_per_100"],
      [SUBJECTS.tv, "Marketing Director", "category_cost_month"],
    ];
    for (const [s, owner, measure] of expected) expect(at(s).interventions, s).toContainEqual(expect.objectContaining({ owner, measure }));
    expect(at(SUBJECTS.script).actions.map((a) => a.summary)).toContain("Refresher training on DST domain walk-through and dated next step");
    expect(at(SUBJECTS.page).actions.map((a) => a.summary)).toContainEqual(expect.stringMatching(/^A\/B test \/free-chc-assessment/));
    expect(at(SUBJECTS.overdue).actions.map((a) => a.summary)).toContainEqual(expect.stringMatching(/^Escalate DST bookings with .*Black Country.* ICBs$/));
  });

  it("acts only through internal tasks, messages and escalations — never externally, never on campaigns or families", () => {
    const claims = detected.filter((d) => Object.values(SUBJECTS).includes(d.subject as never));
    for (const d of claims) for (const a of d.actions) expect(["internal_task", "internal_message", "escalation"], `${d.subject}: ${a.summary}`).toContain(a.category);
  });

  it("labelled every call transcript as the agent, and nothing names or scores an individual advisor", async () => {
    const app = pool("app");
    expect(await one(app, "select count(*)::int n from calls c join call_transcripts t on t.call_id = c.id where not exists (select 1 from call_assessments a where a.call_id = c.id)")).toEqual({ n: 0 });
    const people = (await q<{ name: string }>(app, "select full_name as name from crew_members")).map((p) => p.name);
    const text = detected.flatMap((d) => [...d.findings.map((f) => f.statement), ...d.actions.map((a) => a.summary)]).join("\n");
    expect(text).not.toMatch(/\badvisor_id\b|\badvisor (?:named|called)\b/i);
    for (const d of detected.filter((x) => [SUBJECTS.script, SUBJECTS.attach].includes(x.subject as never)))
      for (const f of d.findings) for (const n of people) expect(f.statement, `${d.subject} finding names ${n}`).not.toContain(n);
  });

  it("verifies from recorded activity: work that was done recovered and its cases resolved", () => {
    for (const s of [SUBJECTS.page, SUBJECTS.script, SUBJECTS.overdue, SUBJECTS.complaints, SUBJECTS.attach]) {
      const r = final[s];
      expect(r.outcomes.some((o) => o.status === "succeeded" && o.verdict === "achieved"), `${s}: ${JSON.stringify(r)}`).toBe(true);
    }
    for (const s of [SUBJECTS.page, SUBJECTS.script, SUBJECTS.overdue, SUBJECTS.complaints]) expect(final[s].status, s).toBe("resolved");
  });

  it("the TV review nobody did is judged a failure and reopened, not declared a success", () => {
    const tv = final[SUBJECTS.tv];
    expect(tv.reopen).toBeGreaterThanOrEqual(1);
    expect(tv.outcomes.some((o) => o.status === "failed")).toBe(true);
    expect(tv.outcomes.some((o) => o.verdict === "achieved")).toBe(false);
  });

  it("no run failed and nothing was sent externally", async () => {
    expect(await one(pool("app"), "select count(*)::int n from runs where status = 'failed'")).toEqual({ n: 0 });
    expect(await one(pool("app"), "select count(*)::int n from external_outbox where status = 'sent'")).toEqual({ n: 0 });
  });
});
