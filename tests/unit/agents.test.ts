import { describe, expect, it } from "vitest";
import { checkFinding, numbersInText } from "../../src/lib/agents/grounding";
import { draftPlaybookFromPassages, validatePlaybook } from "../../src/lib/agents/playbook";
import { assessmentGuard, PAYLOADS } from "../../src/lib/agents/types";
import { FERNWOOD_DOCS } from "../../simulation/infoshare/generate";
import { loadConfig } from "../../src/lib/config/seed";
import { CompanyConfig } from "../../src/lib/config/schema";

describe("grounding: models cannot introduce their own numbers", () => {
  const ev = new Map<string, unknown>([["e1", { opening: 4000000, closing: 3350642, changePct: -16.2, movements: { churn: -150000 } }]]);
  it("accepts numbers that appear in the cited evidence", () => {
    const r = checkFinding({ kind: "confirmed", statement: "ARR fell from £4,000,000 to £3,350,642 (-16.2%), churn £150,000.", evidenceIds: ["e1"], figures: [{ label: "Opening", evidenceId: "e1", path: "opening" }], confidence: "high" }, ev);
    expect(r.ok).toBe(true);
    expect(r.finding.kind).toBe("confirmed");
  });
  it("downgrades a confirmed finding with an invented figure", () => {
    const r = checkFinding({ kind: "confirmed", statement: "This will cost £2.4m in lost ARR next year.", evidenceIds: ["e1"], figures: [], confidence: "high" }, ev);
    expect(r.finding.kind).toBe("hypothesis");
    expect(r.notes.join(" ")).toMatch(/not found in cited evidence/);
  });
  it("drops citations and figures that do not resolve", () => {
    const r = checkFinding({ kind: "confirmed", statement: "Something happened.", evidenceIds: ["nope"], figures: [{ label: "x", evidenceId: "e1", path: "missing.path" }], confidence: "high" }, ev);
    expect(r.finding.evidenceIds).toEqual([]);
    expect(r.finding.figures).toEqual([]);
    expect(r.finding.kind).toBe("hypothesis");
  });
  it("ignores small counts and years", () => {
    expect(numbersInText("3 of 5 customers in 2026 renewed")).toEqual([]);
    expect(numbersInText("renewing in the next 120 days")).toEqual([]);
    expect(numbersInText("lost 120 customers")).toHaveLength(1);
  });
});

describe("integration playbooks", () => {
  const passages = FERNWOOD_DOCS.flatMap((d, di) => d.passages.map(([heading, text], i) => ({ passage_id: `p${di}_${i}`, title: d.title, heading, text })));
  const people = [{ id: "00000000-0000-4000-8000-000000000001", title: "Group Financial Controller" }, { id: "00000000-0000-4000-8000-000000000002", title: "Integration Director" }];
  it("drafts cited items with owners and dates from management objectives", () => {
    const pb = draftPlaybookFromPassages(passages, people, "2026-09-01");
    const tsa = pb.items.find((i) => i.key === "objective_1")!;
    expect(tsa.due_date).toBe("2026-11-30");
    expect(tsa.owner_id).toBe(people[0].id);
    expect(tsa.depends_on).toContain("data_migration");
    const { playbook } = validatePlaybook(pb, passages);
    expect(playbook.items.every((i) => i.basis === "recommendation" || i.citations.length > 0)).toBe(true);
  });
  it("demotes fabricated citations and forces human-only work", () => {
    const pb = draftPlaybookFromPassages(passages, people, "2026-09-01");
    pb.items[0].citations = [{ passage_id: pb.items[0].citations[0].passage_id, quote: "a sentence that is not in the document" }];
    const consent = pb.items.find((i) => /consent/i.test(i.title))!;
    consent.human_only = false;
    const { playbook, notes } = validatePlaybook(pb, passages);
    expect(playbook.items[0].basis).toBe("recommendation");
    expect(playbook.items.find((i) => i.key === consent.key)!.human_only).toBe(true);
    expect(notes.length).toBeGreaterThan(0);
  });
});

describe("action payloads and individual-assessment guard", () => {
  it("rejects payloads that read as an assessment of a person", () => {
    expect(assessmentGuard({ body: "Sam is underperforming and should be put on a capability procedure" })).not.toBeNull();
    expect(assessmentGuard({ body: "Please reply with the date the blocker will be removed." })).toBeNull();
  });
  it("payload schemas are strict", () => {
    expect(PAYLOADS.internal_task.safeParse({ title: "Do it now", detail: "", owner_id: "00000000-0000-4000-8000-000000000001", due_date: "2026-11-10", extra: 1 }).success).toBe(false);
  });
});

describe("company configuration", () => {
  it("the Infoshare+ configuration is valid and references are consistent", () => {
    const c = loadConfig("config/infoshare.json");
    expect(c.company.name).toBe("Infoshare+");
    expect(c.agents.map((a) => a.key).sort()).toEqual(["ceo", "commercial", "cost", "execution", "integration", "ma", "principal", "retention", "revenue"]);
  });
  it("configuration cannot grant live write access to a data source", () => {
    const c = JSON.parse(JSON.stringify(loadConfig("config/infoshare.json")));
    c.dataSources[0].mode = "live_write";
    expect(CompanyConfig.safeParse(c).success).toBe(false);
  });
});
