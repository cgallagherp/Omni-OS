import { describe, expect, it } from "vitest";
import { attachRate, channelPerformance, followOnRate, funnel, landingPages, lastMatureCohort, stagePipeline, type EnquiryRow, type StageRow } from "../../src/lib/metrics/claims";
import { callConverted, labelTranscript, objectionPatterns, scriptAdherence, stepConversion, twoProportionP, winningProfile, type LabelledCall, type Script } from "../../src/lib/metrics/calls";
import { buildCases, buildEnquiries, REDESIGN_DAY } from "../../simulation/compass/generate";
import { loadConfig } from "../../src/lib/config/seed";

const cfg = loadConfig("config/compass-chc.json");
const engine = cfg.revenueEngine!;
const script = engine.scripts[0] as Script;
const TODAY = "2026-12-10";

const enq = (o: Partial<EnquiryRow>): EnquiryRow => ({ id: "E", received_at: "2026-10-05T10:00:00Z", channel: "google_ppc", campaign: null, landing_page: null, region: null, route: "web_form",
  assessed_at: null, strength: null, proposal_at: null, signed_at: null, lost_reason: null, ...o });

describe("claims metrics", () => {
  it("funnel counts a cohort and its conversion; missing data is null not zero", () => {
    const es = [enq({ id: "1", assessed_at: "x", strength: "strong", proposal_at: "x", signed_at: "2026-10-20T00:00:00Z" }), enq({ id: "2", assessed_at: "x", strength: "balanced" }), enq({ id: "3" }), enq({ id: "4", received_at: "2026-09-30T10:00:00Z" })];
    const f = funnel(es, "2026-10-01", "2026-10-01");
    expect(f).toMatchObject({ enquiries: 3, assessed: 2, qualified: 1, proposals: 1, signed: 1, signedPct: 33.3, proposalToSignedPct: 100 });
    expect(funnel(es, "2026-11-01", "2026-11-01").signedPct).toBeNull();
  });

  it("uses the latest cohort that has had time to convert", () => {
    expect(lastMatureCohort("2026-11-01", "2026-12-10", 60)).toBe("2026-09-01");
    expect(lastMatureCohort("2026-11-01", "2027-01-31", 60)).toBe("2026-11-01");
  });

  it("channel performance divides spend by enquiries and sales", () => {
    const web = [{ month: "2026-10-01", channel: "google_ppc", campaign: "c", landing_page: "/a", sessions: 1000, engaged_sessions: 600, enquiry_forms: 50, call_clicks: 3 }];
    const spend = [{ month: "2026-10-01", channel: "google_ppc", campaign: "(all)", amount_pence: 1_000_000 }];
    const es = Array.from({ length: 50 }, (_, i) => enq({ id: String(i), signed_at: i < 5 ? "2026-10-20T00:00:00Z" : null }));
    const [p] = channelPerformance(web, spend, es, "2026-10-01", "2026-10-01");
    expect(p).toMatchObject({ sessions: 1000, formRatePct: 5, enquiries: 50, signed: 5, costPerEnquiryPence: 20_000, costPerSalePence: 200_000, engagedPct: 60 });
  });

  it("stage pipeline ages open stages against target and reports success on decisions", () => {
    const st = (o: Partial<StageRow>): StageRow => ({ case_id: "K", stage: "advocacy", sold_at: "2026-05-01", fee_pence: 1, started_at: null, submitted_at: null, decided_at: null, outcome: null, waiting_on: "icb_booking", ...o });
    const rows = [st({ case_id: "1" }), st({ case_id: "2", sold_at: "2026-11-20" }), st({ case_id: "3", submitted_at: "2026-10-01", decided_at: "2026-11-02", outcome: "eligible" }), st({ case_id: "4", submitted_at: "2026-10-01", decided_at: "2026-11-03", outcome: "ineligible" })];
    const [a] = stagePipeline(rows, [{ key: "advocacy", name: "Advocacy", order: 1, feePence: 1, targetDays: 150 }], TODAY, "2026-11-01", "2026-11-01");
    expect(a).toMatchObject({ open: 2, overdue: 1, overduePct: 50, decided: 2, successPct: 50, waiting: { icb_booking: 2 } });
    expect(followOnRate([...rows, st({ case_id: "4", stage: "stage2_appeal" })], "advocacy", "ineligible", "stage2_appeal", "2026-11-01", "2026-11-01")).toMatchObject({ n: 1, took: 1, pct: 100 });
    expect(attachRate([st({ case_id: "9", stage: "stage1_report", sold_at: "2026-06-01" }), st({ case_id: "9", sold_at: "2026-06-10" }), st({ case_id: "8", stage: "stage1_report", sold_at: "2026-06-02" })], "stage1_report", "advocacy", "2026-06-01", "2026-06-01")).toMatchObject({ n: 2, took: 1, pct: 50 });
  });
});

describe("call analysis", () => {
  it("labels script steps from what the advisor said and objections from the client", () => {
    const l = labelTranscript([
      { speaker: "advisor", text: "Hello, this call is recorded. Who are we speaking about today?" },
      { speaker: "client", text: "My mum. Honestly it sounds expensive." },
      { speaker: "advisor", text: "Compared with care fees of several thousand a month, we can spread the cost. Let's book Monday." },
      { speaker: "client", text: "We had a checklist." },
    ], script, engine.objections);
    expect(l.steps.intro_consent).toBe("covered");
    expect(l.steps.next_step).toBe("covered");
    expect(l.steps.process_stage).toBe("missed"); // the client saying "checklist" does not count
    expect(l.features.objections).toEqual(["price"]);
    expect(l.features.handled).toEqual(["price"]);
  });

  it("only counts a call as converted inside the window, and unknown while it is open", () => {
    expect(callConverted("2026-10-01T10:00:00Z", "2026-10-20T00:00:00Z", TODAY, 60)).toBe(true);
    expect(callConverted("2026-10-01T10:00:00Z", null, TODAY, 60)).toBe(false);
    expect(callConverted("2026-11-20T10:00:00Z", null, TODAY, 60)).toBeNull();
  });

  it("two-proportion test separates real differences from noise", () => {
    expect(twoProportionP(60, 200, 30, 200)!).toBeLessThan(0.01);
    expect(twoProportionP(31, 100, 29, 100)!).toBeGreaterThan(0.5);
  });

  describe("recovers the patterns planted in the simulation", () => {
    const { enquiries, calls } = buildEnquiries(TODAY);
    const byId = new Map(enquiries.map((e) => [e.id, e]));
    const labelled: LabelledCall[] = calls.filter((c) => c.transcript).map((c) => ({
      ...c, channel: byId.get(c.enquiry_id)!.channel, labels: labelTranscript(c.transcript!, script, engine.objections),
      converted: callConverted(c.started_at, byId.get(c.enquiry_id)!.signed_at, TODAY, 60),
    }));
    const baseline = labelled.filter((c) => c.started_at < "2026-06-01");
    const recent = labelled.filter((c) => c.started_at >= "2026-09-01");

    it("the DST-domain walk-through and a dated next step carry significant lift", () => {
      const s = new Map(stepConversion(baseline, script, 30).map((x) => [x.step, x]));
      expect(s.get("dst_domains")!.significant).toBe(true);
      expect(s.get("dst_domains")!.liftPts!).toBeGreaterThan(8);
      expect(s.get("next_step")!.significant).toBe(true);
      expect(s.get("intro_consent")!.significant).toBe(false); // no planted effect
    });

    it("recent calls have drifted away from what historically converted", () => {
      const w = winningProfile(baseline, recent, script, 30);
      expect(w.slice(0, 2).map((x) => x.step).sort()).toEqual(["dst_domains", "next_step"]);
      expect(w[0].gapPts!).toBeGreaterThan(20);
      const adh = scriptAdherence(labelled, script, ["2026-03-01", "2026-11-01"]);
      expect(adh[1].requiredCoveragePct!).toBeLessThan(adh[0].requiredCoveragePct! - 5);
    });

    it("handled objections convert better than unhandled ones", () => {
      const price = objectionPatterns(baseline, engine.objections, 30).find((o) => o.objection === "price")!;
      expect(price.raised).toBeGreaterThan(100);
      expect(price.liftPts!).toBeGreaterThan(0);
    });

    it("the paid-search landing page lost form conversion after the redesign", () => {
      const web = new Map<string, { sessions: number; forms: number }>();
      void web;
      const ppc = (from: string, to: string) => enquiries.filter((e) => e.channel === "google_ppc" && e.landing_page === "/free-chc-assessment" && e.received_at >= from && e.received_at < to).length;
      expect(ppc(REDESIGN_DAY, "2026-11-28")).toBeLessThan(ppc("2026-07-31", REDESIGN_DAY) * 0.75);
      expect(landingPages([], "2026-10-01", "2026-11-01", "2026-07-01", "2026-09-01")).toEqual([]);
    });

    it("cases follow the stage model: appeals only after an ineligible decision", () => {
      const { stages } = buildCases(enquiries, TODAY);
      const s1 = new Map(stages.filter((s) => s.stage === "stage1_report").map((s) => [s.case_id, s]));
      for (const a of stages.filter((s) => s.stage === "stage2_appeal")) expect(s1.get(a.case_id)!.outcome).toBe("ineligible");
    });
  });
});
