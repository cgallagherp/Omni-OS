// Builds the Business snapshot the runtime would load for the simulated Compass CHC data as of a
// given day, in memory (no database): the same generators the seed uses, aggregated the way
// loadBusiness aggregates them. For detector and tool unit tests.
import type { Business } from "../../src/lib/data/business";
import type { WebRow } from "../../src/lib/metrics/claims";
import { callConverted, labelTranscript, type LabelledCall, type Script } from "../../src/lib/metrics/calls";
import { addMonths } from "../../src/lib/metrics/revenue";
import { loadConfig } from "../../src/lib/config/seed";
import { ANCHOR, buildCases, buildCosts, buildEnquiries, buildWebAnalytics } from "../../simulation/compass/generate";

const cfg = loadConfig("config/compass-chc.json");

export function compassBusiness(today: string): Business {
  const engine = cfg.revenueEngine!;
  const lastMonth = addMonths(today.slice(0, 7) + "-01", -1);
  const { enquiries, calls, web } = buildEnquiries(today);
  const { cases, stages, complaints } = buildCases(enquiries, today);
  const { ledger, budgets, capacity, spend, headcount } = buildCosts(ANCHOR, addMonths(ANCHOR, 3));
  const webMonthly = new Map<string, WebRow>();
  for (const w of buildWebAnalytics(web, today)) {
    const k = `${w.day.slice(0, 7)}|${w.channel}|${w.campaign}|${w.landing_page}`;
    const r = webMonthly.get(k) ?? { month: w.day.slice(0, 7) + "-01", channel: w.channel, campaign: w.campaign, landing_page: w.landing_page, sessions: 0, engaged_sessions: 0, enquiry_forms: 0, call_clicks: 0 };
    r.sessions += w.sessions; r.engaged_sessions += w.engaged_sessions; r.enquiry_forms += w.enquiry_forms; r.call_clicks += w.call_clicks;
    webMonthly.set(k, r);
  }
  const scripts = engine.scripts.map((s, i) => ({ ...(s as Script), id: `script-${i}` }));
  const script = scripts.find((s) => s.callType === "first_call")!;
  const byId = new Map(enquiries.map((e) => [e.id, e]));
  const labelled: LabelledCall[] = calls.filter((c) => c.transcript).map((c) => ({
    id: c.id, enquiry_id: c.enquiry_id, started_at: c.started_at, call_type: c.call_type, team: c.team, duration_s: c.duration_s, outcome: c.outcome, direction: c.direction,
    channel: byId.get(c.enquiry_id)?.channel ?? null, labels: labelTranscript(c.transcript!, script, engine.objections),
    converted: callConverted(c.started_at, byId.get(c.enquiry_id)?.signed_at ?? null, today, engine.conversionWindowDays),
  }));
  return {
    today, lastMonth, kind: "claims_services", synthetic: true,
    thresholds: { ...cfg.thresholds },
    company: { name: cfg.company.name, currency: "GBP", business_model: { kind: "claims_services", revenueEngine: engine, segments: [], products: [] }, reporting: { thresholds: cfg.thresholds } },
    claims: {
      engine, web: [...webMonthly.values()].filter((w) => w.month <= lastMonth), spend: spend.filter((s) => s.month <= lastMonth), enquiries, cases, stages, complaints,
      capacity: capacity.filter((c) => c.month <= lastMonth), calls: labelled, unlabelledCalls: calls.length - labelled.length, scripts,
    },
    ledger, budgets, headcount: headcount.filter((h) => h.month <= lastMonth), people: [], customers: [], products: [], arr: [], plan: [], milestones: [], deps: [],
  } as unknown as Business;
}
