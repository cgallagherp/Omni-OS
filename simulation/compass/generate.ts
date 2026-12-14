// SIMULATED Compass CHC business data for the demonstration, tests and acceptance scenarios.
// Every enquiry, call, transcript, case, fee and figure is invented and flagged synthetic; the
// shape follows Compass's real model (free assessment → Stage 1 report → advocacy at the DST →
// appeals, plus retrospective claims) and volumes sit inside the ranges in Omni's own papers,
// but no number here is Compass's actual data. Loaded through the os_sync role exactly as the
// GA4, Zoho CRM, telephony and finance connectors will load governed data.
//
// Embedded scenarios (last closed month = ANCHOR, Nov 2026):
//  1. Lead generation — the Google Ads landing page /free-chc-assessment was redesigned on
//     28 Sep 2026; its enquiry-form rate fell from ~6% to ~3.5% with sessions unchanged, so paid
//     search enquiries fell and cost per enquiry rose ~40%.
//  2. Conversion — from Jul 2026 first calls cover the DST care-domain walk-through and a dated
//     next step much less often (new advisors, no refresher training). Historically both carried
//     large conversion lift; enquiry → signed has fallen.
//  3. Delivery — two ICB areas (Birmingham and Solihull; Black Country) are taking far longer to
//     book DST meetings since Jun 2026; open advocacy stages past target are rising.
//  4. Client outcomes — complaints about delays and communication have risen with (3).
//  5. Upsell — Stage 1 → advocacy attach has fallen from ~65% to ~55% for sales since Jul 2026.
//  6. Cost — the regional TV trial (Granada) was extended from Sep without budget.
import type pg from "pg";
import { addMonths, monthsBetween } from "../../src/lib/metrics/revenue";
import { labelTranscript, type Turn, type Script, type Objection } from "../../src/lib/metrics/calls";

export const ANCHOR = "2026-11-01";
export const HISTORY_START = "2025-01-01";
/** generation starts earlier so cases already in flight in Jan 2025 exist; reports start at HISTORY_START */
export const GEN_START = "2024-05-01";
export const DEFAULT_TODAY = "2026-12-10";
export const TRANSCRIPTS_FROM = "2025-12-01";

export function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export type R = () => number;
export const pick = <T,>(r: R, xs: readonly T[]) => xs[Math.floor(r() * xs.length)];
export const weighted = <T extends string>(r: R, w: Record<T, number>): T => { const tot = Object.values<number>(w).reduce((a, b) => a + b, 0); let x = r() * tot; for (const [k, v] of Object.entries<number>(w)) { x -= v; if (x <= 0) return k as T; } return Object.keys(w)[0] as T; };
export const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));
const addDays = (d: string, n: number) => new Date(Date.parse(d.slice(0, 10)) + Math.round(n) * 86_400_000).toISOString().slice(0, 10);
const at = (d: string, hour: number) => `${d}T${String(Math.floor(hour)).padStart(2, "0")}:${String(Math.floor((hour % 1) * 60)).padStart(2, "0")}:00Z`;
export const daysIn = (m: string) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate();
export const gauss = (r: R) => { let s = 0; for (let i = 0; i < 6; i++) s += r(); return (s - 3) / Math.sqrt(0.5); };

export const CHANNELS = ["google_ppc", "regional_tv", "organic_search", "direct_brand", "reviews_referral", "partners"] as const;
export type Channel = (typeof CHANNELS)[number];
export const MIX: Record<Channel, number> = { google_ppc: 0.45, regional_tv: 0.14, organic_search: 0.15, direct_brand: 0.12, reviews_referral: 0.07, partners: 0.07 };
export const WEB_SHARE: Record<Channel, number> = { google_ppc: 0.85, regional_tv: 0.25, organic_search: 0.9, direct_brand: 0.6, reviews_referral: 0.9, partners: 0 };
export const PAGES: Record<Channel, string[]> = {
  google_ppc: ["/free-chc-assessment", "/nhs-continuing-healthcare-funding"],
  regional_tv: ["/", "/tv"],
  organic_search: ["/what-is-continuing-healthcare", "/chc-checklist-explained", "/"],
  direct_brand: ["/", "/contact"],
  reviews_referral: ["/reviews", "/"],
  partners: ["/partners"],
};
export const FORM_RATE: Record<string, number> = { "/free-chc-assessment": 0.06, "/nhs-continuing-healthcare-funding": 0.045, "/": 0.03, "/tv": 0.05, "/what-is-continuing-healthcare": 0.012, "/chc-checklist-explained": 0.015, "/contact": 0.09, "/reviews": 0.035, "/partners": 0.05 };
export const REDESIGN_DAY = "2026-09-28";
export const ICBS = ["Birmingham and Solihull", "Black Country", "Coventry and Warwickshire", "Greater Manchester", "West Yorkshire", "North East and North Cumbria", "Kent and Medway", "Surrey Heartlands", "Bristol, North Somerset and South Gloucestershire", "Cheshire and Merseyside", "Nottingham and Nottinghamshire", "Hampshire and Isle of Wight"];
export const SLOW_ICBS = new Set(["Birmingham and Solihull", "Black Country"]);
export const FEES: Record<string, number> = { stage1_report: 740_000, advocacy: 390_000, stage2_appeal: 640_000, nhse_irp: 720_000, retrospective: 520_000 };
/** fee list in force on a date (rises Jan and Jul 2026) */
export const feeOn = (stage: string, d: string) => Math.round(FEES[stage] / (d < "2026-01-01" ? 1.1025 : d < "2026-07-01" ? 1.05 : 1) / 100) * 100;

/** Step coverage probabilities on a first call, by month (scenario 2 from Jul 2026). */
export function coverage(step: string, month: string): number {
  const base: Record<string, number> = { intro_consent: 0.95, situation: 0.92, dst_domains: 0.8, process_stage: 0.85, case_strength: 0.72, fees_plan: 0.86, evidence: 0.6, next_step: 0.82, summary_close: 0.66 };
  const decay = Math.max(0, monthsBetween("2026-06-01", month).length - 1); // 0 through Jun, 1 in Jul … 5 in Nov
  if (step === "dst_domains") return Math.max(0.42, base[step] - 0.075 * decay);
  if (step === "next_step") return Math.max(0.48, base[step] - 0.068 * decay);
  return base[step];
}
/** conversion effect (logit) of covering each step; the simulated "truth" the analysis should recover */
export const STEP_EFFECT: Record<string, number> = { dst_domains: 0.75, next_step: 0.85, fees_plan: 0.3, evidence: 0.25, case_strength: 0.2 };

// ---- transcripts ------------------------------------------------------------------------------
const REL = ["mum", "dad", "husband", "wife", "aunt", "grandmother", "father-in-law"] as const;
const ADVISOR_LINES: Record<string, string[]> = {
  intro_consent: ["Hello, it's the specialist advisor team at Compass CHC. Before we start, this call is recorded for training and quality. Who are we speaking about today?", "Thanks for waiting. Just so you know, this call is recorded for quality. Can I check who are we speaking about today?"],
  situation: ["Can you tell me about where your {rel} is living now, at home or in a care home?", "Tell me about the care your {rel} receives day to day and where your {rel} is living."],
  dst_domains: ["I'd like to go through the care domains the NHS looks at: behaviour, cognition, mobility, nutrition, continence and breathing. Let's start with behaviour.", "The assessment covers twelve care domains, so I'll ask about cognition, mobility and nutrition, then medication and skin."],
  process_stage: ["Has there been a checklist yet, or a decision support tool meeting with the integrated care board?", "So you're at the checklist stage. After that the ICB arranges a full decision support tool meeting."],
  case_strength: ["From what you've told me, in our view this is a strong case, and I'll be honest with you about why.", "I'll be honest: in our view this is a good case, with a couple of domains we'd need evidence for."],
  fees_plan: ["Our fees are a fixed fee per stage, it's not a no win no fee arrangement, and there's a payment plan if that helps.", "We charge a fixed fee per stage, paid upfront, and we can set up a payment plan over three instalments."],
  evidence: ["Families we support are around three times more likely to get funding, and you can read our Trustpilot reviews.", "Our success rate is far above the national average, and the Trustpilot reviews are worth a look."],
  next_step: ["I'll send you the proposal today, and can we book a time on Thursday at two to go through it?", "Let's book the next call for Monday morning and I'll send you the proposal before then."],
  summary_close: ["To summarise: we've covered your {rel}'s needs and the stages. Do you have any questions for me?", "So, to summarise where we are, and are there any questions before we finish?"],
};
const FILLER_ADVISOR = ["Okay, thank you, that's really helpful.", "I understand, that sounds like a lot to deal with.", "Right, let me just note that down.", "Thanks. We see that quite often."];
const CLIENT_LINES = ["My {rel} has dementia and needs help with almost everything now.", "Since the fall last spring my {rel} can't walk without two carers.", "The care home fees are over six thousand a month and the savings are nearly gone.", "My {rel} gets very agitated in the evenings and has been rushed into hospital twice.", "We had a nurse visit but nobody explained what happens next.", "Yes, that's right.", "I see.", "Okay."];
export const OBJECTION_LINES: Record<string, { client: string[]; response: string[] }> = {
  price: { client: ["Honestly it sounds expensive, I'm not sure we can afford it.", "That's a lot of money on top of the care fees."], response: ["I understand. Compared with care fees of several thousand a month, it can help to spread the cost.", "That's fair. Compared with care fees the stage fee is usually recovered quickly if funding is awarded, and we can spread the cost."] },
  think: { client: ["I need to think about it and talk to my brother first.", "Let me think about it and speak to the family."], response: ["Of course. What would help you decide? I'm happy to talk it through with your brother too.", "Absolutely. What would help you decide, and shall I be happy to talk it through with the family on a call?"] },
  diy: { client: ["Can't we just do it ourselves with the social worker?", "Couldn't we do it ourselves? The social worker said she'd help."], response: ["Some families do it on their own. The difference is the evidence report and having an advocate in the room.", "Families can do it themselves; we find the evidence report and advocacy make the difference at the DST."] },
  nwnf: { client: ["Is it no win no fee?", "Do you work on a no win no fee basis?"], response: ["That's why we don't work on a contingency: you know the full cost of each stage before you decide.", "Here's why we don't work on a contingency, so there are no surprises if funding is backdated."] },
  already: { client: ["She's already been assessed and they said no.", "We already had a checklist and it came back negative."], response: ["You can still challenge that. We'd review the decision and the records first.", "A negative result can still be challenged; we would review the decision with you."] },
};

export function buildTranscript(r: R, covered: Record<string, boolean>, objections: { key: string; handled: boolean }[]): Turn[] {
  const rel = pick(r, REL);
  const fill = (s: string) => s.replaceAll("{rel}", rel);
  const t: Turn[] = [];
  const say = (speaker: "advisor" | "client", s: string) => t.push({ speaker, text: fill(s) });
  if (covered.intro_consent) say("advisor", pick(r, ADVISOR_LINES.intro_consent)); else say("advisor", "Hello, it's Compass CHC returning your enquiry. How can I help?");
  say("client", `It's about my ${rel}.`);
  const order = ["situation", "dst_domains", "process_stage", "case_strength", "fees_plan", "evidence", "next_step", "summary_close"];
  const objAfter = new Map<string, { key: string; handled: boolean }[]>();
  for (const o of objections) { const after = o.key === "already" ? "process_stage" : o.key === "think" ? "next_step" : "fees_plan"; objAfter.set(after, [...(objAfter.get(after) ?? []), o]); }
  for (const s of order) {
    if (covered[s]) { say("advisor", pick(r, ADVISOR_LINES[s])); say("client", pick(r, CLIENT_LINES)); }
    else if (r() < 0.5) { say("advisor", pick(r, FILLER_ADVISOR)); say("client", pick(r, CLIENT_LINES)); }
    for (const o of objAfter.get(s) ?? []) {
      say("client", pick(r, OBJECTION_LINES[o.key].client));
      say("advisor", o.handled ? pick(r, OBJECTION_LINES[o.key].response) : pick(r, FILLER_ADVISOR));
    }
  }
  say("advisor", "Thank you for your time today.");
  return t;
}

// ---- enquiries, calls, cases ------------------------------------------------------------------
export interface SimEnquiry { id: string; received_at: string; channel: Channel; campaign: string | null; landing_page: string | null; region: string; route: string; assessed_at: string | null; strength: string | null; proposal_at: string | null; signed_at: string | null; lost_reason: string | null }
export interface SimCall { id: string; enquiry_id: string; started_at: string; direction: string; call_type: string; team: string; duration_s: number; outcome: string; transcript: Turn[] | null }
export interface SimStage { case_id: string; stage: string; sold_at: string; fee_pence: number; started_at: string | null; submitted_at: string | null; decided_at: string | null; outcome: string | null; waiting_on: string | null }

export function monthlyEnquiries(m: string) {
  const i = monthsBetween(GEN_START, m).length - 9;
  const season = 1 + 0.06 * Math.cos(((+m.slice(5, 7) - 1) / 12) * 2 * Math.PI); // winter peak
  return Math.round(1700 * Math.pow(1.016, i) * season);
}

export function buildEnquiries(today: string) {
  const r = rng(20261214);
  const es: SimEnquiry[] = [];
  const calls: SimCall[] = [];
  const web = new Map<string, { day: string; channel: string; page: string; forms: number }>();
  let n = 0;
  for (const m of monthsBetween(GEN_START, addMonths(today.slice(0, 7) + "-01", 0))) {
    const total = monthlyEnquiries(m);
    for (let d = 1; d <= daysIn(m); d++) {
      const day = `${m.slice(0, 8)}${String(d).padStart(2, "0")}`;
      if (day > today) break;
      const dow = new Date(day).getUTCDay();
      const perDay = (total / daysIn(m)) * (dow === 0 || dow === 6 ? 0.6 : 1.16);
      for (const ch of CHANNELS) {
        const share = MIX[ch] * (ch === "partners" ? Math.max(0.6, 0.7 + 0.6 * ((monthsBetween(HISTORY_START, m).length - 1) / 24)) : 1);
        const expected = perDay * share;
        for (const page of PAGES[ch]) {
          // scenario 1: the redesigned PPC landing page converts far less
          const pageShare = 1 / PAGES[ch].length;
          let k = expected * pageShare;
          if (page === "/free-chc-assessment" && day >= REDESIGN_DAY) k *= 0.58;
          const count = Math.floor(k) + (r() < k - Math.floor(k) ? 1 : 0);
          for (let j = 0; j < count; j++) {
            const id = `E${String(++n).padStart(6, "0")}`;
            const isWeb = r() < WEB_SHARE[ch];
            const received = at(day, 7 + r() * 14);
            const e: SimEnquiry = { id, received_at: received, channel: ch, campaign: ch === "google_ppc" ? pick(r, ["CHC funding - exact", "CHC care home fees", "Brand"]) : ch === "regional_tv" ? pick(r, ["ITV Central", "ITV Granada", "ITV Yorkshire"]) : null,
              landing_page: isWeb ? page : null, region: pick(r, ICBS), route: ch === "partners" ? "partner" : isWeb ? "web_form" : "phone", assessed_at: null, strength: null, proposal_at: null, signed_at: null, lost_reason: null };
            es.push(e);
            if (isWeb) { const key = `${day}|${ch}|${page}`; const w = web.get(key) ?? { day, channel: ch, page, forms: 0 }; w.forms++; web.set(key, w); }
            simulateEnquiry(r, e, calls, today);
          }
        }
      }
    }
  }
  return { enquiries: es, calls, web: [...web.values()] };
}

function simulateEnquiry(r: R, e: SimEnquiry, calls: SimCall[], today: string) {
  const recv = e.received_at.slice(0, 10);
  if (r() > 0.7) { e.lost_reason = pick(r, ["no response", "not proceeding", "duplicate", "out of scope"]); return; }
  const assessed = addDays(recv, Math.floor(r() * 3));
  if (assessed > today) return;
  e.assessed_at = at(assessed, 9 + r() * 8);
  e.strength = weighted(r, { strong: 12, good: 20, balanced: 30, not_eligible: 38 });
  if (e.strength === "not_eligible") { e.lost_reason = "not eligible on triage"; return; }
  if (e.strength === "balanced") {
    if (r() < 0.3) e.proposal_at = at(addDays(assessed, 1), 11);
    if (e.proposal_at && r() < 0.12) { const s = addDays(assessed, 5 + r() * 30); if (s <= today) e.signed_at = at(s, 12); }
    if (!e.signed_at) e.lost_reason = "balanced case, not progressed";
    return;
  }
  // strong / good: a specialist advisor first call against the script
  const month = assessed.slice(0, 7) + "-01";
  const steps = ["intro_consent", "situation", "dst_domains", "process_stage", "case_strength", "fees_plan", "evidence", "next_step", "summary_close"];
  const covered: Record<string, boolean> = {};
  for (const s of steps) covered[s] = r() < coverage(s, month);
  const objections: { key: string; handled: boolean }[] = [];
  for (const [k, p] of [["price", 0.35], ["think", 0.3], ["already", 0.15], ["diy", 0.12], ["nwnf", 0.1]] as const) if (r() < p) objections.push({ key: k, handled: r() < 0.6 });
  let logit = e.strength === "strong" ? -2.3 : -3.0;
  for (const [s, eff] of Object.entries(STEP_EFFECT)) if (covered[s]) logit += eff;
  for (const o of objections) logit += o.handled ? -0.05 : -0.5;
  const callAt = at(assessed, 10 + r() * 7);
  const signs = r() < sigmoid(logit);
  const stepsCovered = Object.values(covered).filter(Boolean).length;
  calls.push({ id: `CL${e.id.slice(1)}`, enquiry_id: e.id, started_at: callAt, direction: "outbound", call_type: "first_call", team: r() < 0.7 ? "specialist_advisors" : "new_enquiries",
    duration_s: Math.round(420 + stepsCovered * 95 + objections.length * 80 + r() * 240), outcome: "proposal_sent",
    transcript: month >= TRANSCRIPTS_FROM ? buildTranscript(r, covered, objections) : null });
  e.proposal_at = at(addDays(assessed, r() < 0.8 ? 0 : 1), 16);
  if (signs) {
    const s = addDays(assessed, 2 + Math.min(55, -Math.log(1 - r()) * 12));
    if (s <= today) e.signed_at = at(s, 9 + r() * 8);
  }
  if (!e.signed_at && addDays(assessed, 60) < today) e.lost_reason = pick(r, ["chose not to proceed", "cost", "doing it themselves", "no response after proposal"]);
}

export function buildCases(es: SimEnquiry[], today: string) {
  const r = rng(77001);
  const cases: { id: string; enquiry_id: string; opened_at: string; region: string; care_setting: string; status: string; closed_at: string | null }[] = [];
  const stages: SimStage[] = [];
  const complaints: { id: string; case_id: string; opened_at: string; closed_at: string | null; category: string; upheld: boolean | null }[] = [];
  const due = (d: string | null) => (d && d <= today ? d : null);
  for (const e of es) {
    if (!e.signed_at) continue;
    const S = e.signed_at.slice(0, 10);
    const id = `K${e.id.slice(1)}`;
    const c = { id, enquiry_id: e.id, opened_at: S, region: e.region, care_setting: r() < 0.72 ? "care home" : "own home", status: "active", closed_at: null as string | null };
    cases.push(c);
    if (r() < 0.05) { // retrospective claim only
      const sub = due(addDays(S, 70 + r() * 60)), dec = sub ? due(addDays(sub, 180 + r() * 120)) : null;
      stages.push({ case_id: id, stage: "retrospective", sold_at: S, fee_pence: feeOn("retrospective", S), started_at: due(addDays(S, 3)), submitted_at: sub, decided_at: dec, outcome: dec ? (r() < 0.6 ? "refund_awarded" : "no_refund") : null, waiting_on: sub ? null : "medical_records" });
      if (dec) { c.status = "closed"; c.closed_at = dec; }
      continue;
    }
    // Stage 1 report: turnaround improved through 2025–26
    const i = monthsBetween(HISTORY_START, S.slice(0, 7) + "-01").length;
    const meanDays = Math.max(38, 85 - i * 3);
    const s1Sub = due(addDays(S, Math.max(12, meanDays * (1 + 0.3 * gauss(r)))));
    const withdrawn = r() < 0.06;
    // advocacy attach (scenario 5)
    const attach = S >= "2026-07-01" ? 0.55 : 0.655;
    const hasAdv = r() < attach;
    const advSold = hasAdv ? (r() < 0.85 ? S : addDays(S, 5 + r() * 40)) : null;
    // DST booking (scenario 3: two ICBs slow since Jun 2026)
    const slow = SLOW_ICBS.has(e.region) && s1Sub !== null && s1Sub >= "2026-06-01";
    const dst = s1Sub ? addDays(s1Sub, Math.max(21, (slow ? 150 : 72) * (1 + 0.25 * gauss(r)))) : null;
    const dstHeld = due(dst);
    const decided = dstHeld ? due(addDays(dstHeld, 21 + r() * 20)) : null;
    const eligible = r() < (hasAdv ? 0.54 : 0.41);
    const wDate = withdrawn ? due(addDays(S, 20 + r() * 200)) : null;
    const stopped = (d: string | null) => (wDate && d && d > wDate ? null : d);
    const outcome = wDate ? "withdrawn" : decided ? (eligible ? "eligible" : "ineligible") : null;
    stages.push({ case_id: id, stage: "stage1_report", sold_at: S, fee_pence: feeOn("stage1_report", S), started_at: due(addDays(S, 2)), submitted_at: stopped(s1Sub), decided_at: wDate ?? stopped(decided), outcome,
      waiting_on: !s1Sub && !wDate ? (r() < 0.6 ? "medical_records" : "drafting") : null });
    if (advSold && advSold <= today) stages.push({ case_id: id, stage: "advocacy", sold_at: advSold, fee_pence: feeOn("advocacy", advSold), started_at: s1Sub, submitted_at: stopped(dstHeld), decided_at: wDate && (!decided || wDate < decided) ? wDate : stopped(decided), outcome,
      waiting_on: wDate ? null : !s1Sub ? "stage1_report" : !dstHeld ? (r() < 0.85 ? "icb_booking" : "client") : null });
    if (wDate) { c.status = "withdrawn"; c.closed_at = wDate; continue; }
    if (outcome === "eligible") { c.status = "eligible"; c.closed_at = decided; }
    // complaints (scenario 4): long DST waits generate delay complaints
    const waitDays = s1Sub ? Math.min(Date.parse(today) - Date.parse(s1Sub), Date.parse(dst ?? today) - Date.parse(s1Sub)) / 86_400_000 : 0;
    if (waitDays > 110 && r() < 0.3) { const d = addDays(s1Sub!, 110 + r() * 20); if (d <= today) complaints.push({ id: `Q${id.slice(1)}`, case_id: id, opened_at: d, closed_at: due(addDays(d, 10 + r() * 20)), category: pick(r, ["delays", "communication"]), upheld: r() < 0.4 }); }
    else if (r() < 0.07) { const d = addDays(S, 10 + r() * 150); if (d <= today) complaints.push({ id: `Q${id.slice(1)}`, case_id: id, opened_at: d, closed_at: due(addDays(d, 14)), category: pick(r, ["fees", "communication", "report quality"]), upheld: r() < 0.3 }); }
    if (outcome !== "ineligible" || !decided) continue;
    // appeals
    if (r() < 0.42) {
      const sold = addDays(decided, 10 + r() * 30);
      if (sold > today) continue;
      const sub = due(addDays(sold, 25 + r() * 15)), dec = sub ? due(addDays(sub, 120 + r() * 60)) : null;
      const ok = r() < 0.33;
      stages.push({ case_id: id, stage: "stage2_appeal", sold_at: sold, fee_pence: feeOn("stage2_appeal", sold), started_at: due(addDays(sold, 2)), submitted_at: sub, decided_at: dec, outcome: dec ? (ok ? "eligible" : "ineligible") : null, waiting_on: sub ? (dec ? null : "icb_decision") : "drafting" });
      if (dec && ok) { c.status = "eligible"; c.closed_at = dec; }
      else if (dec && r() < 0.25) {
        const s3 = addDays(dec, 14 + r() * 30);
        if (s3 <= today) { const sub3 = due(addDays(s3, 30)), dec3 = sub3 ? due(addDays(sub3, 200 + r() * 80)) : null;
          stages.push({ case_id: id, stage: "nhse_irp", sold_at: s3, fee_pence: feeOn("nhse_irp", s3), started_at: due(addDays(s3, 3)), submitted_at: sub3, decided_at: dec3, outcome: dec3 ? (r() < 0.3 ? "eligible" : "ineligible") : null, waiting_on: sub3 ? (dec3 ? null : "nhse_panel") : "drafting" }); }
      } else if (dec) { c.status = "ineligible_closed"; c.closed_at = addDays(dec, 60) <= today ? addDays(dec, 60) : null; }
    } else if (addDays(decided, 60) <= today) { c.status = "ineligible_closed"; c.closed_at = addDays(decided, 60); }
  }
  return { cases, stages, complaints };
}

/** Revenue recognised when a stage's work is delivered (report issued, DST held, appeal lodged). */
export function buildFinance(stages: SimStage[], through: string, budgetThrough: string) {
  const line = (s: string) => (s === "stage1_report" ? "stage1_fees" : s === "advocacy" ? "advocacy_fees" : s === "retrospective" ? "retrospective_fees" : "appeal_fees");
  const actual = new Map<string, number>();
  for (const s of stages) if (s.submitted_at && s.submitted_at >= HISTORY_START && s.submitted_at.slice(0, 7) + "-01" <= through) { const k = `${s.submitted_at.slice(0, 7)}-01|${line(s.stage)}`; actual.set(k, (actual.get(k) ?? 0) + s.fee_pence); }
  const rows: { month: string; line: string; scenario: "actual" | "budget"; amount_pence: number }[] = [];
  for (const [k, v] of actual) { const [month, l] = k.split("|"); rows.push({ month, line: l, scenario: "actual", amount_pence: v }); }
  // budget: the plan set each January — prior year's run-rate by line plus planned growth (38% FY26)
  const lines = ["stage1_fees", "advocacy_fees", "appeal_fees", "retrospective_fees"];
  for (const m of monthsBetween(addMonths(HISTORY_START, 1), budgetThrough)) {
    for (const l of lines) {
      const ref = [-3, -2, -1].map((k) => actual.get(`${addMonths(m.slice(0, 4) + "-01-01", k)}|${l}`) ?? 0);
      const base = m < "2026-01-01" ? (actual.get(`${addMonths(m, -1)}|${l}`) ?? 0) * 1.03 : (ref.reduce((a, b) => a + b, 0) / 3) * (1 + 0.016 * (+m.slice(5, 7) - 1)) * 1.04;
      if (base > 0) rows.push({ month: m, line: l, scenario: "budget", amount_pence: Math.round(base / 10000) * 10000 });
    }
  }
  return rows;
}

export const TEAMS: Record<string, { fte: number; cost: number; util: number }> = {
  advocacy: { fte: 21, cost: 3600, util: 0.49 }, case_management: { fte: 18, cost: 3100, util: 0.47 }, sales: { fte: 13, cost: 3400, util: 0.48 },
  paralegal: { fte: 10, cost: 3000, util: 0.5 }, review: { fte: 6, cost: 3900, util: 0.46 }, clinical: { fte: 4, cost: 5200, util: 0.44 }, management: { fte: 10, cost: 7400, util: 0.5 },
};

export function buildCosts(through: string, budgetThrough: string) {
  const r = rng(515151);
  const ledger: { month: string; cost_centre: string; category: string; supplier: string | null; amount_pence: number; description: string }[] = [];
  const budgets: { month: string; cost_centre: string; category: string; amount_pence: number }[] = [];
  const headcount: { month: string; department: string; fte: number; employment_cost_pence: number; open_roles: number }[] = [];
  const capacity: { month: string; team: string; fte: number; available_hours: number; productive_hours: number }[] = [];
  const spend: { month: string; channel: string; campaign: string; amount_pence: number }[] = [];
  const OTHER: [string, string, string, number][] = [
    ["Operations", "premises", "Colmore Estates (SIMULATED)", 21_000], ["Technology", "software", "Zoho / Microsoft 365", 14_500], ["Technology", "contractors", "AI delivery partner (SIMULATED)", 18_000],
    ["Operations", "clinical_network", "Clinical specialist network", 16_000], ["Finance", "professional_fees", "Audit and legal (SIMULATED)", 9_500],
  ];
  for (const m of monthsBetween(HISTORY_START, budgetThrough)) {
    const i = monthsBetween(HISTORY_START, m).length - 1;
    const growth = 1 + i * 0.011;
    const actual = m <= through;
    const enq = monthlyEnquiries(m);
    // marketing: paid search bid to volume; TV fixed bursts; SEO retainer
    const ppc = Math.round(enq * MIX.google_ppc * 182);
    const tv = 88_000 + (m >= "2026-09-01" ? 42_000 : 0);  // scenario 6: Granada extension unbudgeted
    const seo = 7_500;
    const mk: [string, string, number, number][] = [["google_ppc", "Google Ads", ppc, Math.round(enq * MIX.google_ppc * 182)], ["regional_tv", "ITV regional", tv, 88_000], ["organic_search", "SEO agency (SIMULATED)", seo, seo]];
    for (const [ch, sup, a, b] of mk) {
      budgets.push({ month: m, cost_centre: "Marketing", category: `marketing_${ch}`, amount_pence: b * 100 });
      if (actual) { const v = Math.round(a * (0.97 + r() * 0.06)); ledger.push({ month: m, cost_centre: "Marketing", category: `marketing_${ch}`, supplier: sup, amount_pence: v * 100, description: `${ch} media` }); spend.push({ month: m, channel: ch, campaign: "(all)", amount_pence: v * 100 }); }
    }
    for (const [cc, cat, sup, pounds] of OTHER) {
      budgets.push({ month: m, cost_centre: cc, category: cat, amount_pence: Math.round(pounds * growth) * 100 });
      if (actual) ledger.push({ month: m, cost_centre: cc, category: cat, supplier: sup, amount_pence: Math.round(pounds * growth * (0.95 + r() * 0.08)) * 100, description: cat });
    }
    for (const [team, t] of Object.entries(TEAMS)) {
      const fte = Math.round(t.fte * (1 + i * 0.004) * 10) / 10;
      const cost = Math.round(fte * t.cost * growth ** 0.3);
      budgets.push({ month: m, cost_centre: team, category: "people", amount_pence: Math.round(cost * 1.01) * 100 });
      if (!actual) continue;
      ledger.push({ month: m, cost_centre: team, category: "people", supplier: null, amount_pence: cost * 100, description: "employment costs (aggregated)" });
      headcount.push({ month: m, department: team, fte, employment_cost_pence: cost * 100, open_roles: team === "advocacy" && m >= "2026-08-01" ? 3 : team === "sales" ? 1 : 0 });
      let util = t.util + (r() - 0.5) * 0.02;
      if (team === "advocacy" && m >= "2026-07-01") util += 0.025 * Math.min(5, monthsBetween("2026-07-01", m).length); // rescheduling DSTs
      const avail = Math.round(fte * 140 * 10) / 10;
      capacity.push({ month: m, team, fte, available_hours: avail, productive_hours: Math.round(avail * util * 10) / 10 });
    }
  }
  return { ledger, budgets, headcount, capacity, spend };
}

/** GA4 rows: forms come from the enquiries; sessions from each page's form rate (engaged ≈ 62%). */
export function buildWebAnalytics(web: { day: string; channel: string; page: string; forms: number }[], today: string) {
  const r = rng(99123);
  const byKey = new Map(web.map((w) => [`${w.day}|${w.channel}|${w.page}`, w.forms]));
  const out: { day: string; channel: string; source_medium: string; campaign: string; landing_page: string; sessions: number; engaged_sessions: number; enquiry_forms: number; call_clicks: number }[] = [];
  const SM: Record<string, string> = { google_ppc: "google / cpc", regional_tv: "(direct) / (none)", organic_search: "google / organic", direct_brand: "(direct) / (none)", reviews_referral: "trustpilot.com / referral", partners: "partner / referral" };
  for (const m of monthsBetween(HISTORY_START, today.slice(0, 7) + "-01")) for (let d = 1; d <= daysIn(m); d++) {
    const day = `${m.slice(0, 8)}${String(d).padStart(2, "0")}`;
    if (day > today) break;
    for (const ch of CHANNELS) for (const page of PAGES[ch]) {
      if (ch === "partners") continue;
      const forms = byKey.get(`${day}|${ch}|${page}`) ?? 0;
      // sessions follow traffic, not forms: use the page's normal form rate (the redesign changes forms, not traffic)
      const expectedForms = ((monthlyEnquiries(m) / daysIn(m)) * MIX[ch] * WEB_SHARE[ch]) / PAGES[ch].length;
      const sessions = Math.max(forms, Math.round((expectedForms / FORM_RATE[page]) * (0.9 + r() * 0.2)));
      out.push({ day, channel: ch, source_medium: SM[ch], campaign: ch === "google_ppc" ? "(all paid search)" : "(not set)", landing_page: page, sessions,
        engaged_sessions: Math.round(sessions * (page === "/free-chc-assessment" && day >= REDESIGN_DAY ? 0.48 : 0.62) * (0.95 + r() * 0.1)), enquiry_forms: forms, call_clicks: Math.round(sessions * 0.008 * r() * 2) });
    }
  }
  return out;
}

export async function loadSimulation(db: pg.ClientBase, _personId: Map<string, string>, opts: { through?: string; today?: string } = {}) {
  const through = opts.through ?? ANCHOR;
  const today = opts.today ?? DEFAULT_TODAY;
  const sync = await db.query("insert into sync_runs(source_key, status, synthetic) values ('finance','running',true) returning id");
  const { enquiries, calls, web } = buildEnquiries(today);
  await bulk(db, "enquiries", ["id", "received_at", "channel", "campaign", "landing_page", "region", "route", "assessed_at", "strength", "proposal_at", "signed_at", "lost_reason", "synthetic"],
    enquiries.map((e) => [e.id, e.received_at, e.channel, e.campaign, e.landing_page, e.region, e.route, e.assessed_at, e.strength, e.proposal_at, e.signed_at, e.lost_reason, true]));
  const ga = buildWebAnalytics(web, today);
  await bulk(db, "web_analytics_daily", ["day", "channel", "source_medium", "campaign", "landing_page", "sessions", "engaged_sessions", "enquiry_forms", "call_clicks", "synthetic"],
    ga.map((w) => [w.day, w.channel, w.source_medium, w.campaign, w.landing_page, w.sessions, w.engaged_sessions, w.enquiry_forms, w.call_clicks, true]));
  await bulk(db, "calls", ["id", "enquiry_id", "started_at", "direction", "call_type", "team", "duration_s", "outcome", "synthetic"],
    calls.map((c) => [c.id, c.enquiry_id, c.started_at, c.direction, c.call_type, c.team, c.duration_s, c.outcome, true]));
  await bulk(db, "call_transcripts", ["call_id", "transcript", "redacted", "synthetic"], calls.filter((c) => c.transcript).map((c) => [c.id, JSON.stringify(c.transcript), true, true]));
  const { cases, stages, complaints } = buildCases(enquiries, today);
  await bulk(db, "cases", ["id", "enquiry_id", "opened_at", "region", "care_setting", "status", "closed_at", "synthetic"], cases.map((c) => [c.id, c.enquiry_id, c.opened_at, c.region, c.care_setting, c.status, c.closed_at, true]));
  await bulk(db, "case_stages", ["case_id", "stage", "sold_at", "fee_pence", "started_at", "submitted_at", "decided_at", "outcome", "waiting_on", "synthetic"],
    stages.map((s) => [s.case_id, s.stage, s.sold_at, s.fee_pence, s.started_at, s.submitted_at, s.decided_at, s.outcome, s.waiting_on, true]));
  await bulk(db, "complaints", ["id", "case_id", "opened_at", "closed_at", "category", "upheld", "synthetic"], complaints.map((c) => [c.id, c.case_id, c.opened_at, c.closed_at, c.category, c.upheld, true]));
  const budgetThrough = addMonths(through, 3);
  const { ledger, budgets, headcount, capacity, spend } = buildCosts(through, budgetThrough);
  await bulk(db, "cost_ledger", ["month", "cost_centre", "category", "supplier", "amount_pence", "description"], ledger.map((l) => [l.month, l.cost_centre, l.category, l.supplier, l.amount_pence, l.description]));
  await bulk(db, "budgets", ["month", "cost_centre", "category", "amount_pence"], budgets.map((b) => [b.month, b.cost_centre, b.category, b.amount_pence]));
  await bulk(db, "headcount_monthly", ["month", "department", "fte", "employment_cost_pence", "open_roles"], headcount.map((h) => [h.month, h.department, h.fte, h.employment_cost_pence, h.open_roles]));
  await bulk(db, "capacity_monthly", ["month", "team", "fte", "available_hours", "productive_hours", "synthetic"], capacity.map((c) => [c.month, c.team, c.fte, c.available_hours, c.productive_hours, true]));
  await bulk(db, "marketing_spend_monthly", ["month", "channel", "campaign", "amount_pence", "synthetic"], spend.map((s) => [s.month, s.channel, s.campaign, s.amount_pence, true]));
  const finance = buildFinance(stages, through, budgetThrough);
  await bulk(db, "finance_monthly", ["month", "line", "scenario", "amount_pence"], finance.map((f) => [f.month, f.line, f.scenario, f.amount_pence]));
  await db.query("update sync_runs set status='done', finished_at=now(), rows_loaded=$2 where id=$1", [sync.rows[0].id, enquiries.length + ga.length + calls.length + stages.length + ledger.length]);
  await db.query("update data_sources set last_sync_at = now(), status = 'simulated' where mode = 'simulated'");
  return { enquiries: enquiries.length, calls: calls.length, cases: cases.length };
}

/** Management-side records (owner role): the bolt-on pipeline. Compass has no live integration. */
export async function loadSimulationRecords(db: pg.ClientBase, personId: Map<string, string>) {
  const pid = (k: string) => personId.get(k) ?? null;
  const targets: [string, string, string, number | null, string, number][] = [
    ["Brightwater SEN Advocacy (SIMULATED)", "EHCP / SEN advocacy", "researching", 310_000_00, "Bolt-on screen, adjacent advocacy", 18],
    ["Kingsmere Deputyship Services (SIMULATED)", "Court of Protection deputyship", "approach_planned", null, "Adviser introduction", 52],
    ["Ashcombe Later Life Planning (SIMULATED)", "wills, LPA and later-life planning", "in_discussion", 540_000_00, "Management meeting notes", 9],
    ["Northgate Medico-Legal Reports (SIMULATED)", "medico-legal reporting", "identified", null, "Companies House search", 70],
    ["Fairlight Care Advocacy (SIMULATED)", "adult social care advocacy", "researching", 220_000_00, "Partner referral", 95],
  ];
  for (const [n, s, st, rev, src, ageDays] of targets) {
    await db.query(`insert into ma_targets(name, sector, stage, revenue_pence, source, owner_id, last_activity_at) values ($1,$2,$3,$4,$5,$6, now() - ($7 || ' days')::interval)`,
      [n, s, st, rev, src, pid("ceo"), ageDays]);
  }
  return {};
}

/** Labels unlabelled transcripts against the active script for their call type (agent role, rules labeller). */
export async function labelSimulatedCalls(agent: pg.ClientBase | pg.Pool, objections: Objection[]) {
  const { rows: scripts } = await agent.query("select id, key, name, call_type, version, steps from call_scripts where active");
  for (const s of scripts) {
    const script: Script = { key: s.key, name: s.name, callType: s.call_type, version: s.version, steps: s.steps };
    const { rows } = await agent.query(`select c.id, t.transcript from calls c join call_transcripts t on t.call_id = c.id
      where c.call_type = $1 and not exists (select 1 from call_assessments a where a.call_id = c.id and a.script_id = $2)`, [s.call_type, s.id]);
    const out = rows.map((c) => { const l = labelTranscript(c.transcript, script, objections); return [c.id, s.id, "rules", JSON.stringify(l.steps), JSON.stringify(l.features)]; });
    await bulk(agent, "call_assessments", ["call_id", "script_id", "labeller", "steps", "features"], out);
  }
}

export async function bulk(db: pg.ClientBase | pg.Pool, table: string, cols: string[], rows: unknown[][]) {
  const size = Math.max(50, Math.floor(30000 / cols.length));
  for (let i = 0; i < rows.length; i += size) {
    const chunk = rows.slice(i, i + size);
    const params: unknown[] = [];
    const values = chunk.map((r) => `(${r.map((v) => { params.push(v); return `$${params.length}`; }).join(",")})`).join(",");
    await db.query(`insert into ${table}(${cols.join(",")}) values ${values} on conflict do nothing`, params);
  }
}
