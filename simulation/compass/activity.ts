// SIMULATED management activity for the Compass CHC demonstration: months of the operating
// rhythm as though the leadership team had been using Omni OS — weekly ELT meetings with agendas,
// issues raised and resolved, decisions, corrective actions linked to KPIs (some done, some
// overdue), approved Monday scorecards with their delivery log, Board meetings and published
// reports, the previous quarter and its offsite, listening rounds, Crew organisational actions,
// governance requirements, North Star history, KPI notes and answered agent requests.
//
// Everything here is invented and belongs to the SIMULATED demonstration company. It follows
// the embedded scenarios in generate.ts (landing-page regression since the 28 Sep redesign,
// first-call script drift, DST booking delays in two ICBs, rising delay complaints, falling
// advocacy attach, the unbudgeted Regional TV extension, the Zoho sandbox blocking the portal).
// Dates are relative to `today`; nothing is dated in the future unless it is scheduled.
// No record assesses, scores or names an individual sales advisor; Crew records only agreed
// organisational actions; the Monday scorecard carries no commentary.
//
// Runs as the owner role (os.actor = 'setup') after the company, governed data, records and
// KPIs are loaded. Each part loads only when its table holds no demonstration rows yet, so a
// re-run changes nothing and an existing database is never overwritten.
import type pg from "pg";
import { buildAgenda } from "../../src/lib/domain/agenda";
import { workingDaysBefore } from "../../src/lib/domain/reporting";
import { REDESIGN_DAY } from "./generate";
import { addDays, at, count, daysBetween, ins, loadCtx, monthStart, monthName, nthWeekday, addMonthsIso, onOrAfter, viewsAsOf, type Ctx, type PriorityRow } from "./activity-context";
import { loadScorecards, loadReports } from "./activity-reports";
import { loadRecords, ensurePreviousQuarter, type PrevQuarter } from "./activity-records";

export async function loadDemoActivity(owner: pg.ClientBase, personId: Map<string, string>, opts: { today?: string } = {}): Promise<void> {
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const prevActor = (await owner.query("select current_setting('os.actor', true) a")).rows[0]?.a ?? "";
  await owner.query("select set_config('os.actor', 'setup', false)");
  try {
    const c = await loadCtx(owner, personId, today);
    if (!c) return; // not a demonstration company, or no active quarter: leave untouched
    const mark = Number((await owner.query("select coalesce(max(id), 0) n from audit_log")).rows[0].n);
    const prev = await ensurePreviousQuarter(c);
    await loadRhythm(c, prev);
    await loadRecords(c, prev); // Crew, governance, onboarding, listening, North Star, progress, notes, requests
    await loadScorecards(c);
    await loadReports(c, prev);
    await backdateAudit(c, mark);
  } finally {
    await owner.query("select set_config('os.actor', $1, false)", [prevActor]);
  }
}

/** Audit entries for the loaded records carry the time the event happened. */
async function backdateAudit(c: Ctx, mark: number) {
  for (const t of ["actions", "issues", "decisions", "quarterly_priorities", "north_stars", "priority_milestones", "annual_goals", "winning_moves"]) {
    await c.db.query(`update audit_log a set created_at = least(t.created_at, a.created_at) from ${t} t
      where a.id > $1 and a.entity_type = $2 and a.entity_id = t.id and a.action = 'insert'`, [mark, t]);
  }
  for (const b of c.backdates) {
    await c.db.query("update audit_log set created_at = $3::timestamptz where id > $1 and entity_id = $2 and action = 'update'", [mark, b.entityId, b.at]);
  }
}

// ---------------------------------------------------------------------------------------------
// The weekly rhythm: meetings, issues, decisions, actions, agendas and comments
// ---------------------------------------------------------------------------------------------

type Level = "critical" | "high" | "medium" | "low";
interface IssueDef {
  ref: string; title: string; description: string; owner: string; raisedBy: string; level: Level;
  metric?: string; priority?: string; prevPriority?: number; goal?: string;
  raisedK: number; resolvedK?: number; resolution?: string; escalated?: boolean; discussing?: boolean;
}
interface DecisionDef { ref: string; title: string; rationale: string; owner: string; k?: number; at?: "offsite" | "board"; issue?: string }
interface ActionDef {
  ref: string; title: string; description?: string; owner: string; k: number; due: number; done?: number; note?: string;
  issue?: string; decision?: string; metric?: string; priority?: string; prevPriority?: number; at?: "board";
}

function plan(c: Ctx) {
  const f = c.firstWeek;
  const kAfter = (date: string) => { let k = f; while (k < 0 && c.week(k) <= date) k++; return k; };
  const landingK = Math.max(-6, kAfter(addDays(REDESIGN_DAY, 14)));
  const issues: IssueDef[] = [
    { ref: "R4", title: "Stage 1 turnaround above the 40-day target", level: "high", owner: "legal_prof", raisedBy: "coo", metric: "stage1_days", goal: "y_turnaround", prevPriority: 1,
      description: "Stage 1 reports took 42 days on average in June against a 40-day target. Most of the time is spent reading and summarising medical records before the report can be drafted.",
      raisedK: f + 1, resolvedK: f + 5, resolution: "Records summarisation pilot running with one paralegal team and a weekly chase list for outstanding GP and care-home records. Turnaround back under 40 days since July; monitored on the scorecard." },
    { ref: "R1", title: "Records summaries need a check before they are used in Stage 1 reports", level: "high", owner: "legal_prof", raisedBy: "legal_client", priority: "p_records", metric: "stage1_days",
      description: "Extending AI records summarisation beyond the pilot team needs an agreed check: who reviews each summary against the source records, and what is recorded, before it is relied on in a Stage 1 report.",
      raisedK: -11, resolvedK: -8, resolution: "A paralegal checks every summary against the source records before use, recorded on the case. Legal Services signed off the procedure; rollout to all paralegal teams continues under the 90-day priority." },
    { ref: "R3", title: "Partner referrals arriving without a source", level: "medium", owner: "marketing_director", raisedBy: "sales_ops", priority: "p_partners",
      description: "Referrals from IFAs and care homes are logged as direct or phone enquiries, so the partner channel cannot be measured against the 10% objective.",
      raisedK: -10, resolvedK: -5, resolution: "Partner referral pack issued with a tracking link per partner; referrals are now tagged at source in the CRM." },
    { ref: "R2", title: "Duplicate enquiries from the TV response line", level: "medium", owner: "sales_ops", raisedBy: "sales_director", metric: "enquiries",
      description: "Families who call the TV response line and then complete the web form appear as two enquiries, which overstates enquiry volume and the TV channel.",
      raisedK: -8, resolvedK: -6, resolution: "Duplicate-match rule live in the CRM (phone number and postcode within 30 days); historical duplicates merged." },
    { ref: "O1", title: "Assessment landing page converting fewer visitors since the redesign", level: "high", owner: "marketing_director", raisedBy: "marketing_director", metric: "cost_per_enquiry", priority: "p_landing", discussing: true,
      description: "Cost per enquiry has risen since the /free-chc-assessment page was redesigned on 28 September. GA4 shows sessions from paid search broadly unchanged but fewer form completions per session.",
      raisedK: landingK },
    { ref: "O2", title: "First calls missing the DST domain walk-through and a dated next step", level: "high", owner: "sales_enablement", raisedBy: "sales_director", metric: "enquiry_to_signed", priority: "p_script", discussing: true,
      description: "Team-level call sampling shows first calls covering the DST care-domain walk-through and agreeing a dated next step less often since the summer intake of new advisors. Enquiry → signed has fallen over the same period.",
      raisedK: -7 },
    { ref: "O5", title: "Advocacy attach falling since July", level: "medium", owner: "sales_director", raisedBy: "advocacy_director", metric: "advocacy_attach", goal: "y_upsell",
      description: "Fewer Stage 1 clients go on to advocacy at the DST than in the first half of the year. Advocacy is introduced after the Stage 1 report rather than at the start.",
      raisedK: -6 },
    { ref: "O3", title: "DST bookings delayed in Birmingham and Solihull and Black Country", level: "high", owner: "advocacy_director", raisedBy: "coo", metric: "overdue_stages", priority: "p_icb",
      description: "The two ICB areas are taking far longer than elsewhere to book DST meetings, and most open advocacy stages past target are in those areas. The weekly ICB tracker shows no improvement yet.",
      raisedK: -5 },
    { ref: "O6", title: "Regional TV extension committed outside the budget", level: "high", owner: "cfo", raisedBy: "cfo", metric: "opex_vs_budget", priority: "p_landing", escalated: true,
      description: "The Granada regional TV trial was extended from September without a budget line. Marketing spend is above budget and opex is running above 100% of budget.",
      raisedK: -5 },
    { ref: "O4", title: "Complaints rising, mostly about waiting for DST dates", level: "medium", owner: "legal_client", raisedBy: "legal_client", metric: "complaints",
      description: "Complaints per 100 active cases have roughly doubled since the summer. Most mention delays and not hearing from us while families wait for a DST date, concentrated in the two slow ICB areas.",
      raisedK: -4 },
    { ref: "O7", title: "Zoho sandbox not provisioned: client portal integration blocked", level: "critical", owner: "special_projects", raisedBy: "special_projects", metric: "milestones_on_time", priority: "p_portal", escalated: true,
      description: "The Zoho CRM sandbox needed for the portal integration has not been provisioned. The integration milestone is blocked and the 50-client portal pilot depends on it.",
      raisedK: -4 },
    { ref: "O8", title: "Stage 1 sales below plan for three months", level: "high", owner: "sales_director", raisedBy: "cfo", metric: "stage1_sales",
      description: "Stage 1 sales have been below the monthly plan since September, reflecting fewer paid-search enquiries and lower enquiry → signed. Order intake is below plan as a result.",
      raisedK: -2 },
  ];

  const decisions: DecisionDef[] = [
    { ref: "D0", k: f + 2, owner: "legal_prof", issue: "R4", title: "Pilot AI records summarisation with one paralegal team",
      rationale: "Records review is the longest step in Stage 1. A contained pilot tests time saved and accuracy before wider use." },
    { ref: "D1", k: -9, owner: "legal_prof", issue: "R1", title: "Every records summary is checked by a paralegal before it is used",
      rationale: "Keeps professional responsibility for the report with the legal team while keeping most of the time saved." },
    { ref: "D2", k: -7, owner: "sales_ops", issue: "R2", title: "Merge duplicate enquiries on phone number and postcode within 30 days",
      rationale: "One family, one enquiry: channel and conversion figures stay comparable." },
    { ref: "D4", k: -6, owner: "sales_enablement", issue: "O2", title: "Re-issue the first-call script and sample calls weekly at team level",
      rationale: "The two steps that matter most for conversion are being missed. Sampling is reported for the team as a whole, not for individual advisors." },
    { ref: "D3", k: Math.min(-1, landingK + 1), owner: "marketing_director", issue: "O1", title: "Test the previous assessment form against the current page before any further page changes",
      rationale: "Isolates whether the redesign caused the fall in form completions before more budget or changes go into the page." },
    { ref: "D9", k: -5, owner: "sales_director", issue: "O5", title: "Introduce Advocacy at the Stage 1 handover, not after the report",
      rationale: "Families decide about advocacy earlier when it is explained at the start of the case." },
    { ref: "D5", k: -4, owner: "advocacy_director", issue: "O3", title: "Escalate DST bookings with the two slowest ICBs and update waiting families every fortnight",
      rationale: "The delays sit with two ICBs; escalation through their CHC leads is the lever, and families need to hear from us while they wait." },
    { ref: "D6", k: -4, owner: "cfo", issue: "O6", title: "No new TV commitments until the Regional TV review is complete",
      rationale: "Spend outside the budget needs a decision on evidence: TV enquiries, cost per enquiry and conversion against paid search." },
    { ref: "D7", k: -3, owner: "special_projects", issue: "O7", title: "Escalate the Zoho sandbox and agree a fallback for the portal pilot",
      rationale: "The pilot date depends on one supplier step. A fallback keeps the pilot moving if the sandbox does not arrive." },
    { ref: "D8", k: -3, owner: "legal_client", issue: "O4", title: "Proactive update call every two weeks for families waiting on a DST date",
      rationale: "Most delay complaints are about not hearing from us; regular updates address that while the ICB escalation runs." },
    { ref: "Da", k: f, owner: "cfo", title: "Monthly reporting set: flash within five working days, Board papers three working days before each Board",
      rationale: "One reporting rhythm for the ELT and the Board, produced from the same figures." },
    { ref: "Db", k: f + 7, owner: "marketing_director", title: "Launch the new assessment page for paid search at the end of September",
      rationale: "The current page is dated; launching after the summer peak limits the risk to enquiry volume." },
    { ref: "Dc", k: f + 10, owner: "special_projects", title: "Portal phase 1 scope: case progress, document upload and messages",
      rationale: "The three things families ask for most; everything else waits for phase 2." },
    { ref: "Dd", k: 0, owner: "special_projects", issue: "O7", title: "Hold the portal pilot date until the fallback decision next week",
      rationale: "Avoids re-planning twice; families in the pilot are told once." },
    { ref: "D10", at: "offsite", owner: "ceo", title: "Six priorities for the quarter: script, landing page and portal first",
      rationale: "Conversion and lead cost are the largest gaps to plan; the portal unlocks the delivery objective. ICB escalation, records summarisation and the partner programme continue." },
    { ref: "D11", at: "board", owner: "cfo", issue: "O6", title: "Board asks for a paper on the Regional TV trial before any further commitment",
      rationale: "The extension was not in the budget; the Board wants spend, enquiries and cost per enquiry against paid search before deciding." },
  ];

  const actions: ActionDef[] = [
    { ref: "A0", k: f + 2, due: 21, done: 19, owner: "legal_prof", issue: "R4", decision: "D0", prevPriority: 1, title: "Set up the records summarisation pilot with one paralegal team" },
    { ref: "A0b", k: f + 2, due: 14, done: 12, owner: "sales_ops", issue: "R4", title: "Weekly chase list for outstanding GP and care-home records" },
    { ref: "Aa", k: f, due: 14, done: 10, owner: "cfo", decision: "Da", title: "Set the rolling 12-month Board calendar" },
    { ref: "Ab", k: f + 6, due: 14, done: 13, owner: "marketing_director", prevPriority: 0, title: "Brief the agency on the new assessment page" },
    { ref: "Ac", k: f + 9, due: 10, done: 8, owner: "special_projects", prevPriority: 3, decision: "Dc", title: "Portal specification workshop with Case Management" },
    { ref: "Ad", k: f + 11, due: 14, done: 11, owner: "advocacy_director", prevPriority: 2, title: "Pull DST booking times by ICB from the case system" },
    { ref: "Ae", k: f + 12, due: 21, done: 17, owner: "sales_director", prevPriority: 4, title: "Draft the advocacy section of the Stage 1 handover pack" },
    { ref: "Af", k: 0, due: 4, owner: "legal_client", issue: "O4", title: "Share the delay-complaint themes with the Advocacy team" },
    { ref: "A1", k: -9, due: 7, done: 6, owner: "legal_prof", issue: "R1", decision: "D1", priority: "p_records", title: "Add a paralegal check step to the records summary workflow" },
    { ref: "A2", k: -9, due: 14, done: 12, owner: "legal_client", issue: "R1", decision: "D1", title: "Legal sign-off on the records summary check procedure" },
    { ref: "A5", k: -10, due: 21, done: 18, owner: "marketing_director", issue: "R3", priority: "p_partners", title: "Add a tracking link per partner to the referral pack" },
    { ref: "A3", k: -7, due: 7, done: 5, owner: "sales_ops", issue: "R2", decision: "D2", title: "Set up the duplicate-match rule in the CRM for TV response enquiries" },
    { ref: "A4", k: -7, due: 14, done: 10, owner: "sales_ops", issue: "R2", decision: "D2", title: "Merge historical duplicates from the TV response line" },
    { ref: "A12", k: -6, due: 7, done: 6, owner: "sales_enablement", issue: "O2", decision: "D4", priority: "p_script", title: "Re-issue the first-call script with the DST domain walk-through" },
    { ref: "A11", k: -6, due: 49, owner: "sales_enablement", metric: "script_adherence", decision: "D4", priority: "p_script", title: "Weekly team-level sample of first calls scored against the script",
      description: "Twenty calls a week across the team, reported as a team figure only." },
    { ref: "A6", k: landingK, due: 4, done: 3, owner: "marketing_director", issue: "O1", title: "Pull form completions by device for the assessment page since the redesign" },
    { ref: "A7", k: Math.min(-1, landingK + 1), due: 10, done: 9, owner: "marketing_director", issue: "O1", decision: "D3", priority: "p_landing", title: "Brief the agency to rebuild the previous assessment form as a test variant" },
    { ref: "A8", k: Math.min(-1, landingK + 1), due: 3, done: 2, owner: "cfo", issue: "O1", title: "Hold the planned paid-search budget increase until the page test reads out" },
    { ref: "A9", k: -1, due: 21, owner: "marketing_director", issue: "O1", priority: "p_landing", title: "Read out the landing page test and choose the form to keep" },
    { ref: "A18", k: -5, due: 10, done: 8, owner: "sales_director", issue: "O5", decision: "D9", title: "Add the advocacy explanation to the Stage 1 handover pack" },
    { ref: "A19", k: -4, due: 17, owner: "advocacy_director", issue: "O5", decision: "D9", title: "Joint handover call with Advocacy for the next 30 signed cases" },
    { ref: "A10", k: -5, due: 21, owner: "sales_ops", issue: "O2", priority: "p_script", title: "Add a dated next-step field to the first-call record in the CRM",
      description: "Waiting on the Zoho sandbox for testing." },
    { ref: "A20", k: -4, due: 7, done: 6, owner: "cfo", issue: "O6", decision: "D6", title: "Reforecast Q4 marketing spend including the committed TV slots" },
    { ref: "A21", k: -3, due: 7, owner: "marketing_director", issue: "O6", decision: "D6", title: "Confirm the cancellation terms for the remaining Granada slots" },
    { ref: "A22", k: 0, due: 0, at: "board", owner: "cfo", issue: "O6", note: "Circulated with the Board papers.", title: "Board paper on the Regional TV trial: spend, enquiries and cost per enquiry" },
    { ref: "A13", k: -4, due: 5, done: 4, owner: "advocacy_director", issue: "O3", decision: "D5", priority: "p_icb", title: "Send the DST waiting list by case to both ICB CHC teams" },
    { ref: "A14", k: -4, due: 14, owner: "advocacy_director", issue: "O3", decision: "D5", priority: "p_icb", title: "Agree escalation meetings with the Black Country and Birmingham and Solihull CHC leads" },
    { ref: "A17", k: -4, due: 7, done: 7, owner: "legal_client", issue: "O4", title: "Code delay-related complaints separately in the complaints log" },
    { ref: "A16", k: -3, due: 24, owner: "legal_client", issue: "O4", decision: "D8", title: "Fortnightly update call for every case waiting on a DST date" },
    { ref: "A23", k: -3, due: 3, done: 2, owner: "special_projects", issue: "O7", decision: "D7", priority: "p_portal", title: "Escalate sandbox provisioning with the Zoho account manager" },
    { ref: "A25", k: -1, due: 10, owner: "special_projects", issue: "O7", decision: "D7", priority: "p_portal", title: "Decide the portal pilot fallback if the Zoho sandbox is not live" },
    { ref: "A24", k: -2, due: 23, owner: "cfo", metric: "order_intake", title: "Weekly order-intake bridge: Stage 1 volume against average fee" },
    { ref: "A26", k: -2, due: 21, owner: "sales_director", issue: "O8", title: "Call back every unconverted enquiry within 48 hours" },
  ];
  return { issues, decisions, actions };
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

interface MeetingRec { id: string; type: string; date: string; status: "completed" | "scheduled"; k?: number }

async function loadRhythm(c: Ctx, prev: PrevQuarter) {
  const has = (await count(c.db, "select count(*) n from meetings")) + (await count(c.db, "select count(*) n from issues")) + (await count(c.db, "select count(*) n from decisions"))
    + (await count(c.db, "select count(*) n from actions where created_by_agent is null and agent_action_id is null"));
  if (has) return;
  const { issues, decisions, actions } = plan(c);
  const ceoUser = c.user("ceo");
  const p = (k: string) => c.person(k);
  const lead = c.leadership;

  // ---- meetings ------------------------------------------------------------------------------
  const meetings: MeetingRec[] = [];
  const weekly = new Map<number, string>();
  for (let k = c.firstWeek; k <= 1; k++) {
    const date = c.week(k);
    const done = k <= 0;
    const id = await ins(c.db, "meetings", {
      type: "weekly", title: "Weekly ELT", scheduled_at: at(date, "09:00"), facilitator_id: p("ceo"),
      status: done ? "completed" : "scheduled", started_at: done ? at(date, "09:02") : null, ended_at: done ? at(date, "10:28") : null,
      rating: done ? [8, 7, 8, 9, 8, 7, 8][Math.abs(k) % 7] : null, created_at: at(addDays(date, -7), "11:00"),
    });
    weekly.set(k, id);
    meetings.push({ id, type: "weekly", date, status: done ? "completed" : "scheduled", k });
  }
  // Board: third Thursday of each month (quarterly Board in the month after a quarter closes)
  const boards: MeetingRec[] = [];
  for (let m = prev.start; m <= addMonthsIso(monthStart(c.today), 12); m = addMonthsIso(m, 1)) {
    const date = nthWeekday(m, 4, 3);
    if (date < addDays(c.opStart, 7)) continue; // the Board calendar starts at completion
    const quarterly = (+m.slice(5, 7) - c.company.fyStartMonth + 12) % 3 === 0;
    const done = date < c.today;
    const id = await ins(c.db, "meetings", {
      type: quarterly ? "board_quarterly" : "board_monthly", title: `${quarterly ? "Quarterly Board" : "Board"} — ${monthName(m)}`,
      scheduled_at: at(date, "14:00"), facilitator_id: p("ceo"), status: done ? "completed" : "scheduled",
      started_at: done ? at(date, "14:00") : null, ended_at: done ? at(date, quarterly ? "16:45" : "15:05") : null,
      created_at: at(addDays(c.opStart, 7), "12:00"),
    });
    boards.push({ id, type: quarterly ? "board_quarterly" : "board_monthly", date, status: done ? "completed" : "scheduled" });
  }
  meetings.push(...boards);
  // Quarterly offsites: the one that set this quarter (held) and the next (scheduled)
  const nextOffsiteDate = onOrAfter(addDays(c.activeQuarter.end_date > c.today ? c.activeQuarter.end_date : c.today, 7), 4);
  const offsiteId = await ins(c.db, "meetings", {
    type: "quarterly", title: `Quarterly offsite — Q${c.activeQuarter.quarter} ${c.activeQuarter.year} priorities`, scheduled_at: at(prev.offsite, "09:30"),
    facilitator_id: p("ceo"), status: "completed", started_at: at(prev.offsite, "09:30"), ended_at: at(prev.offsite, "16:30"), rating: 9,
    created_at: at(addDays(prev.offsite, -42), "12:00"),
  });
  meetings.push({ id: offsiteId, type: "quarterly", date: prev.offsite, status: "completed" });
  const annualNext = (c.activeQuarter.quarter % 4) + 1 === ((Math.floor((c.company.fyStartMonth - 1) / 3)) % 4) + 1;
  const nextOffsiteId = await ins(c.db, "meetings", {
    type: annualNext ? "annual" : "quarterly", title: `${annualNext ? "Annual strategy reset and offsite" : "Quarterly offsite"} — next 90 days`,
    scheduled_at: at(nextOffsiteDate, "09:30"), facilitator_id: p("ceo"), status: "scheduled", created_at: at(prev.offsite, "17:00"),
  });
  meetings.push({ id: nextOffsiteId, type: annualNext ? "annual" : "quarterly", date: nextOffsiteDate, status: "scheduled" });
  meetings.sort((a, b) => a.date.localeCompare(b.date));

  const pastBoards = boards.filter((b) => b.status === "completed");
  const nextBoard = boards.find((b) => b.status === "scheduled")!;

  // Attendance: the leadership team; board meetings the CEO, CFO and COO
  for (const m of meetings) {
    const who = m.type.startsWith("board") ? [p("ceo"), p("cfo"), p("coo")] : lead;
    const absent = m.status === "completed" && m.type === "weekly" && m.k !== undefined && Math.abs(m.k) % 5 === 2 ? who[1 + (Math.abs(m.k) % (who.length - 1))] : null;
    for (const id of who) await c.db.query("insert into meeting_attendees(meeting_id, crew_member_id, present) values ($1,$2,$3)", [m.id, id, id !== absent]);
  }

  // ---- issues, decisions, actions -------------------------------------------------------------
  const kDate = (k: number) => c.week(Math.max(c.firstWeek, Math.min(0, k)));
  const issueId = new Map<string, string>();
  const issueRec: Array<{ id: string; def: IssueDef; raised: string; resolved: string | null; metricId: string | null }> = [];
  for (const d of issues) {
    const rk = Math.max(c.firstWeek, Math.min(0, d.raisedK));
    const sk = d.resolvedK === undefined ? null : Math.max(rk + 1, Math.min(0, d.resolvedK));
    const raised = c.week(rk);
    const resolved = sk === null ? null : c.week(sk);
    const metricId = d.metric ? c.metric(d.metric).id : null;
    const id = await ins(c.db, "issues", {
      title: d.title, description: d.description, priority: d.level, status: resolved ? "resolved" : d.discussing ? "in_discussion" : "open",
      owner_id: p(d.owner), raised_by_id: p(d.raisedBy), metric_id: metricId,
      quarterly_priority_id: d.priority ? c.priority(d.priority).id : d.prevPriority !== undefined ? prev.priorities[d.prevPriority]?.id ?? null : null,
      annual_goal_id: d.goal ? c.goal(d.goal) : null, raised_in_meeting_id: weekly.get(rk), resolved_in_meeting_id: sk === null ? null : weekly.get(sk),
      escalated: d.escalated ?? false, resolution: d.resolution ?? null, resolved_at: resolved ? at(resolved, "10:20") : null,
      created_at: at(raised, "09:40"), updated_at: at(resolved ?? raised, "10:20"),
    });
    issueId.set(d.ref, id);
    issueRec.push({ id, def: d, raised, resolved, metricId });
  }

  const latestBoard = pastBoards.at(-1);
  const decisionId = new Map<string, string>();
  const decisionRec: Array<{ id: string; title: string; date: string; meetingId: string; issueRef?: string }> = [];
  for (const d of decisions) {
    let date: string, meetingId: string;
    if (d.at === "offsite") { date = prev.offsite; meetingId = offsiteId; }
    else if (d.at === "board") {
      const raised = issueRec.find((i) => i.def.ref === d.issue)?.raised;
      if (!latestBoard || (raised && latestBoard.date <= raised)) continue; // the Board has not met since the issue arose
      date = latestBoard.date; meetingId = latestBoard.id;
    } else {
      const k = Math.max(c.firstWeek, Math.min(0, d.k ?? 0));
      date = c.week(k); meetingId = weekly.get(k)!;
    }
    const id = await ins(c.db, "decisions", {
      title: d.title, rationale: d.rationale, decided_on: date, owner_id: p(d.owner), issue_id: d.issue ? issueId.get(d.issue) ?? null : null,
      meeting_id: meetingId, created_by: ceoUser, created_at: at(date, d.at === "board" ? "15:00" : "10:10"),
    });
    decisionId.set(d.ref, id);
    decisionRec.push({ id, title: d.title, date, meetingId, issueRef: d.issue });
  }

  const actionRec: Array<{ id: string; title: string; owner: string; created: string; due: string; doneOn: string | null; metricId: string | null; issueMetricId: string | null; meetingId: string; k: number | null }> = [];
  for (const a of actions) {
    let created: string, meetingId: string, due: string, k: number | null;
    if (a.at === "board") {
      if (!decisionId.has("D11") || !latestBoard) continue;
      created = latestBoard.date; meetingId = latestBoard.id; k = null;
      due = iso(workingDaysBefore(new Date(`${nextBoard.date}T00:00:00Z`), 3)); // with the Board papers
      if (due <= created) due = addDays(created, 14);
    } else {
      k = Math.max(c.firstWeek, Math.min(0, a.k));
      created = c.week(k); meetingId = weekly.get(k)!; due = addDays(created, a.due);
    }
    // The Board paper goes out with the papers; once that date has passed it has been circulated.
    let doneOn = a.done !== undefined ? addDays(created, a.done) : a.at === "board" && due < c.today ? addDays(due, -1) : null;
    if (doneOn && doneOn >= c.today) doneOn = null; // not yet: nothing is completed in the future
    const issue = a.issue ? issueRec.find((i) => i.def.ref === a.issue) : undefined;
    const metricId = a.metric ? c.metric(a.metric).id : null;
    const id = await ins(c.db, "actions", {
      title: a.title, description: a.description ?? null, owner_id: p(a.owner), due_date: due, status: doneOn ? "done" : "open",
      quarterly_priority_id: a.priority ? c.priority(a.priority).id : a.prevPriority !== undefined ? prev.priorities[a.prevPriority]?.id ?? null : null,
      issue_id: issue?.id ?? null, decision_id: a.decision ? decisionId.get(a.decision) ?? null : null, meeting_id: meetingId, metric_id: metricId,
      completed_at: doneOn ? at(doneOn, "16:30") : null, completion_note: doneOn ? a.note ?? null : null, created_by: ceoUser,
      created_at: at(created, a.at === "board" ? "15:10" : "10:15"), updated_at: at(doneOn ?? created, doneOn ? "16:30" : "10:15"),
    });
    actionRec.push({ id, title: a.title, owner: p(a.owner), created, due, doneOn, metricId, issueMetricId: issue?.metricId ?? null, meetingId, k });
  }

  // ---- agendas and summaries for held meetings --------------------------------------------------
  const discussed = new Set<string>();
  for (const m of meetings.filter((x) => x.status === "completed")) {
    const d = m.date;
    const inActive = d > prev.offsite;
    const qPriorities: PriorityRow[] = inActive ? c.activePriorities : d > addDays(c.opStart, 28) ? prev.priorities : [];
    const qStart = inActive ? c.activeQuarter.start_date : prev.start;
    const qEnd = inActive ? c.activeQuarter.end_date : prev.end;
    const elapsed = Math.max(0, Math.min(1, daysBetween(qStart, d) / Math.max(1, daysBetween(qStart, qEnd))));
    const views = viewsAsOf(c, d);
    const openActions = actionRec.filter((a) => a.created < d && (!a.doneOn || a.doneOn >= d));
    const openIssues = issueRec.filter((i) => i.raised < d && (!i.resolved || i.resolved >= d));
    const items = buildAgenda({
      meetingType: m.type as "weekly",
      metrics: views,
      priorities: qPriorities.map((q) => ({
        id: q.id, title: q.title, owner_id: q.owner_id, due_date: q.due_date,
        status: inActive ? q.status : q.outcome === "missed" ? "at_risk" : "on_track",
        progress: Math.round((inActive ? Math.max(q.progress, 50) : 100) * elapsed),
      })),
      openActions: openActions.map((a) => ({ id: a.id, title: a.title, owner_id: a.owner, due_date: a.due, meeting_id: a.meetingId })),
      openIssues: openIssues.map((i) => ({ id: i.id, title: i.def.title, priority: i.def.level, owner_id: p(i.def.owner), status: i.def.discussing ? "in_discussion" : "open", metric_id: i.metricId })),
      previouslyDiscussed: discussed,
      today: d,
    });
    const decidedHere = decisionRec.filter((x) => x.meetingId === m.id);
    for (const it of items) {
      const dec = it.entity_type === "issue" ? decidedHere.find((x) => x.issueRef && issueId.get(x.issueRef) === it.entity_id) : undefined;
      await c.db.query(`insert into meeting_agenda_items(meeting_id, section, entity_type, entity_id, title, snapshot, carried_over, reviewed, notes, sort_order, created_at)
        values ($1,$2,$3,$4,$5,$6,$7,true,$8,$9,$10)`,
        [m.id, it.section, it.entity_type, it.entity_id, it.title, JSON.stringify(it.snapshot), it.carried_over, dec ? `Decided: ${dec.title}.` : null, it.sort_order, at(d, "08:55")]);
      discussed.add(it.entity_id);
    }
    const raisedHere = issueRec.filter((i) => i.raised === d && m.type === "weekly");
    const resolvedHere = issueRec.filter((i) => i.resolved === d && m.type === "weekly");
    const agreed = actionRec.filter((a) => a.meetingId === m.id);
    const closedSince = actionRec.filter((a) => a.doneOn && a.doneOn < d && a.doneOn >= addDays(d, -7));
    const exceptions = items.filter((i) => i.section === "kpi_exceptions" && (i.snapshot as { exception?: boolean }).exception).length;
    const list = (xs: string[]) => xs.map((x) => `• ${x}`).join("\n");
    const parts: string[] = [];
    if (m.type === "weekly") parts.push(`Reviewed ${exceptions} KPI exception${exceptions === 1 ? "" : "s"}, ${qPriorities.length ? `the ${qPriorities.length} 90-day priorities` : "progress on the Flight Plan"} and ${openActions.length} open action${openActions.length === 1 ? "" : "s"}${closedSince.length ? ` (${closedSince.length} completed since last week)` : ""}.`);
    else if (m.type.startsWith("board")) parts.push(`${m.type === "board_quarterly" ? "Quarterly Board" : "Monthly Board"}: trading for ${monthName(addMonthsIso(monthStart(d), -1))} against budget, the full KPI scorecard (${exceptions} exception${exceptions === 1 ? "" : "s"}) and progress on the 90-day priorities.`);
    else parts.push(`Reviewed the quarter: ${prev.summary}. Confirmed the North Star and agreed the priorities for the next 90 days.`);
    if (raisedHere.length) parts.push(`Raised:\n${list(raisedHere.map((i) => i.def.title))}`);
    if (decidedHere.length) parts.push(`Decided:\n${list(decidedHere.map((x) => x.title))}`);
    if (resolvedHere.length) parts.push(`Resolved:\n${list(resolvedHere.map((i) => i.def.title))}`);
    if (agreed.length) parts.push(`${agreed.length} action${agreed.length === 1 ? "" : "s"} agreed.`);
    await c.db.query("update meetings set summary = $2, updated_at = ended_at where id = $1", [m.id, parts.join("\n\n")]);
  }

  // ---- comments: progress updates and discussion, by people with accounts ----------------------
  const author = (crewId: string, fallback: string) => c.userOf(crewId) ?? c.user(fallback);
  const comment = (entity: string, id: string, kind: "comment" | "update", body: string, by: string, when: string) =>
    when < c.today ? c.db.query("insert into comments(entity_type, entity_id, kind, body, author_id, created_at) values ($1,$2,$3,$4,$5,$6)", [entity, id, kind, body, by, at(when, "17:05")]) : null;
  const iss = (ref: string) => issueRec.find((i) => i.def.ref === ref);
  const o1 = iss("O1"), o3 = iss("O3"), o6 = iss("O6"), o7 = iss("O7"), o2 = iss("O2");
  if (o1) await comment("issue", o1.id, "comment", "GA4: paid-search sessions to the page are flat; form completions per session are down on both mobile and desktop. Nothing changed in the bidding.", c.user("marketing_director"), addDays(o1.raised, 3));
  if (o2) await comment("issue", o2.id, "comment", "Script re-issued. Team-level sampling starts next week; we will report the team figure only.", c.user("sales_director"), addDays(o2.raised, 8));
  if (o3) await comment("issue", o3.id, "comment", "Waiting list by case sent to both ICB CHC teams. Black Country have acknowledged; no meeting date yet.", c.user("coo"), addDays(o3.raised, 9));
  if (o6) await comment("issue", o6.id, "comment", "Reforecast done with the committed TV slots included. Marketing is over budget for the quarter; the Board will want the TV paper before anything else is booked.", c.user("cfo"), addDays(o6.raised, 10));
  if (o7) await comment("issue", o7.id, "comment", "Zoho account manager has escalated internally; no date for the sandbox yet. Fallback options being costed.", c.user("coo"), addDays(o7.raised, 12));
  const upd: Array<[string, string, number, string]> = [
    ["p_script", "sales_director", -5, "Script re-issued with the DST domain walk-through. Refresher sessions booked for the whole team."],
    ["p_script", "sales_director", -1, "Refresher training under way. The dated next-step field waits on the CRM sandbox."],
    ["p_landing", "marketing_director", -4, "Test variant with the previous form in build with the agency."],
    ["p_landing", "marketing_director", -1, "Regional TV review in progress; page test ready to launch once the variant is signed off."],
    ["p_portal", "coo", -3, "Zoho sandbox still not provisioned; escalated with the account manager. Pilot date at risk."],
    ["p_portal", "coo", 0, "No sandbox date yet. Fallback for the pilot to be decided next week."],
    ["p_icb", "coo", -4, "Weekly DST booking tracker live by ICB. Escalation requested with both CHC leads."],
    ["p_records", "coo", -2, "Records summarisation in use by most paralegals with the agreed check step; the last team moves over this month."],
    ["p_partners", "marketing_director", -5, "Referral pack with tracking links issued to the first partners."],
  ];
  for (const [key, by, k, body] of upd) await comment("quarterly_priority", c.priority(key).id, "update", body, c.user(by), addDays(kDate(k), 1));
  const overdue = actionRec.filter((a) => !a.doneOn && a.due < c.today);
  for (const a of overdue.slice(0, 2)) await comment("action", a.id, "comment", "Not done yet: waiting on the other party. New date to be agreed at the next ELT.", author(a.owner, "coo"), addDays(a.due, 1));
  c.log(`rhythm: ${meetings.length} meetings, ${issueRec.length} issues, ${decisionRec.length} decisions, ${actionRec.length} actions`);
}
