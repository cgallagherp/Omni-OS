// SIMULATED Compass CHC operating records around the weekly rhythm (see activity.ts): the
// previous quarter and its offsite, Crew organisational actions, investor governance, the first
// 100 days, listening rounds, North Star history and conditions, Flight Plan progress, KPI notes
// and answered agent requests. Each part loads only when it holds no rows yet.
import { governancePlan, onboardingPlan } from "../../src/lib/domain/operating-system";
import { ANCHOR } from "./generate";
import { addDays, addMonthsIso, at, count, ins, viewsAsOf, monthName, type Ctx, type PriorityRow } from "./activity-context";

export interface PrevQuarter {
  id: string;
  start: string;
  end: string;
  /** The offsite that closed it and approved the active quarter. */
  offsite: string;
  priorities: PriorityRow[];
  summary: string;
}

const PREV_PRIORITIES: Array<{ title: string; owner: string; goal: string; outcome: "achieved" | "partly_achieved" | "missed"; note: string; measurable: string }> = [
  { title: "Relaunch the free CHC assessment landing page", owner: "marketing_director", goal: "y_cpl", outcome: "achieved", measurable: "New page live for paid search", note: "New page live on 28 September." },
  { title: "Pilot AI records summarisation with one paralegal team", owner: "legal_prof", goal: "y_turnaround", outcome: "achieved", measurable: "Pilot running; time saved measured", note: "Records review time cut in the pilot team; a check step agreed before wider rollout." },
  { title: "Map DST booking times by ICB", owner: "advocacy_director", goal: "y_turnaround", outcome: "partly_achieved", measurable: "Booking times by ICB reported monthly", note: "Two outlying ICBs identified; a weekly tracker and escalation carried into the next quarter." },
  { title: "Client portal specification and Zoho integration plan", owner: "special_projects", goal: "y_portal", outcome: "achieved", measurable: "Specification and integration plan signed off", note: "Specification signed off; build and pilot planned for the next quarter." },
  { title: "Introduce Advocacy earlier in the Stage 1 journey", owner: "sales_director", goal: "y_upsell", outcome: "missed", measurable: "Advocacy attach at 65% or above", note: "Handover unchanged in the quarter and attach fell; picked up through the issues list." },
  { title: "Design the IFA and care-home partner referral pack", owner: "marketing_director", goal: "y_partners", outcome: "partly_achieved", measurable: "Pack designed and first partners signed", note: "Pack designed; issue to partners moved into the next quarter." },
];

const OUTCOME_STATUS = { achieved: "done", partly_achieved: "at_risk", missed: "missed" } as const;

/** The quarter before the active one, its priorities and outcomes, and the approved offsite. */
export async function ensurePreviousQuarter(c: Ctx): Promise<PrevQuarter> {
  const a = c.activeQuarter;
  const start = addMonthsIso(a.start_date, -3);
  const end = addDays(a.start_date, -1);
  const pq = a.quarter === 1 ? { year: a.year - 1, quarter: 4 } : { year: a.year, quarter: a.quarter - 1 };
  const offsite = c.offsite;
  const agreed = addDays(c.opStart, 28); // Flight Plan and first priorities agreed around week 4
  const ceoUser = c.user("ceo");

  let q = (await c.db.query("select id, status from quarters where year = $1 and quarter = $2", [pq.year, pq.quarter])).rows[0] as { id: string; status: string } | undefined;
  const fresh = !q;
  if (!q) {
    const id = await ins(c.db, "quarters", {
      year: pq.year, quarter: pq.quarter, start_date: start, end_date: end, status: "closed",
      theme: "First 90 days: put the operating system in place", approved_at: at(agreed, "16:00"), approved_by: ceoUser,
      created_at: at(c.opStart, "10:00"),
    });
    q = { id, status: "closed" };
  }
  if (fresh || (await count(c.db, "select count(*) n from quarterly_priorities where quarter_id = $1", [q.id])) === 0) {
    for (const [i, p] of PREV_PRIORITIES.entries()) {
      const pid = await ins(c.db, "quarterly_priorities", {
        quarter_id: q.id, annual_goal_id: c.goal(p.goal), title: p.title, measurable_outcome: p.measurable, owner_id: c.person(p.owner),
        status: OUTCOME_STATUS[p.outcome], progress: p.outcome === "achieved" ? 100 : p.outcome === "partly_achieved" ? 60 : 30,
        start_date: agreed > start ? agreed : start, due_date: end, sort_order: i, outcome: p.outcome, outcome_note: p.note,
        created_at: at(agreed, "15:00"), updated_at: at(offsite, "15:00"),
      });
      void pid;
    }
  }
  const priorities = (await c.db.query(`select id, key, title, status, progress, owner_id, to_char(due_date,'YYYY-MM-DD') due_date, outcome, quarter_id, annual_goal_id
    from quarterly_priorities where quarter_id = $1 order by sort_order`, [q.id])).rows as PriorityRow[];
  const n = (o: string) => priorities.filter((p) => p.outcome === o).length;
  const summary = `${n("achieved")} of ${priorities.length} priorities achieved, ${n("partly_achieved")} partly achieved, ${n("missed")} missed`;

  // The offsite that closed the quarter and approved the active one
  if (fresh && (await count(c.db, "select count(*) n from quarterly_resets")) === 0) {
    const views = viewsAsOf(c, offsite);
    const kpi = { on_track: 0, at_risk: 0, off_track: 0, total: 0 };
    for (const v of views.filter((x) => x.metric.in_weekly_scorecard)) {
      kpi.total += 1;
      if (v.status === "on_track" || v.status === "at_risk" || v.status === "off_track") kpi[v.status] += 1;
    }
    const rev = views.find((v) => v.metric.key === "revenue");
    const ebitda = views.find((v) => v.metric.key === "ebitda");
    const variance = (v?: typeof rev) => (v?.latest?.value != null && v.latest.target ? Math.round(((v.latest.value - v.latest.target) / v.latest.target) * 1000) / 10 : null);
    await ins(c.db, "quarterly_resets", {
      from_quarter_id: q.id, to_quarter_id: a.id, status: "approved", is_annual: false, north_star_confirmed: true,
      wins: "The operating rhythm is running: weekly ELT, the Monday scorecard and monthly Board reporting. Records summarisation pilot worked. Portal specification signed off.",
      misses: "Advocacy attach fell while the handover stayed unchanged. Partner pack not yet in partners' hands.",
      lessons: "Fewer priorities, each with a measurable outcome. Watch leading indicators (form completions, first-call quality) weekly, not only the monthly results.",
      constraints_notes: "Zoho sandbox lead time for the portal. Marketing budget is fully committed for the year.",
      stage_notes: {
        north_star: "Destination confirmed. Market opportunity and buyer proposition added.",
        scorecard: "Keep all scorecard measures. Add first-call script adherence and open stages past target as leading measures.",
        employee: "Pulse: clearer priorities; people want more call coaching and fewer systems to re-key.",
        customer: "Families value expertise and honesty; waiting for DST dates without updates is the main frustration.",
        crew: "Product owner needed for the portal and case-management system; call QA capability in Sales Enablement.",
      },
      strategic_questions: [
        { question: "How do we lift conversion without adding advisors?", conclusion: "Re-embed the first-call script and measure it at team level each week." },
        { question: "Where should the next marketing pound go?", conclusion: "Paid search and partners first; TV only on evidence of cost per enquiry." },
      ],
      scorecard_review: {},
      summary_snapshot: {
        achieved: n("achieved"), partly_achieved: n("partly_achieved"), missed: n("missed"), stopped: n("stopped"), total: priorities.length, kpi,
        revenue_variance: variance(rev), ebitda_variance: variance(ebitda),
        priorities: priorities.map((p) => ({ id: p.id, title: p.title, outcome: p.outcome, note: null, owner: c.name(p.owner_id) })),
      },
      company_update: `This quarter we put our operating rhythm in place and agreed where we are heading: every family who should receive NHS Continuing Healthcare funding gets it.\n\nFor the next 90 days we have six priorities. The first three: re-embed the first-call script, fix the performance of our assessment landing page, and launch phase 1 of the client portal. We will also escalate DST bookings with the two slowest ICBs, put records summarisation into production and launch the partner programme.\n\nThank you for your feedback in the pulse survey. Clearer priorities was the top request, and this is our answer.`,
      approved_by: ceoUser, approved_at: at(offsite, "16:15"), created_by: ceoUser, created_at: at(addDays(offsite, -21), "10:00"), updated_at: at(offsite, "16:15"),
    });
    await c.db.query("update quarters set approved_at = $2, approved_by = $3, theme = coalesce(theme, $4) where id = $1 and approved_at is null",
      [a.id, at(offsite, "16:15"), ceoUser, "Conversion, lead cost and the client portal"]);
  }
  return { id: q.id, start, end, offsite, priorities, summary };
}

export async function loadRecords(c: Ctx, prev: PrevQuarter) {
  const S = c.opStart; // completion: the operating system's first 100 days end at the first offsite
  const ceoUser = c.user("ceo");
  const p = (k: string) => c.person(k);

  // ---- Crew: agreed organisational actions only ----------------------------------------------
  if ((await count(c.db, "select count(*) n from org_actions")) === 0) {
    const rows: Array<[string, string, string, string, string, string, string | null, number]> = [
      ["capability", "Team-level call QA routine in Sales Enablement", "A weekly sample of first calls scored against the script and reported for the team, with coaching built into team sessions.", "high", "in_progress", "sales_enablement", "p_script", 30],
      ["critical_role", "Product owner for the client portal and case-management system", "One accountable owner for the portal backlog, the Zoho integration and the move to new case management.", "high", "open", "special_projects", "p_portal", 45],
      ["capability", "CRM administration capacity for the Zoho integration", "Dedicated CRM administration time for the integration, duplicate rules and the next-step field.", "medium", "in_progress", "sales_ops", null, 21],
      ["structure", "DST booking tracker owned by the Advocacy team", "The weekly tracker and ICB escalations sit with Advocacy, with Case Management supplying case data.", "medium", "closed", "advocacy_director", "p_icb", -20],
      ["structure", "Marketing commitments outside the budget need CFO sign-off before booking", "Applies to media and agency commitments not in the approved budget.", "high", "open", "cfo", null, 14],
      ["hire", "Two additional paralegals for the records review step", "Capacity for the records check step as summarisation moves into production.", "medium", "closed", "legal_prof", "p_records", -35],
    ];
    for (const [type, title, description, priority, status, owner, prio, due] of rows) {
      await ins(c.db, "org_actions", {
        type, title, description, priority, status, owner_id: p(owner), target_date: addDays(c.today, due),
        quarterly_priority_id: prio ? c.priority(prio).id : null, created_at: at(prev.offsite, "16:00"), updated_at: at(addDays(c.today, Math.min(-1, due)), "12:00"),
      });
    }
  }

  // ---- Investor governance requirements ----------------------------------------------------------
  if ((await count(c.db, "select count(*) n from governance_items")) === 0) {
    const notes: Record<string, string> = {
      "Flash report": "Published from Omni OS Reporting.",
      "Management accounts and check-in": "Papers go out three working days before each Board.",
      "Board committees": "People Committee and Audit Committee constituted; Acquisition Committee to be formed when a bolt-on reaches due diligence.",
      "Cyber and health and safety": "Nil returns to date. Cyber training completed by all staff this year.",
    };
    for (const g of governancePlan(new Date(`${S}T00:00:00Z`), c.company.fyStartMonth, new Date(`${c.today}T00:00:00Z`))) {
      let last: string | null = null, next: string | null = g.next_due;
      if (g.cadence_months === null) { last = [addDays(S, 96), addDays(c.today, -1)].sort()[0]; next = null; }
      else {
        const d = new Date(`${g.next_due}T00:00:00Z`);
        const back = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - g.cadence_months, d.getUTCDate())).toISOString().slice(0, 10);
        last = back < c.today && back > S ? back : null;
      }
      await ins(c.db, "governance_items", { ...g, last_completed_on: last, next_due: next, notes: notes[g.title] ?? null, created_at: at(addDays(S, 7), "12:00") });
    }
  }

  // ---- First 100 days (completed) ------------------------------------------------------------
  if ((await count(c.db, "select count(*) n from onboarding_milestones")) === 0) {
    const owners: Record<string, string> = { "Employee listening": "ceo", "Strategic and operational diagnostic": "cfo", "Agree the monthly reporting set and Board calendar": "cfo", "Crew review and agreed organisational actions": "ceo" };
    for (const m of onboardingPlan(new Date(`${S}T00:00:00Z`))) {
      const done = [addDays(m.due_date, -1), addDays(c.today, -1)].sort()[0];
      await ins(c.db, "onboarding_milestones", { ...m, status: "done", completed_at: at(done, "17:00"), owner_id: p(owners[m.title] ?? "ceo"), created_at: at(S, "12:00") });
    }
  }

  // ---- Listening: aggregate results and themes only ------------------------------------------
  if ((await count(c.db, "select count(*) n from listening_rounds")) === 0) {
    const fte = Number((await c.db.query("select coalesce(sum(fte), 0) n from headcount_monthly where month = (select max(month) from headcount_monthly)")).rows[0].n) || 90;
    const baseline = addDays(S, 20);
    const family = [addDays(c.week(-6), 3), addDays(c.today, -1)].sort()[0];
    const pulse = [addDays(prev.offsite, -12), addDays(c.today, -1)].sort()[0];
    const rounds = [
      { kind: "employee", held_on: baseline, method: "Online survey and six focus groups across teams", responses: Math.round(fte * 0.81), engagement: 68, enps: 12, leadership_confidence: 64, strategy_confidence: 55, clarity_accountability: 58,
        themes: ["Pride in outcomes for families", "Priorities unclear across teams", "Re-keying between the CRM and case files", "New advisors want more call coaching"],
        issues: "Priorities and ownership are not clear below the ELT; systems create duplicate work.", summary: "Baseline at the start of the operating system. People are proud of the work and want clearer priorities." },
      { kind: "employee", held_on: pulse, method: "Pulse survey", responses: Math.round(fte * 0.74), engagement: 70, enps: 18, leadership_confidence: 69, strategy_confidence: 66, clarity_accountability: 65,
        themes: ["Clearer priorities since the first offsite", "Call coaching still wanted", "Portal and case management eagerly awaited"],
        issues: "Call coaching for newer advisors; systems still a frustration.", summary: "Pulse before the offsite: clarity and strategy confidence up; coaching and systems remain the main asks." },
      { kind: "customer", held_on: family, method: "Post-case family survey and 12 family interviews", responses: 214, nps: 52, satisfaction: 86,
        themes: ["Expertise and honesty valued", "Waiting for DST dates without updates", "Want to see case progress online"],
        issues: "Families waiting for a DST date do not hear from us often enough.", summary: "Families rate the expertise highly; communication while waiting is the gap, mostly in the slow ICB areas." },
    ];
    const roundId: string[] = [];
    for (const r of rounds) roundId.push(await ins(c.db, "listening_rounds", { ...r, created_by: ceoUser, created_at: at(addDays(r.held_on, 5), "12:00") }));
    const la: Array<[number, string, string, number, number | null]> = [
      [0, "ceo", "Publish the 90-day priorities to all staff after each offsite", 30, 26],
      [0, "special_projects", "Map the re-keying between the CRM and case files for the portal specification", 45, 40],
      [2, "legal_client", "Add DST waiting updates to the family communication plan", 14, 12],
      [2, "special_projects", "Include a case-progress view in the portal pilot scope", 21, 9],
      [1, "ceo", "Monthly all-hands on priorities and the scorecard", 40, 38],
    ];
    for (const [ri, owner, title, due, done] of la) {
      const held = rounds[ri].held_on;
      const doneOn = done === null ? null : addDays(held, done + 5);
      await ins(c.db, "actions", {
        title, owner_id: p(owner), due_date: addDays(held, due + 5), status: doneOn && doneOn < c.today ? "done" : "open", listening_round_id: roundId[ri],
        completed_at: doneOn && doneOn < c.today ? at(doneOn, "16:00") : null, created_by: ceoUser, created_at: at(addDays(held, 5), "12:30"),
      });
    }
  }

  // ---- North Star: success conditions, the roadmap and the version history ----------------------
  if ((await count(c.db, "select count(*) n from success_conditions")) === 0) {
    const sc: Array<[string, string, string, string]> = [
      ["Lead cost held as we scale paid search and partners", "Cost per enquiry at or below target while enquiries grow.", "at_risk", "marketing_director"],
      ["Families convert through a consistent first call", "Enquiry → signed at 7% or better, with the script embedded and measured at team level.", "off_track", "sales_director"],
      ["AI doubles cases per person without loss of quality", "Records summarisation in production with the agreed check step.", "on_track", "legal_prof"],
      ["Client portal and new case management live", "Families see their case online; staff stop re-keying.", "at_risk", "special_projects"],
      ["A bolt-on pipeline that fits the advocacy thesis", "Adjacent advocacy services screened against the agreed criteria.", "on_track", "ceo"],
    ];
    for (const [i, [title, description, status, owner]] of sc.entries()) await ins(c.db, "success_conditions", { title, description, status, owner_id: p(owner), sort_order: i, created_at: at(addDays(S, 42), "12:00") });
  }
  if ((await count(c.db, "select count(*) n from milestones")) === 0) {
    const ns = (await c.db.query("select target_year from north_stars limit 1")).rows[0];
    const year = ns?.target_year ?? Number(c.today.slice(0, 4)) + 2;
    const m: Array<[string, string, string, string]> = [
      ["o_delivery", "Records summarisation used on every Stage 1 case", addDays(addMonthsIso(c.activeQuarter.end_date, 5), -1), "on_track"],
      ["o_delivery", "Client portal live for all new clients", addDays(addMonthsIso(c.activeQuarter.end_date, 2), -1), "at_risk"],
      ["o_conversion", "Enquiry → signed back above 7%", addDays(addMonthsIso(c.activeQuarter.end_date, 7), -1), "at_risk"],
      ["o_channels", "Partner channel at 10% of enquiries", addDays(addMonthsIso(c.activeQuarter.end_date, 13), -1), "on_track"],
      ["o_bolt_ons", "First adjacent advocacy bolt-on completed", addDays(addMonthsIso(c.activeQuarter.end_date, 19), -1), "not_started"],
      ["o_scale", "North Star revenue and EBITDA ambition reached", `${year}-12-31`, "at_risk"],
    ];
    for (const [o, title, date, status] of m) await ins(c.db, "milestones", { winning_move_id: c.outcome(o), title, target_date: date, status, created_at: at(addDays(S, 49), "12:00") });
  }
  const ns = (await c.db.query("select id, version, coalesce(market_opportunity,'') mo from north_stars limit 1")).rows[0] as { id: string; version: number; mo: string } | undefined;
  if (ns && ns.version === 1 && !ns.mo && (await count(c.db, "select count(*) n from north_star_versions where version > 1")) === 0) {
    await c.db.query("update north_star_versions set created_at = $2 where north_star_id = $1 and version = 1", [ns.id, at(addDays(S, 40), "16:00")]);
    await c.db.query(`update north_stars set market_opportunity = $2, buyer_proposition = $3, updated_by = $4, last_change_summary = $5, updated_at = $6, created_at = $7 where id = $1`, [
      ns.id,
      "NHS Continuing Healthcare is complex and under-claimed: most families face the assessment alone and many who are eligible never apply or are turned down without challenge. Demand grows with an ageing population, and the same skills extend into adjacent later-life advocacy.",
      "A scaled, trusted national CHC specialist with demand across several channels, AI-enabled delivery and a proven platform for adjacent advocacy services.",
      ceoUser, "Added the market opportunity and the buyer proposition at the quarterly offsite", at(prev.offsite, "15:30"), at(addDays(S, 40), "16:00"),
    ]);
    await c.db.query("update north_star_versions set created_at = $2 where north_star_id = $1 and version = 2", [ns.id, at(prev.offsite, "15:30")]);
    c.backdates.push({ entityId: ns.id, at: at(prev.offsite, "15:30") });
  }

  // ---- Flight Plan progress (only where nobody has recorded any) -------------------------------
  if ((await count(c.db, "select count(*) n from quarterly_priorities where quarter_id = $1 and progress > 0", [c.activeQuarter.id])) === 0) {
    const when = at(c.week(0), "17:00");
    const set = async (table: string, key: string, progress: number) => {
      const r = await c.db.query(`update ${table} set progress = $2 where key = $1 and progress = 0 returning id`, [key, progress]);
      for (const row of r.rows) c.backdates.push({ entityId: row.id, at: when });
    };
    for (const [k, v] of Object.entries({ p_script: 45, p_landing: 35, p_portal: 30, p_icb: 50, p_records: 80, p_partners: 85 })) await set("quarterly_priorities", k, v);
    for (const [k, v] of Object.entries({ y_cpl: 40, y_conversion: 25, y_upsell: 30, y_turnaround: 60, y_portal: 35, y_partners: 45 })) await set("annual_goals", k, v);
    for (const [k, v] of Object.entries({ o_scale: 30, o_conversion: 20, o_delivery: 35, o_channels: 30, o_bolt_ons: 10 })) await set("winning_moves", k, v);
  }

  // ---- KPI notes on the months they explain ------------------------------------------------------
  if ((await count(c.db, "select count(*) n from metric_values where note is not null")) === 0) {
    const m0 = ANCHOR, m1 = addMonthsIso(ANCHOR, -1), m2 = addMonthsIso(ANCHOR, -2);
    const notes: Array<[string, string, string]> = [
      ["cost_per_enquiry", m1, "First full month after the assessment page redesign; form completions per session down with traffic flat."],
      ["opex_vs_budget", m2, "Includes the Regional TV extension, which is not in the budget."],
      ["enquiry_to_signed", m0, "Lowest month this year. Script re-issued; team-level call sampling running."],
      ["advocacy_attach", m0, "Advocacy now introduced at the Stage 1 handover; joint handover trial pending."],
      ["complaints", m1, "Mostly delay-related, concentrated in Birmingham and Solihull and Black Country."],
      ["stage1_days", m2, "Records summarisation pilot in use by one paralegal team."],
    ];
    for (const [key, period, note] of notes) {
      if (period >= c.today.slice(0, 7) + "-01") continue;
      await c.db.query("update metric_values set note = $3 where metric_id = $1 and period_start = $2 and note is null", [c.metric(key).id, period, note]);
    }
    const mc = (key: string, body: string, by: string, when: string) =>
      when < c.today ? c.db.query("insert into comments(entity_type, entity_id, kind, body, author_id, created_at) values ('metric',$1,'comment',$2,$3,$4)", [c.metric(key).id, body, c.user(by), at(when, "16:40")]) : null;
    await mc("cost_per_enquiry", "Paid-search CPCs are stable; the rise is the landing page converting fewer visitors.", "marketing_director", addDays(c.week(-6), 2));
    await mc("opex_vs_budget", "Excluding the TV extension, opex is close to budget.", "cfo", addDays(c.week(-4), 1));
    await mc("advocacy_attach", "Attach measured at the point of sale; the handover change shows up from next month at the earliest.", "sales_director", addDays(c.week(-3), 2));
  }

  // ---- Agent requests: answered follow-ups and one open request -------------------------------
  const MARK = "Update needed: weekly DST booking tracker by ICB";
  if ((await count(c.db, "select count(*) n from messages where subject = $1", [MARK])) === 0) {
    const msg = async (from: string, to: { person?: string; role?: string }, kind: string, subject: string, body: string, created: string, reply?: { text: string; after: number }) => {
      if (created >= c.today) return;
      const replied = reply ? [addDays(created, reply.after), addDays(c.today, -1)].sort()[0] : null;
      await ins(c.db, "messages", {
        to_person_id: to.person ? p(to.person) : null, to_role: to.role ?? null, subject, body, kind, from_agent: from,
        read_at: replied ? at(replied, "08:50") : null, reply: reply?.text ?? null, replied_at: replied ? at(replied, "09:05") : null, created_at: at(created, "07:30"),
      });
    };
    await msg("execution", { person: "coo" }, "follow_up", MARK,
      "The milestone \"Weekly DST booking tracker by ICB\" has had no update for three weeks. What is its status, and does the due date still hold?",
      addDays(c.week(-6), 1), { text: "Tracker built; first weekly run this Friday. Date holds.", after: 1 });
    await msg("leadgen", { person: "marketing_director" }, "follow_up", "Partner referrals without a source",
      "Enquiries that mention a partner in the notes are recorded without a partner source, so the partner channel is under-counted. Can partner referrals be tagged at source?",
      addDays(c.week(-10), 2), { text: "Yes. Tracking links per partner are going into the referral pack.", after: 1 });
    await msg("cost", { person: "cfo" }, "follow_up", "Marketing media above budget",
      "Marketing costs are above budget, and the largest variance is regional TV media. Is this committed spend that the budget does not include?",
      addDays(c.week(-6), 2), { text: "Yes: the Granada extension was booked without a budget line. Raising it at the ELT.", after: 2 });
    await msg("execution", { role: "management" }, "follow_up", "Actions from the Weekly ELT past their due date",
      "Some corrective actions agreed at the Weekly ELT are past their due date and still open. They are listed on the meeting agenda under outstanding actions.",
      addDays(c.week(-1), 1), { text: "Will review each one with the owners at Monday's ELT.", after: 1 });
    const v = c.values.filter((x) => x.metric_id === c.metric("success_rate").id && x.value !== null).at(-1);
    if (v) await msg("outcomes", { person: "ceo" }, "follow_up", "Successful outcomes: no corrective action agreed",
      `Successful outcomes was ${v.value}% for ${monthName(v.period_start)} against a ${v.target ?? c.metric("success_rate").target_value}% target. It is off track on the Monday scorecard with no corrective action agreed. Who should own one?`,
      addDays(c.today, -1));
  }
}
