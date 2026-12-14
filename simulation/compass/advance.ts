// SIMULATED passage of time for Compass CHC. Loads governed data for the days after the last
// loaded day (GA4 sessions, enquiries, first calls with transcripts, case-stage progress,
// complaints) and, for every month that closes, the ledger, marketing spend, capacity and
// finance actuals. The simulated "world" responds only to what people recorded as done on the
// agents' tasks — never to the agents' own claims:
//  • "A/B test /free-chc-assessment…" done → the page converts at its old rate again;
//  • "Refresher training on DST domain walk-through…" done → first calls cover those steps again
//    (otherwise coverage stays at its drifted level);
//  • "Escalate DST bookings with …" done → the slow ICBs book waiting DSTs within weeks
//    (otherwise waits continue and delay complaints follow);
//  • "Review how advocacy is recommended…" done → Stage 1 → advocacy attach recovers;
//  • "Review the Regional TV extension…" done → TV spend returns to budget from the next month.
// Everything is deterministic: each enquiry and case draws from its own seeded stream, so loading
// the same days twice gives the same data. Loaded through the os_sync role like any connector.
import type pg from "pg";
import { addMonths } from "../../src/lib/metrics/revenue";
import { labelTranscript, type Objection, type Script } from "../../src/lib/metrics/calls";
import {
  CHANNELS, FORM_RATE, MIX, PAGES, REDESIGN_DAY, SLOW_ICBS, STEP_EFFECT, TEAMS, WEB_SHARE, ICBS,
  buildTranscript, bulk, coverage, daysIn, feeOn, gauss, monthlyEnquiries, pick, rng, sigmoid, weighted, type Channel, type R,
} from "./generate";

const addDays = (d: string, n: number) => new Date(Date.parse(d.slice(0, 10)) + Math.round(n) * 86_400_000).toISOString().slice(0, 10);
const at = (d: string, hour: number) => `${d}T${String(Math.floor(hour)).padStart(2, "0")}:${String(Math.floor((hour % 1) * 60)).padStart(2, "0")}:00Z`;
const day = (v: unknown) => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
const minD = (a: string, b: string) => (a < b ? a : b);
const maxD = (a: string, b: string) => (a > b ? a : b);
/** FNV-1a: a stable seed per record, so every enquiry / case has its own random stream */
function seed(s: string) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return h >>> 0; }
const STEPS = ["intro_consent", "situation", "dst_domains", "process_stage", "case_strength", "fees_plan", "evidence", "next_step", "summary_close"];
const OBJECTION_P = [["price", 0.35], ["think", 0.3], ["already", 0.15], ["diy", 0.12], ["nwnf", 0.1]] as const;

export interface World { pageFix: string | null; training: string | null; escalation: string | null; attachFix: string | null; tvFix: string | null; complaintsReview: string | null }

/** When (simulated date) a task matching the pattern was recorded as done, or null. */
async function doneOn(owner: pg.ClientBase, pattern: string) {
  const r = await owner.query("select min(coalesce(completed_at, updated_at))::date::text d from actions where status = 'done' and title ilike $1", [pattern]);
  return (r.rows[0]?.d as string | null) ?? null;
}
export async function readWorld(owner: pg.ClientBase): Promise<World> {
  return {
    pageFix: await doneOn(owner, "A/B test /free-chc-assessment%"),
    training: await doneOn(owner, "Refresher training on DST domain walk-through%"),
    escalation: await doneOn(owner, "Escalate DST bookings with%"),
    attachFix: await doneOn(owner, "Review how advocacy is recommended%"),
    tvFix: await doneOn(owner, "Review the Regional TV extension%"),
    complaintsReview: await doneOn(owner, "Review delay-linked complaints%"),
  };
}

/** Load simulated governed data for the days after the last loaded day through `through` (inclusive). */
export async function advanceThrough(sync: pg.ClientBase, owner: pg.ClientBase, through: string) {
  const prev = day((await sync.query("select max(day) d from web_analytics_daily")).rows[0].d);
  if (!prev) throw new Error("no simulated data loaded yet");
  if (through <= prev) return { days: 0 };
  const w = await readWorld(owner);
  const run = await sync.query("insert into sync_runs(source_key, status, synthetic) values ('finance','running',true) returning id");
  const days: string[] = [];
  for (let d = addDays(prev, 1); d <= through; d = addDays(d, 1)) days.push(d);

  const cfg = (await owner.query("select business_model->'revenueEngine'->'objections' o from companies limit 1")).rows[0]?.o as Objection[] | null;
  const objections = cfg ?? [];
  const sc = (await sync.query("select key, name, call_type, version, steps from call_scripts where active and call_type = 'first_call' order by version desc limit 1")).rows[0];
  const script: Script | null = sc ? { key: sc.key, name: sc.name, callType: sc.call_type, version: sc.version, steps: sc.steps } : null;

  // ---- enquiries ------------------------------------------------------------------------------
  type Enq = { id: string; received_at: string; channel: Channel; campaign: string | null; landing_page: string | null; region: string; route: string; assessed_at: string | null; strength: string | null; proposal_at: string | null; signed_at: string | null; lost_reason: string | null };
  const newEnq: Enq[] = [];
  const newCalls: { id: string; enquiry_id: string; started_at: string; team: string; duration_s: number; transcript: unknown }[] = [];
  const updates = new Map<string, Partial<Enq>>();
  const web = new Map<string, number>();
  let n = Number(String((await sync.query("select max(id) m from enquiries")).rows[0].m ?? "E0").slice(1));

  /** after triage: proposal (and a first call for strong / good cases) */
  const afterAssessment = (r: R, e: Enq, assessedDay: string) => {
    e.assessed_at = at(assessedDay, 9 + r() * 8);
    e.strength = weighted(r, { strong: 12, good: 20, balanced: 30, not_eligible: 38 });
    if (e.strength === "not_eligible") { e.lost_reason = "not eligible on triage"; return; }
    if (e.strength === "balanced") { if (r() < 0.3) e.proposal_at = at(addDays(assessedDay, 1), 11); else e.lost_reason = "balanced case, not progressed"; return; }
    const trained = w.training !== null && assessedDay >= addDays(w.training, 7);
    const covered: Record<string, boolean> = {};
    for (const s of STEPS) covered[s] = r() < (trained ? coverage(s, "2026-01-01") : coverage(s, assessedDay.slice(0, 7) + "-01"));
    const obs: { key: string; handled: boolean }[] = [];
    for (const [k, p] of OBJECTION_P) if (r() < p) obs.push({ key: k, handled: r() < 0.6 });
    const stepsCovered = Object.values(covered).filter(Boolean).length;
    newCalls.push({ id: `CL${e.id.slice(1)}`, enquiry_id: e.id, started_at: at(assessedDay, 10 + r() * 7), team: r() < 0.7 ? "specialist_advisors" : "new_enquiries",
      duration_s: Math.round(420 + stepsCovered * 95 + obs.length * 80 + r() * 240), transcript: buildTranscript(r, covered, obs) });
    e.proposal_at = at(addDays(assessedDay, r() < 0.8 ? 0 : 1), 16);
  };

  // enquiries received before `prev` and not yet triaged
  for (const row of (await sync.query("select id, received_at, channel, campaign, landing_page, region, route from enquiries where assessed_at is null and lost_reason is null")).rows) {
    const e: Enq = { ...row, received_at: new Date(row.received_at).toISOString(), assessed_at: null, strength: null, proposal_at: null, signed_at: null, lost_reason: null };
    const r = rng(seed(`triage:${e.id}`));
    if (r() > 0.7) { updates.set(e.id, { lost_reason: pick(r, ["no response", "not proceeding", "duplicate", "out of scope"]) }); continue; }
    const assessed = maxD(addDays(e.received_at, Math.floor(r() * 3)), addDays(prev, 1));
    if (assessed > through) continue;
    afterAssessment(r, e, assessed);
    updates.set(e.id, { assessed_at: e.assessed_at, strength: e.strength, proposal_at: e.proposal_at, lost_reason: e.lost_reason });
  }
  // new enquiries, day by day
  for (const d of days) {
    const r = rng(seed(`enquiries:${d}`));
    const m = d.slice(0, 7) + "-01";
    const total = monthlyEnquiries(m);
    const dow = new Date(d).getUTCDay();
    const perDay = (total / daysIn(m)) * (dow === 0 || dow === 6 ? 0.6 : 1.16);
    for (const ch of CHANNELS) {
      const share = MIX[ch] * (ch === "partners" ? Math.max(0.6, 0.7 + 0.6 * ((monthsSince("2025-01-01", m)) / 24)) : 1);
      for (const page of PAGES[ch]) {
        let k = (perDay * share) / PAGES[ch].length;
        if (page === "/free-chc-assessment" && d >= REDESIGN_DAY && !(w.pageFix && d > w.pageFix)) k *= 0.58;
        const count = Math.floor(k) + (r() < k - Math.floor(k) ? 1 : 0);
        for (let j = 0; j < count; j++) {
          const id = `E${String(++n).padStart(6, "0")}`;
          const isWeb = r() < WEB_SHARE[ch];
          const e: Enq = { id, received_at: at(d, 7 + r() * 14), channel: ch, campaign: ch === "google_ppc" ? pick(r, ["CHC funding - exact", "CHC care home fees", "Brand"]) : ch === "regional_tv" ? pick(r, ["ITV Central", "ITV Granada", "ITV Yorkshire"]) : null,
            landing_page: isWeb ? page : null, region: pick(r, ICBS), route: ch === "partners" ? "partner" : isWeb ? "web_form" : "phone", assessed_at: null, strength: null, proposal_at: null, signed_at: null, lost_reason: null };
          if (isWeb) web.set(`${d}|${ch}|${page}`, (web.get(`${d}|${ch}|${page}`) ?? 0) + 1);
          const re = rng(seed(`triage:${id}`));
          if (re() > 0.7) e.lost_reason = pick(re, ["no response", "not proceeding", "duplicate", "out of scope"]);
          else { const a = addDays(d, Math.floor(re() * 3)); if (a <= through) afterAssessment(re, e, a); }
          newEnq.push(e);
        }
      }
    }
  }

  // signing: every proposal still open decides from its own stream and its first call's labels
  const open = (await sync.query(`select e.id, e.assessed_at, e.strength, e.proposal_at, t.transcript from enquiries e
      left join calls c on c.enquiry_id = e.id and c.call_type = 'first_call' left join call_transcripts t on t.call_id = c.id
     where e.proposal_at is not null and e.signed_at is null and e.lost_reason is null`)).rows
    .map((x) => ({ id: x.id as string, assessed: day(x.assessed_at)!, strength: x.strength as string, transcript: x.transcript, fresh: false }));
  const pendingNew = new Map(newCalls.map((c) => [c.enquiry_id, c.transcript]));
  for (const e of [...newEnq, ...[...updates.entries()].map(([id, u]) => ({ id, ...u }))]) {
    if (!e.proposal_at || e.lost_reason) continue;
    open.push({ id: e.id!, assessed: day(e.assessed_at)!, strength: e.strength!, transcript: pendingNew.get(e.id!) ?? null, fresh: true });
  }
  const signedNow = new Map<string, string>();
  for (const e of open) {
    const r = rng(seed(`sign:${e.id}`));
    let p: number;
    if (e.strength === "balanced" || !e.transcript || !script) p = 0.12;
    else {
      const l = labelTranscript(e.transcript as never, script, objections);
      let logit = e.strength === "strong" ? -2.3 : -3.0;
      for (const [s, eff] of Object.entries(STEP_EFFECT)) if (l.steps[s] === "covered") logit += eff;
      for (const o of l.features.objections ?? []) logit += (l.features.handled ?? []).includes(o) ? -0.05 : -0.5;
      p = sigmoid(logit);
    }
    const signs = r() < p;
    const delay = e.strength === "balanced" ? 5 + r() * 30 : 2 + Math.min(55, -Math.log(1 - r()) * 12);
    const s = addDays(e.assessed, delay);
    // an existing proposal that would already have signed by `prev` did not: it will not now
    if (signs && (e.fresh || s > prev) && s <= through) { signedNow.set(e.id, at(s, 9 + r() * 8)); continue; }
    if ((!signs || (!e.fresh && s <= prev)) && addDays(e.assessed, 60) < through)
      (updates.get(e.id) ?? updates.set(e.id, {}).get(e.id)!).lost_reason = pick(r, ["chose not to proceed", "cost", "doing it themselves", "no response after proposal"]);
  }
  for (const e of newEnq) if (signedNow.has(e.id)) { e.signed_at = signedNow.get(e.id)!; e.lost_reason = null; }
  for (const [id, s] of signedNow) if (!newEnq.some((e) => e.id === id)) (updates.get(id) ?? updates.set(id, {}).get(id)!).signed_at = s;

  await bulk(sync, "enquiries", ["id", "received_at", "channel", "campaign", "landing_page", "region", "route", "assessed_at", "strength", "proposal_at", "signed_at", "lost_reason", "synthetic"],
    newEnq.map((e) => [e.id, e.received_at, e.channel, e.campaign, e.landing_page, e.region, e.route, e.assessed_at, e.strength, e.proposal_at, e.signed_at, e.lost_reason, true]));
  for (const [id, u] of updates) {
    if (newEnq.some((e) => e.id === id)) continue;
    await sync.query(`update enquiries set assessed_at = coalesce($2, assessed_at), strength = coalesce($3, strength), proposal_at = coalesce($4, proposal_at),
      signed_at = coalesce($5, signed_at), lost_reason = case when $5::timestamptz is not null then null else coalesce($6, lost_reason) end where id = $1`,
      [id, u.assessed_at ?? null, u.strength ?? null, u.proposal_at ?? null, u.signed_at ?? null, u.lost_reason ?? null]);
  }
  await bulk(sync, "calls", ["id", "enquiry_id", "started_at", "direction", "call_type", "team", "duration_s", "outcome", "synthetic"],
    newCalls.map((c) => [c.id, c.enquiry_id, c.started_at, "outbound", "first_call", c.team, c.duration_s, "proposal_sent", true]));
  await bulk(sync, "call_transcripts", ["call_id", "transcript", "redacted", "synthetic"], newCalls.map((c) => [c.id, JSON.stringify(c.transcript), true, true]));

  // ---- GA4 ------------------------------------------------------------------------------------
  const SM: Record<string, string> = { google_ppc: "google / cpc", regional_tv: "(direct) / (none)", organic_search: "google / organic", direct_brand: "(direct) / (none)", reviews_referral: "trustpilot.com / referral" };
  const ga: unknown[][] = [];
  for (const d of days) {
    const r = rng(seed(`ga4:${d}`));
    const m = d.slice(0, 7) + "-01";
    for (const ch of CHANNELS) for (const page of PAGES[ch]) {
      if (ch === "partners") continue;
      const forms = web.get(`${d}|${ch}|${page}`) ?? 0;
      const expectedForms = ((monthlyEnquiries(m) / daysIn(m)) * MIX[ch] * WEB_SHARE[ch]) / PAGES[ch].length;
      const sessions = Math.max(forms, Math.round((expectedForms / FORM_RATE[page]) * (0.9 + r() * 0.2)));
      const redesigned = page === "/free-chc-assessment" && d >= REDESIGN_DAY && !(w.pageFix && d > w.pageFix);
      ga.push([d, ch, SM[ch], ch === "google_ppc" ? "(all paid search)" : "(not set)", page, sessions, Math.round(sessions * (redesigned ? 0.48 : 0.62) * (0.95 + r() * 0.1)), forms, Math.round(sessions * 0.008 * r() * 2), true]);
    }
  }
  await bulk(sync, "web_analytics_daily", ["day", "channel", "source_medium", "campaign", "landing_page", "sessions", "engaged_sessions", "enquiry_forms", "call_clicks", "synthetic"], ga);

  // ---- cases and stages -----------------------------------------------------------------------
  const signedRows = [...newEnq.filter((e) => e.signed_at), ...[...updates.entries()].filter(([id, u]) => u.signed_at && !newEnq.some((e) => e.id === id)).map(([id, u]) => ({ id, signed_at: u.signed_at! }))];
  const regionOf = new Map<string, string>();
  for (const e of newEnq) regionOf.set(e.id, e.region);
  const missing = signedRows.filter((e) => !regionOf.has(e.id)).map((e) => e.id);
  if (missing.length) for (const x of (await sync.query("select id, region from enquiries where id = any($1)", [missing])).rows) regionOf.set(x.id, x.region);
  const newCases: unknown[][] = [], newStages: unknown[][] = [];
  for (const e of signedRows) {
    const S = e.signed_at!.slice(0, 10), id = `K${e.id.slice(1)}`, r = rng(seed(`case:${id}`));
    newCases.push([id, e.id, S, regionOf.get(e.id), r() < 0.72 ? "care home" : "own home", "active", null, true]);
    newStages.push([id, "stage1_report", S, feeOn("stage1_report", S), addDays(S, 2) <= through ? addDays(S, 2) : null, null, null, null, r() < 0.6 ? "medical_records" : "drafting", true]);
    const attach = w.attachFix && S > w.attachFix ? 0.655 : S >= "2026-07-01" ? 0.55 : 0.655;
    if (r() < attach) newStages.push([id, "advocacy", S, feeOn("advocacy", S), null, null, null, null, "stage1_report", true]);
  }
  await bulk(sync, "cases", ["id", "enquiry_id", "opened_at", "region", "care_setting", "status", "closed_at", "synthetic"], newCases);
  await bulk(sync, "case_stages", ["case_id", "stage", "sold_at", "fee_pence", "started_at", "submitted_at", "decided_at", "outcome", "waiting_on", "synthetic"], newStages);

  // progress every open case: stage 1 report issued, DST booked and held, decision, closure
  const live = (await sync.query(`select c.id, c.region, c.opened_at, c.status, (select count(*)::int from complaints q where q.case_id = c.id) complaints,
      coalesce(json_agg(json_build_object('stage', s.stage, 'sold_at', s.sold_at, 'started_at', s.started_at, 'submitted_at', s.submitted_at, 'decided_at', s.decided_at, 'outcome', s.outcome, 'waiting_on', s.waiting_on)) filter (where s.stage is not null), '[]') stages
     from cases c left join case_stages s on s.case_id = c.id where c.status = 'active' group by c.id`)).rows;
  const complaints: unknown[][] = [];
  for (const c of live) {
    const st = c.stages as { stage: string; sold_at: string; started_at: string | null; submitted_at: string | null; decided_at: string | null; outcome: string | null; waiting_on: string | null }[];
    const r = rng(seed(`progress:${c.id}`));
    const [g1, u1, g2, u2, u3, u4] = [gauss(r), r(), gauss(r), r(), r(), r()];
    const s1 = st.find((s) => s.stage === "stage1_report"), adv = st.find((s) => s.stage === "advocacy");
    const set = async (stage: string, f: Record<string, string | null>) => {
      const keys = Object.keys(f);
      await sync.query(`update case_stages set ${keys.map((k, i) => `${k} = $${i + 3}`).join(", ")} where case_id = $1 and stage = $2`, [c.id, stage, ...keys.map((k) => f[k])]);
    };
    let s1Sub: string | null = null, dst: string | null = null;
    if (s1 && !s1.outcome) {
      s1Sub = s1.submitted_at;
      if (!s1Sub) { s1Sub = addDays(s1.sold_at, Math.max(12, 38 * (1 + 0.3 * g1))); if (s1Sub <= prev) s1Sub = addDays(prev, 1 + Math.floor(u1 * 25)); }
      const slow = SLOW_ICBS.has(c.region) && s1Sub >= "2026-06-01";
      dst = adv?.submitted_at ?? null;
      if (!dst) {
        dst = addDays(s1Sub, Math.max(21, (slow ? 150 : 72) * (1 + 0.25 * g2)));
        if (slow && w.escalation) dst = minD(dst, addDays(maxD(w.escalation, s1Sub), 7 + u2 * 21));
        if (dst <= prev) dst = addDays(prev, 1 + Math.floor(u2 * (slow && !w.escalation ? 45 : 20)));
      }
      const decided = addDays(dst, 21 + u3 * 20);
      const outcome = u4 < (adv ? 0.54 : 0.41) ? "eligible" : "ineligible";
      const sub = s1Sub <= through ? s1Sub : null, held = dst <= through ? dst : null, dec = decided <= through ? decided : null;
      await set("stage1_report", { started_at: s1.started_at ?? (addDays(s1.sold_at, 2) <= through ? addDays(s1.sold_at, 2) : null), submitted_at: sub, decided_at: dec, outcome: dec ? outcome : null, waiting_on: sub ? null : s1.waiting_on ?? "medical_records" });
      if (adv && !adv.outcome) await set("advocacy", { started_at: sub, submitted_at: held, decided_at: dec, outcome: dec ? outcome : null, waiting_on: !sub ? "stage1_report" : !held ? (adv.waiting_on === "client" ? "client" : "icb_booking") : null });
      if (dec && outcome === "eligible") await sync.query("update cases set status = 'eligible', closed_at = $2 where id = $1", [c.id, dec]);
      else if (dec && addDays(dec, 60) <= through) await sync.query("update cases set status = 'ineligible_closed', closed_at = $2 where id = $1", [c.id, addDays(dec, 60)]);
    }
    if (s1?.outcome === "ineligible" && s1.decided_at && st.every((x) => x.outcome) && addDays(day(s1.decided_at)!, 60) <= through)
      await sync.query("update cases set status = 'ineligible_closed', closed_at = $2 where id = $1", [c.id, addDays(day(s1.decided_at)!, 60)]);
    for (const s of st.filter((x) => !["stage1_report", "advocacy"].includes(x.stage) && !x.outcome)) {
      const rs = rng(seed(`progress:${c.id}:${s.stage}`));
      const [a, b2, o] = [rs(), rs(), rs()];
      const plan = s.stage === "stage2_appeal" ? [25 + a * 15, 120 + b2 * 60, 0.33, "eligible", "ineligible", "icb_decision"] as const
        : s.stage === "nhse_irp" ? [30, 200 + b2 * 80, 0.3, "eligible", "ineligible", "nhse_panel"] as const
        : [70 + a * 60, 180 + b2 * 120, 0.6, "refund_awarded", "no_refund", "icb_decision"] as const;
      let sub = s.submitted_at ?? addDays(s.sold_at, plan[0]);
      if (!s.submitted_at && sub <= prev) sub = addDays(prev, 1 + Math.floor(a * 20));
      let dec = addDays(sub, plan[1]);
      if (dec <= prev) dec = addDays(prev, 1 + Math.floor(b2 * 30));
      const subOk = sub <= through ? sub : null, decOk = dec <= through ? dec : null;
      await set(s.stage, { submitted_at: subOk, decided_at: decOk, outcome: decOk ? (o < plan[2] ? plan[3] : plan[4]) : null, waiting_on: decOk ? null : subOk ? plan[5] : "drafting" });
      if (decOk && o < plan[2] && s.stage !== "retrospective") await sync.query("update cases set status = 'eligible', closed_at = $2 where id = $1", [c.id, decOk]);
    }
    // complaints: long DST waits produce delay complaints; otherwise a small background rate
    if (c.complaints > 0) continue;
    const rc = rng(seed(`complaint:${c.id}`));
    const [cu, cd, cat, up, bu, bd] = [rc(), rc(), rc(), rc(), rc(), rc()];
    if (s1Sub && dst) {
      const wait = (Date.parse(minD(dst, through)) - Date.parse(s1Sub)) / 86_400_000;
      const d = addDays(s1Sub, 110 + cd * 20);
      if (wait > 110 && cu < (w.complaintsReview ? 0.22 : 0.3) && d > prev && d <= through && d < dst) {
        complaints.push([`QD${c.id.slice(1)}`, c.id, d, addDays(d, 10 + cd * 20) <= through ? addDays(d, 10 + cd * 20) : null, cat < 0.5 ? "delays" : "communication", up < 0.4, true]);
        continue;
      }
    }
    const opened = day(c.opened_at)!;
    const from = maxD(addDays(opened, 10), addDays(prev, 1)), to = minD(addDays(opened, 160), through);
    const span = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
    if (span > 0 && bu < 1 - Math.pow(1 - 0.07 / 150, span)) {
      const d = addDays(from, Math.floor(bd * span));
      complaints.push([`QB${c.id.slice(1)}`, c.id, d, addDays(d, 14) <= through ? addDays(d, 14) : null, cat < 0.34 ? "fees" : cat < 0.67 ? "communication" : "report quality", up < 0.3, true]);
    }
  }
  await bulk(sync, "complaints", ["id", "case_id", "opened_at", "closed_at", "category", "upheld", "synthetic"], complaints);

  // ---- month close: ledger, spend, capacity, headcount, finance actuals -------------------------
  for (const d of days) {
    if (addDays(d, 1).slice(8, 10) !== "01") continue; // only on a month's last day
    await closeMonth(sync, d.slice(0, 7) + "-01", w);
  }
  const rows = newEnq.length + ga.length + newCalls.length + newStages.length;
  await sync.query("update sync_runs set status = 'done', finished_at = now(), rows_loaded = $2 where id = $1", [run.rows[0].id, rows]);
  return { days: days.length, enquiries: newEnq.length, calls: newCalls.length, signed: signedNow.size, cases: newCases.length, complaints: complaints.length, world: w };
}

function monthsSince(from: string, m: string) { return (+m.slice(0, 4) - +from.slice(0, 4)) * 12 + (+m.slice(5, 7) - +from.slice(5, 7)); }

async function closeMonth(sync: pg.ClientBase, month: string, w: World) {
  const prevM = addMonths(month, -1);
  if ((await sync.query("select 1 from cost_ledger where month = $1 limit 1", [month])).rows.length) return;
  const r = rng(seed(`costs:${month}`));
  const enq = monthlyEnquiries(month);
  const tvExtended = !(w.tvFix && w.tvFix < month);
  const media: [string, string, number][] = [["google_ppc", "Google Ads", enq * MIX.google_ppc * 182], ["regional_tv", "ITV regional", 88_000 + (tvExtended ? 42_000 : 0)], ["organic_search", "SEO agency (SIMULATED)", 7_500]];
  for (const [ch, supplier, pounds] of media) {
    const v = Math.round(pounds * (0.97 + r() * 0.06)) * 100;
    await sync.query("insert into cost_ledger(month, cost_centre, category, supplier, amount_pence, description) values ($1,'Marketing',$2,$3,$4,$5)", [month, `marketing_${ch}`, supplier, v, `${ch} media`]);
    await sync.query("insert into marketing_spend_monthly(month, channel, campaign, amount_pence, synthetic) values ($1,$2,'(all)',$3,true) on conflict do nothing", [month, ch, v]);
  }
  await sync.query(`insert into cost_ledger(month, cost_centre, category, supplier, amount_pence, description)
    select $1, cost_centre, category, supplier, amount_pence, description from cost_ledger where month = $2 and category not like 'marketing_%'`, [month, prevM]);
  await sync.query(`insert into budgets(month, cost_centre, category, amount_pence) select $1, cost_centre, category, amount_pence from budgets b
    where month = $2 and not exists (select 1 from budgets x where x.month = $1 and x.cost_centre = b.cost_centre and x.category = b.category)`, [month, prevM]);
  await sync.query("insert into headcount_monthly(month, department, fte, employment_cost_pence, open_roles) select $1, department, fte, employment_cost_pence, open_roles from headcount_monthly where month = $2 on conflict do nothing", [month, prevM]);
  for (const [team] of Object.entries(TEAMS)) {
    await sync.query(`insert into capacity_monthly(month, team, fte, available_hours, productive_hours, synthetic) select $1, team, fte, available_hours, productive_hours, true
      from capacity_monthly where month = $2 and team = $3 on conflict do nothing`, [month, prevM, team]);
  }
  await sync.query(`insert into finance_monthly(month, line, scenario, amount_pence)
    select $1, case stage when 'stage1_report' then 'stage1_fees' when 'advocacy' then 'advocacy_fees' when 'retrospective' then 'retrospective_fees' else 'appeal_fees' end, 'actual', sum(fee_pence)
      from case_stages where submitted_at >= $1 and submitted_at < $2 group by 2 on conflict do nothing`, [month, addMonths(month, 1)]);
  await sync.query(`insert into finance_monthly(month, line, scenario, amount_pence) select $1, line, 'budget', amount_pence from finance_monthly f
    where month = $2 and scenario = 'budget' and not exists (select 1 from finance_monthly x where x.month = $1 and x.line = f.line and x.scenario = 'budget')`, [month, prevM]);
}

/** Load the rest of a month (compatible with the Infoshare harness's advanceMonth). */
export async function advanceMonth(sync: pg.ClientBase, owner: pg.ClientBase, month: string) {
  return advanceThrough(sync, owner, addDays(addMonths(month, 1), -1));
}
