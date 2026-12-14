// Call and transcript import: parsing (CSV / JSON), validation, advisor-identity stripping and redaction.
import { describe, expect, it } from "vitest";
import { redact } from "@/lib/connectors/redact";
import { parseCalls, parseDuration, parseTranscriptText, readRecords } from "@/lib/connectors/calls-import";

describe("redaction", () => {
  const cases: [string, string, string][] = [
    ["email", "You can email me at jane.doe+chc@example.co.uk tomorrow.", "You can email me at [EMAIL] tomorrow."],
    ["UK mobile", "My number is 07700 900123.", "My number is [PHONE]."],
    ["UK landline", "Call us on (020) 7946 0018 please", "Call us on [PHONE] please"],
    ["+44", "Ring +44 7700 900 123 any time", "Ring [PHONE] any time"],
    ["NHS number", "Her NHS number is 943 476 5919.", "Her NHS number is [NHS_NUMBER]."],
    ["NHS number unspaced", "NHS no 9434765919", "NHS no [NHS_NUMBER]"],
    ["postcode", "She lives at 12 Acacia Avenue, Leeds LS1 4AP now.", "She lives at 12 Acacia Avenue, Leeds [POSTCODE] now."],
    ["postcode lower case", "it's sw1a 1aa", "it's [POSTCODE]"],
    ["date of birth phrase", "Her date of birth is 3rd of March 1938.", "Her date of birth is [DATE_OF_BIRTH]."],
    ["born in", "Mum was born in 1941 in Hull.", "Mum was born in [DATE_OF_BIRTH] in Hull."],
    ["DOB:", "DOB: 03/03/1938", "DOB: [DATE_OF_BIRTH]"],
    ["numeric date", "Admitted on 12/03/2024 to the ward.", "Admitted on [DATE_OF_BIRTH] to the ward."],
    ["long date", "She was assessed on 14 March 2025.", "She was assessed on [DATE_OF_BIRTH]."],
    ["US-style long date", "on March 14, 2025 we heard", "on [DATE_OF_BIRTH] we heard"],
    ["name introduced", "Hi, my name is Sarah Jones and I'm calling about Dad.", "Hi, my name is [NAME] and I'm calling about Dad."],
    ["title and surname", "Mrs Patel said the care home fees went up.", "Mrs [NAME] said the care home fees went up."],
    ["account number", "The reference is 12345678.", "The reference is [NUMBER]."],
  ];
  it.each(cases)("%s", (_label, input, output) => {
    expect(redact(input).text).toBe(output);
  });
  it("leaves ordinary sales conversation alone", () => {
    const s = "Our fees are a fixed fee per stage, around £7,400, and families are three times more likely to get funding. Can we book Thursday at 2?";
    expect(redact(s)).toEqual({ text: s, counts: {} });
  });
  it("counts what it removed", () => {
    expect(redact("a@b.co and c@d.co, 07700 900123").counts).toEqual({ email: 2, phone: 1 });
  });
});

describe("transcript text", () => {
  it("parses Advisor:/Client: lines, drops timestamps, joins continuation lines", () => {
    expect(parseTranscriptText("[00:00:01] Advisor: Hello, this call is recorded.\nClient: Hi.\nIt's about my mum.\n00:42 - Agent: Thanks")).toEqual([
      { speaker: "advisor", text: "Hello, this call is recorded." },
      { speaker: "client", text: "Hi. It's about my mum." },
      { speaker: "advisor", text: "Thanks" },
    ]);
  });
  it("refuses unknown speaker labels (often a person's name) without echoing them, unless mapped", () => {
    const t = "Sarah: Hello\nClient: Hi";
    expect(() => parseTranscriptText(t)).toThrow(/unknown speaker label/);
    try { parseTranscriptText(t); } catch (e) { expect((e as Error).message).not.toContain("Sarah"); }
    expect(parseTranscriptText(t, { sarah: "advisor" })[0]).toEqual({ speaker: "advisor", text: "Hello" });
  });
  it("parses durations", () => {
    expect(parseDuration("12:05")).toBe(725);
    expect(parseDuration("1:02:03")).toBe(3723);
    expect(parseDuration("600")).toBe(600);
    expect(parseDuration(61.6)).toBe(62);
    expect(Number.isNaN(parseDuration("ten minutes"))).toBe(true);
  });
});

const CSV = `call_id,lead_id,start_time,direction,call_type,team,duration,disposition,advisor_name,Agent Email,transcript
C-1,ENQ-9,2026-12-01T10:15:00Z,Inbound,First Call,Sales,12:05,proposal_sent,Sarah Jones,sarah@compass.example,"Advisor: Hello, this call is recorded. Who are we speaking about today?
Client: My mum, born in 1938. Call me on 07700 900123.
Advisor: Thanks. What's her postcode?
Client: LS1 4AP"
C-2,,2026-12-01 11:00,out,follow_up,sales,300,no_answer,Tom,tom@compass.example,
C-3,ENQ-10,not a date,inbound,first_call,sales,60,,Ann,,
C-4,ENQ-11,2026-12-02T09:00:00Z,sideways,first_call,sales,60,,,,
`;

describe("CSV import", () => {
  const r = parseCalls(CSV);
  it("validates and normalises good rows", () => {
    expect(r.calls.map((c) => c.id)).toEqual(["C-1", "C-2"]);
    expect(r.calls[0]).toMatchObject({ enquiry_id: "ENQ-9", started_at: "2026-12-01T10:15:00.000Z", direction: "inbound", call_type: "first_call", team: "sales", duration_s: 725, outcome: "proposal_sent" });
    expect(r.calls[1]).toMatchObject({ enquiry_id: null, direction: "outbound", duration_s: 300, transcript: null });
  });
  it("rejects invalid rows with the reason", () => {
    expect(r.rejected).toEqual([
      { row: 3, id: "C-3", error: "started_at: started_at is not a date" },
      { row: 4, id: "C-4", error: expect.stringMatching(/^direction:/) },
    ]);
  });
  it("drops advisor identity fields and never stores their values", () => {
    expect(r.droppedAdvisorFields.sort()).toEqual(["Agent Email", "advisor_name"]);
    expect(r.droppedAdvisorValues).toBe(5);
    const stored = JSON.stringify(r.calls);
    for (const v of ["Sarah", "sarah@compass.example", "Tom", "Ann"]) expect(stored).not.toContain(v);
  });
  it("redacts transcripts before they are stored", () => {
    expect(r.calls[0].transcript).toEqual([
      { speaker: "advisor", text: "Hello, this call is recorded. Who are we speaking about today?" },
      { speaker: "client", text: "My mum, born in [DATE_OF_BIRTH]. Call me on [PHONE]." },
      { speaker: "advisor", text: "Thanks. What's her postcode?" },
      { speaker: "client", text: "[POSTCODE]" },
    ]);
    expect(r.redactions).toEqual({ date_of_birth: 1, phone: 1, postcode: 1 });
  });
});

describe("JSON import", () => {
  it("accepts {calls:[...]} with speaker turns and drops agent fields", () => {
    const json = JSON.stringify({ calls: [{
      id: "C-9", enquiry_id: "ENQ-1", started_at: "2026-12-03T14:00:00+00:00", direction: "outbound", call_type: "proposal_call", team: "Sales", duration_s: 540, outcome: "signed",
      agent: { name: "Priya", id: 42 }, user_id: "u-7",
      transcript: [{ speaker: "Agent", text: "Hi, it's the advisor team." }, { role: "customer", text: "My email is pat@example.com" }],
    }] });
    const r = parseCalls(json);
    expect(r.rejected).toEqual([]);
    expect(r.calls[0].transcript).toEqual([{ speaker: "advisor", text: "Hi, it's the advisor team." }, { speaker: "client", text: "My email is [EMAIL]" }]);
    expect(r.droppedAdvisorFields.sort()).toEqual(["agent", "user_id"]);
    expect(JSON.stringify(r.calls)).not.toContain("Priya");
  });
  it("rejects duplicates and unknown speakers per record", () => {
    const r = parseCalls(JSON.stringify([
      { id: "A", started_at: "2026-12-01T10:00:00Z", direction: "inbound", call_type: "first_call", duration: 10 },
      { id: "A", started_at: "2026-12-01T10:00:00Z", direction: "inbound", call_type: "first_call", duration: 10 },
      { id: "B", started_at: "2026-12-01T10:00:00Z", direction: "inbound", call_type: "first_call", duration: 10, transcript: [{ speaker: "Bob", text: "hi" }] },
    ]));
    expect(r.calls.map((c) => c.id)).toEqual(["A"]);
    expect(r.rejected.map((x) => x.error)).toEqual(["duplicate call id A", expect.stringMatching(/unknown speaker label/)]);
  });
  it("reads CSV or JSON by content", () => {
    expect(readRecords("[]")).toEqual([]);
    expect(readRecords("id,direction\nX,inbound\n")).toEqual([{ id: "X", direction: "inbound" }]);
    expect(() => readRecords('{"rows": []}')).toThrow(/array of calls/);
  });
});
