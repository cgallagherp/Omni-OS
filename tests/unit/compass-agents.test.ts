// Claims-services detectors and tools on the simulated Compass CHC data: they fire on the
// planted scenarios as of 10 Dec 2026, stay quiet on earlier months, never run for a SaaS
// business, and report people only in aggregate.
import { describe, expect, it } from "vitest";
import { detectConversion, detectCost, detectDelivery, detectLeadGeneration, detectOutcomes, detectRevenue, detectRetention, detectCommercial } from "../../src/lib/agents/detectors";
import { TOOL_MAP } from "../../src/lib/agents/tools";
import { measure } from "../../src/lib/agents/measures";
import { RulesReasoner } from "../../src/lib/agents/reasoners/rules";
import { checkFinding } from "../../src/lib/agents/grounding";
import { InvestigationOut } from "../../src/lib/agents/types";
import { compassBusiness } from "./compass-business";
import type { Business } from "../../src/lib/data/business";
import type { Observation } from "../../src/lib/agents/detectors";

const claims = (b: Business) => [...detectLeadGeneration(b), ...detectConversion(b), ...detectDelivery(b), ...detectOutcomes(b)];
/** stands in for the database where a tool reads a daily series: no rows */
const NO_ROWS = { query: async () => ({ rows: [] }) } as never;
const NOW = compassBusiness("2026-12-10");

describe("claims-services detectors", () => {
  const obs = claims(NOW);
  const by = (subject: string) => obs.find((o) => o.subject === subject);

  it("fire on each planted scenario with the simulated magnitudes", () => {
    expect(obs.map((o) => o.subject).sort()).toEqual([
      "clients:complaints", "delivery:overdue:advocacy", "leads:cpe:google_ppc", "leads:page:/free-chc-assessment",
      "sales:attach:stage1_report:advocacy", "sales:funnel", "sales:script:first_call",
    ]);
    expect(by("leads:page:/free-chc-assessment")!.materiality).toMatchObject({ formRatePct: 3.4, priorFormRatePct: 5.9 });
    expect(by("sales:script:first_call")!.data).toMatchObject({ steps: ["dst_domains", "next_step"] });
    expect(by("delivery:overdue:advocacy")!.data).toMatchObject({ regions: expect.arrayContaining(["Black Country", "Birmingham and Solihull"]) });
    expect(by("leads:cpe:google_ppc")!.data?.relatedSubjects).toContain("leads:page:/free-chc-assessment");
    expect(by("sales:funnel")!.data?.relatedSubjects).toContain("sales:script:first_call");
  });

  it("cost variance sees the unbudgeted regional TV extension under its channel name", () => {
    const tv = detectCost(NOW).find((o) => o.subject === "cost:category:marketing_regional_tv");
    expect(tv?.title).toMatch(/^Regional TV marketing cost/);
  });

  it.each(["2026-08-10", "2026-04-10"])("stay quiet before the scenarios begin (%s)", (today) => {
    const b = compassBusiness(today);
    expect(claims(b).map((o) => o.subject)).toEqual([]);
    expect(detectCost(b).filter((o) => o.subject.startsWith("cost:category:marketing_"))).toEqual([]);
  });

  it("SaaS detectors do not run for a claims business, and claims detectors do not run for SaaS", () => {
    expect([...detectRevenue(NOW), ...detectRetention(NOW), ...detectCommercial(NOW)]).toEqual([]);
    const saas = { ...NOW, kind: "recurring_software" } as Business;
    expect(claims(saas)).toEqual([]);
  });
});

describe("claims-services tools", () => {
  const run = async (name: string, input: Record<string, unknown>, b = NOW) => {
    const t = TOOL_MAP.get(name)!;
    return t.run({ b, db: NO_ROWS }, t.input.parse(input));
  };

  it("lead_channels separates traffic from on-site conversion", async () => {
    const r = await run("lead_channels", {});
    const ppc = (r.output as { channels: { channel: string; diagnosis: string }[] }).channels.find((c) => c.channel === "google_ppc");
    expect(ppc?.diagnosis).toBe("conversion_fell");
    expect(r.sources.length).toBeGreaterThan(0);
  });

  it("script_adherence and winning_calls work on script steps, never on named advisors", async () => {
    const a = await run("script_adherence", {});
    const w = await run("winning_calls", {});
    const text = JSON.stringify([a.output, w.output]);
    expect(text).toContain("dst_domains");
    expect(text).not.toMatch(/advisor_id|advisor_name|"advisor":/);
  });

  it("call_patterns groups by team / channel / duration and reports too-few groups as such", async () => {
    for (const by of ["team", "channel", "duration_band", "objection", "step_pairs"]) {
      const r = await run("call_patterns", { by });
      expect(r.output).toBeTruthy();
    }
    const tiny = { ...NOW, thresholds: { ...NOW.thresholds, minSample: 100_000 } } as Business;
    const r = await run("call_patterns", { by: "team" }, tiny);
    expect(JSON.stringify(r.output)).toMatch(/too few/i);
  });

  it.each([["enquiry_funnel", {}], ["upsell_rates", {}], ["case_pipeline", {}], ["stage_waits", { stage: "advocacy" }], ["team_capacity", {}], ["client_outcomes", {}], ["complaints_analysis", {}]])(
    "%s returns governed figures with sources", async (name, input) => {
      const r = await run(name, input);
      expect(r.output).toBeTruthy();
      expect(r.sources.length).toBeGreaterThan(0);
    });

  it("the measures behind claims interventions read the same data", () => {
    expect(measure({ measure: "landing_page_form_rate", page: "/free-chc-assessment" }, NOW, {})).toBe(3.4);
    expect(measure({ measure: "script_step_coverage", callType: "first_call", steps: ["dst_domains", "next_step"] }, NOW, {})).toBeLessThan(50);
    expect(measure({ measure: "stage_overdue", stage: "advocacy", regions: ["Black Country", "Birmingham and Solihull"] }, NOW, {})).toBe(15);
    expect(measure({ measure: "complaints_per_100" }, NOW, {})).toBeGreaterThan(1);
  });
});

describe("rules reasoner on claims investigations", () => {
  it("every confirmed finding is grounded in the tool output it cites, and names no individual", async () => {
    const reasoner = new RulesReasoner();
    const obs = claims(NOW);
    for (const [agent, subject] of [["leadgen", "leads:page:/free-chc-assessment"], ["conversion", "sales:script:first_call"], ["conversion", "sales:attach:stage1_report:advocacy"], ["delivery", "delivery:overdue:advocacy"], ["outcomes", "clients:complaints"]] as const) {
      const o = obs.find((x) => x.subject === subject) as Observation;
      const evidence = new Map<string, unknown>();
      const tools = { call: async (tool: string, input: unknown) => {
        const t = TOOL_MAP.get(tool)!;
        const r = await t.run({ b: NOW, db: NO_ROWS }, t.input.parse(input ?? {}));
        const id = `ev${evidence.size}`;
        evidence.set(id, r.output);
        return { evidenceId: id, output: r.output };
      } };
      const { out: raw } = await reasoner.investigate({
        agent: { key: agent, name: agent, remit: "", objectives: [], tools: [], maxSteps: 12 },
        investigation: { id: "i", title: o.title, subject, domain: o.domain, baseline: { detector: o.detector, ...o.materiality }, why: null },
        commission: { id: "c", question: o.title, challenge: null, round: 1 },
        observation: { detector: o.detector, materiality: o.materiality, data: o.data }, priorFindings: [], lessons: [], b: NOW,
      }, tools);
      const out = InvestigationOut.parse(raw); // as the runtime does
      const confirmed = out.findings.filter((f) => f.kind === "confirmed");
      expect(confirmed.length, `${subject} confirmed findings`).toBeGreaterThan(0);
      for (const f of out.findings) {
        if (f.kind === "confirmed") expect(checkFinding(f, evidence).ok, `${subject}: ${f.statement} ${checkFinding(f, evidence).notes}`).toBe(true);
        expect(f.statement).not.toMatch(/\badvisor [A-Z][a-z]+ [A-Z]/);
      }
    }
  });
});

describe("call labelling", () => {
  it("a model labeller marks steps and objections only; unknown keys are dropped and rates stay deterministic", async () => {
    const { ClaudeReasoner } = await import("../../src/lib/agents/reasoners/claude");
    const script = NOW.claims.scripts[0];
    const objections = NOW.claims.engine!.objections;
    let request: Record<string, unknown> = {};
    const client = { beta: { messages: { parse: async (req: Record<string, unknown>) => {
      request = req;
      return { stop_reason: "end_turn", usage: { input_tokens: 1000, output_tokens: 50 },
        parsed_output: { steps: [{ step: "dst_domains", mark: "covered" }, { step: "next_step", mark: "partial" }, { step: "made_up", mark: "covered" }], objections: ["price", "bogus"], handled: ["price", "think"] } };
    } } } };
    const r = new ClaudeReasoner({ client: client as never, model: "claude-opus-5-5" });
    const turns = [{ speaker: "advisor" as const, text: "Let me walk through the care domains." }, { speaker: "client" as const, text: "It sounds expensive." }];
    const { out, usage } = await r.labelCall({ turns, script, objections });
    expect(Object.keys(out.steps).sort()).toEqual(script.steps.map((s) => s.key).sort());
    expect(out.steps).toMatchObject({ dst_domains: "covered", next_step: "partial", intro_consent: "missed" });
    expect(out.features).toEqual({ objections: ["price"], handled: ["price"], advisorTalkPct: 70 });
    expect(usage?.model).toBe("claude-opus-5-5");
    expect((request.output_config as { effort: string }).effort).toBe("low");
  });
});
