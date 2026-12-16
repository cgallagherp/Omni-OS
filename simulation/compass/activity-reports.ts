// SIMULATED Compass CHC reporting history (see activity.ts): the approved Monday scorecards with
// their delivery log, and the published flash, monthly Board and quarterly Board reports. Every
// figure comes from the KPI values in the database as they stood at the time; the scorecard rows
// are built by the same function as the live scorecard and carry no commentary.
import { buildReportFigures, type ReportInput } from "../../src/lib/domain/report-figures";
import { formatDate, formatMetric } from "../../src/lib/domain/format";
import { reportDue, workingDaysBefore, type ReportKind } from "../../src/lib/domain/reporting";
import { workingDaysAfter } from "../../src/lib/domain/operating-system";
import { buildWeeklyScorecard, scorecardEmailHtml, weekStartOf, type ScorecardActionInput } from "../../src/lib/domain/weekly-scorecard";
import { addDays, addMonthsIso, at, count, ins, money, monthName, monthStart, shortMonth, viewsAsOf, type Ctx } from "./activity-context";
import type { PrevQuarter } from "./activity-records";

interface ActionState { id: string; title: string; owner_id: string; due_date: string | null; metric_id: string | null; issue_metric_id: string | null; created: string; done: string | null }

async function actionHistory(c: Ctx): Promise<ActionState[]> {
  return (await c.db.query(`select a.id, a.title, a.owner_id, to_char(a.due_date,'YYYY-MM-DD') due_date, a.metric_id, i.metric_id issue_metric_id,
      to_char(a.created_at at time zone 'Europe/London','YYYY-MM-DD') created,
      case when a.status = 'open' then null else to_char(coalesce(a.completed_at, a.updated_at) at time zone 'Europe/London','YYYY-MM-DD') end done
    from actions a left join issues i on i.id = a.issue_id`)).rows as ActionState[];
}
const openOn = (a: ActionState, date: string) => a.created < date && (!a.done || a.done >= date);

export async function loadScorecards(c: Ctx) {
  if ((await count(c.db, "select count(*) n from weekly_scorecards")) > 0) return;
  const actions = await actionHistory(c);
  const recipients = (await c.db.query("select id user_id, name, email from users where role in ('ceo','executive') order by role, name")).rows as { user_id: string; name: string; email: string }[];
  const ceoUser = c.user("ceo");
  const w0 = weekStartOf(new Date(`${c.today}T12:00:00Z`));
  const weeks = [-6, -5, -4, -3, -2, -1].map((i) => addDays(w0, 7 * i));
  if (w0 < c.today) weeks.push(w0); // already approved this Monday
  for (const w of weeks) {
    const input: ScorecardActionInput[] = actions.filter((a) => openOn(a, w)).map((a) => ({ id: a.id, title: a.title, owner_id: a.owner_id, due_date: a.due_date, status: "open", metric_id: a.metric_id, issue_metric_id: a.issue_metric_id }));
    const rows = buildWeeklyScorecard(viewsAsOf(c, w), input, c.name, c.company.currency);
    const approved = at(w, "08:40");
    const id = await ins(c.db, "weekly_scorecards", { week_start: w, rows, recipients, approved_by: ceoUser, approved_at: approved, sent_at: approved, created_at: approved });
    await ins(c.db, "email_outbox", {
      kind: "weekly_scorecard", subject: `${c.company.name} — KPI scorecard, week of ${formatDate(w)}`,
      html: scorecardEmailHtml({ company: c.company.name, weekStart: w, rows, approvedBy: c.name(c.person("ceo")), brandColor: c.company.brandColor ?? undefined }),
      recipients: recipients.map((r) => r.email), status: "not_configured", ref_id: id, created_by: ceoUser, created_at: approved,
    });
  }
  c.log(`scorecards: ${weeks.length} approved weeks`);
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
const D = (s: string) => new Date(`${s}T00:00:00Z`);

export async function loadReports(c: Ctx, prev: PrevQuarter) {
  if ((await count(c.db, "select count(*) n from board_reports")) > 0) return;
  const boards = (await c.db.query(`select type, to_char(scheduled_at at time zone 'Europe/London','YYYY-MM-DD"T"HH24:MI:SS') scheduled_at
    from meetings where type in ('board_monthly','board_quarterly')`)).rows as { type: string; scheduled_at: string }[];
  const actions = await actionHistory(c);
  const issues = (await c.db.query(`select title, priority, escalated, metric_id, to_char(created_at at time zone 'Europe/London','YYYY-MM-DD') raised,
    to_char(resolved_at at time zone 'Europe/London','YYYY-MM-DD') resolved from issues`)).rows as { title: string; priority: string; escalated: boolean; metric_id: string | null; raised: string; resolved: string | null }[];
  const orgActions = (await c.db.query("select title, to_char(target_date,'YYYY-MM-DD') target_date, status from org_actions order by priority, target_date")).rows as { title: string; target_date: string | null; status: string }[];
  const openSeats = await count(c.db, "select count(*) n from crew_members where is_open_seat");
  const targets = (await c.db.query("select stage, count(*)::int n from ma_targets group by stage order by n desc")).rows as { stage: string; n: number }[];
  const cfoUser = c.user("cfo"), ceoUser = c.user("ceo");
  const thisMonth = monthStart(c.today);
  const firstMonth = monthStart(prev.start);

  const val = (key: string, period: string) => {
    const m = c.metric(key);
    const v = c.values.find((x) => x.metric_id === m.id && x.period_start === period);
    return { m, value: v?.value ?? null, target: v?.target ?? m.target_value };
  };
  const show = (key: string, period: string) => {
    const { m, value } = val(key, period);
    return value === null ? "not reported" : formatMetric(value, m.unit, { decimals: m.decimals, currency: c.company.currency });
  };
  const pct = (a: number | null, b: number | null) => (a === null || !b ? "" : ` (${a >= b ? "+" : "−"}${Math.abs(((a - b) / b) * 100).toFixed(1)}%)`);
  const sum = (key: string, months: string[]) => {
    const xs = months.map((p) => val(key, p));
    if (xs.some((x) => x.value === null)) return { value: null, target: null };
    return { value: xs.reduce((s, x) => s + (x.value ?? 0), 0), target: xs.reduce((s, x) => s + (x.target ?? 0), 0) };
  };
  const months = (start: string, n: number) => Array.from({ length: n }, (_, i) => addMonthsIso(start, i));

  const headline = (period: string, n = 1) => {
    const ms = months(period, n);
    const r = sum("revenue", ms), e = sum("ebitda", ms);
    if (r.value === null) return "Revenue and EBITDA not yet reported for the period.";
    return `Revenue ${money(r.value)} against a budget of ${money(r.target)}${pct(r.value, r.target)}; EBITDA ${money(e.value)} against ${money(e.target)}${pct(e.value, e.target)}.`;
  };
  const exceptions = (period: string, on: string) => {
    const views = viewsAsOf(c, on).filter((v) => v.metric.in_weekly_scorecard);
    const lines: string[] = [];
    for (const v of views) {
      const p = v.points.find((x) => x.period === period);
      if (!p || p.value === null || p.status !== "off_track") continue;
      const issue = issues.find((i) => i.metric_id === v.metric.id && i.raised < on && (!i.resolved || i.resolved >= on));
      const fix = actions.filter((a) => openOn(a, on) && (a.metric_id === v.metric.id || a.issue_metric_id === v.metric.id))[0];
      lines.push(`• ${v.metric.name}: ${show(v.metric.key, period)} against ${formatMetric(p.target, v.metric.unit, { decimals: v.metric.decimals, currency: c.company.currency })}. ${fix ? `Action: ${fix.title} (${c.name(fix.owner_id)}).` : issue ? `Issue open: ${issue.title}; next action to be agreed.` : "No corrective action agreed yet."}`);
    }
    return lines.length ? lines.join("\n") : "No KPI off track for the month.";
  };
  const trend = (period: string) => {
    const ms = months(addMonthsIso(period, -2), 3);
    const label = `${shortMonth(ms[0])}–${shortMonth(ms[2])}`;
    return ["revenue", "enquiries", "enquiry_to_signed", "cost_per_enquiry", "stage1_sales"]
      .map((k) => `• ${c.metric(k).name}: ${ms.map((p) => show(k, p)).join(" → ")} (${label})`).join("\n");
  };
  const raisedIn = (period: string) => {
    const end = addMonthsIso(period, 1);
    const xs = issues.filter((i) => i.raised >= period && i.raised < end);
    return xs.length ? `Raised at the Weekly ELT during the month:\n${xs.map((i) => `• ${i.title}`).join("\n")}` : "No new material issues during the month.";
  };
  const escalatedOn = (on: string) => issues.filter((i) => i.escalated && i.raised < on && (!i.resolved || i.resolved >= on));
  const decisionsFor = (on: string) => {
    const xs = escalatedOn(on);
    if (!xs.length) return "No decisions required this month.";
    return xs.map((i) => /tv/i.test(i.title) ? "• Regional TV: decide whether to continue, reduce or stop the extension (paper from the CFO)." : `• Note and support the escalation: ${i.title}.`).join("\n");
  };
  const CASH = "Cash is not yet connected to Omni OS. Closing cash, headroom and covenant tests are in the CFO's management accounts pack.";
  const PEOPLE = () => {
    const open = orgActions.filter((o) => o.status !== "closed").map((o) => o.title);
    return `No serious employment issues to report. Cyber and health and safety: nil return.${open.length ? `\nAgreed organisational actions in progress:\n${open.map((t) => `• ${t}`).join("\n")}` : ""}`;
  };

  const content = (kind: ReportKind, period: string, on: string): Record<string, string> => {
    if (kind === "flash") {
      return {
        headline: `${headline(period)} ${show("enquiries", period)} enquiries; enquiry → signed ${show("enquiry_to_signed", period)}; ${show("stage1_sales", period)} Stage 1 sales; order intake ${show("order_intake", period)}.`,
        cash: CASH,
        exceptions: exceptions(period, on),
      };
    }
    if (kind === "monthly_board") {
      const fyStart = `${period.slice(0, 4)}-${String(c.company.fyStartMonth).padStart(2, "0")}-01` <= period ? `${period.slice(0, 4)}-${String(c.company.fyStartMonth).padStart(2, "0")}-01` : `${+period.slice(0, 4) - 1}-${String(c.company.fyStartMonth).padStart(2, "0")}-01`;
      const ytdMonths: string[] = [];
      for (let m = fyStart; m <= period; m = addMonthsIso(m, 1)) ytdMonths.push(m);
      const ytd = sum("revenue", ytdMonths);
      return {
        financials: `${monthName(period)}: ${headline(period)}${ytd.value !== null ? ` Year to date revenue ${money(ytd.value)} against ${money(ytd.target)}${pct(ytd.value, ytd.target)}.` : ""} Opex at ${show("opex_vs_budget", period)} of budget.`,
        trends: trend(period),
        cash: CASH,
        people_risks: PEOPLE(),
        changes: raisedIn(period),
        decisions: decisionsFor(on),
      };
    }
    const inPrev = period >= prev.start && period <= prev.end;
    return {
      strategy: inPrev ? `North Star confirmed at the quarterly offsite. ${prev.summary[0].toUpperCase()}${prev.summary.slice(1)}. Conversion and lead cost are the largest gaps to the Flight Plan.` : "North Star unchanged. Progress against the Flight Plan is reviewed at the quarterly offsite.",
      budget: `${headline(period, 3)} The outlook for the rest of the year is below budget while conversion and lead cost recover.`,
      capital: "Investment priorities: client portal phase 1 and new case management, and AI records summarisation. No other material capital expenditure proposed.",
      mna: targets.length ? `${targets.reduce((s, t) => s + t.n, 0)} simulated adjacent-advocacy targets in the pipeline (${targets.map((t) => `${t.n} ${t.stage.replace(/_/g, " ")}`).join(", ")}). None is beyond initial discussion; any approach comes to the Board first.` : "No acquisition activity in the quarter.",
      risk: "• Lead cost and conversion below plan\n• DST booking delays in two ICB areas and the related complaints\n• Dependency on the CRM supplier for the client portal\n• Marketing spend committed outside the budget",
      leadership: PEOPLE(),
      decisions: inPrev ? "Approve the priorities for the next 90 days agreed at the offsite." : "No decisions required.",
    };
  };

  const plan: Array<{ kind: ReportKind; period: string }> = [];
  for (let back = 4; back >= 1; back--) {
    const m = addMonthsIso(thisMonth, -back);
    if (m < firstMonth) continue;
    plan.push({ kind: "flash", period: m }, { kind: "monthly_board", period: m });
  }
  for (let q = prev.start; addMonthsIso(q, 3) <= thisMonth; q = addMonthsIso(q, 3)) plan.push({ kind: "quarterly_board", period: q });

  let published = 0;
  for (const { kind, period } of plan) {
    const due = reportDue(kind, period, boards);
    const lateFlash = kind === "flash" && period === addMonthsIso(thisMonth, -2);
    const periodEnd = addDays(addMonthsIso(period, kind === "quarterly_board" ? 3 : 1), -1);
    if (due < c.today) {
      let on = lateFlash ? iso(workingDaysAfter(D(due), 1)) : iso(workingDaysBefore(D(due), 1));
      if (on <= periodEnd) on = addDays(periodEnd, 1);
      if (on >= c.today) on = addDays(c.today, -1);
      const views = viewsAsOf(c, on);
      const quarterPriorities = period < c.activeQuarter.start_date ? (period >= prev.start ? prev.priorities : []) : c.activePriorities;
      const input: ReportInput = {
        currency: c.company.currency,
        metrics: views,
        priorities: quarterPriorities.map((q) => ({ id: q.id, title: q.title, status: q.status, outcome: q.outcome, owner_id: q.owner_id })),
        ownerName: (id) => c.name(id),
        orgActions,
        openSeats,
        escalatedIssues: escalatedOn(on).map((i) => ({ title: i.title, priority: i.priority })),
      };
      await ins(c.db, "board_reports", {
        kind, period_start: period, status: "published", content: content(kind, period, on), snapshot: buildReportFigures(input, kind, period),
        published_at: at(on, "16:30"), published_by: kind === "quarterly_board" ? ceoUser : cfoUser,
        created_at: at([addDays(on, -4), addDays(periodEnd, 1)].sort()[1], "10:00"), updated_at: at(on, "16:30"),
      });
      published++;
    } else if (periodEnd < c.today) {
      // In preparation: the first section drafted
      const all = content(kind, period, c.today);
      const first = Object.keys(all)[0];
      await ins(c.db, "board_reports", { kind, period_start: period, status: "draft", content: { [first]: all[first] }, created_at: at(addDays(c.today, -1), "11:00") });
    }
  }
  c.log(`reports: ${published} published`);
}
