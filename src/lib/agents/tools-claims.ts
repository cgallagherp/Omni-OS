// Read tools for the claims-services revenue engine (lead generation, conversion, delivery and
// client outcomes). Like every tool they are deterministic code over governed data: each figure
// comes from a metric function (metrics/claims, metrics/calls, agents/claims-analysis), outputs
// carry pounds with pence precision, rates in percent, and the n behind every rate. A group
// smaller than minSample shows a null rate marked "too few". Nothing here is broken down by
// individual: results are by channel, campaign, landing page, script step, call type, team,
// stage, waiting reason and ICB region.
import { z } from "zod";
import type { Tool, ToolResult } from "./tools";
import {
  attachCompare, complaintsCompare, funnelCompare, funnelMonths, leadChannels, overdueConcentration, pageAnalysis, pct, scriptDrift, scriptFor,
  stageOutcomes, stageTurnaround, windows,
} from "./claims-analysis";
import { addMonthsIso as addM, daysBetween, followOnRate, monthOf, stagePipeline, utilisation, type StageRow } from "../metrics/claims";
import { durationBand, groupConversion, objectionPatterns, scriptAdherence, stepPairs, twoProportionP, type LabelledCall } from "../metrics/calls";
import { enquiriesAsOf, stagesAsOf } from "../metrics/claims-kpis";

const gbp = (p: number | null | undefined) => (p === null || p === undefined ? null : Math.round(p) / 100);
const GA4 = { system: "ga4", table: "web_analytics_daily" };
const ADS = { system: "google_ads", table: "marketing_spend_monthly" };
const CRM = { system: "zoho_crm", table: "enquiries" };
const CASES = [{ system: "zoho_crm", table: "cases" }, { system: "zoho_crm", table: "case_stages" }];
const CALLS = [{ system: "telephony", table: "calls" }, { system: "telephony", table: "call_transcripts" }, { system: "omni_os", table: "call_assessments" }, { system: "omni_os", table: "call_scripts" }];
const TOO_FEW = "too few";
const tooFew = <T extends { n: number }>(r: T, min: number) => (r.n < min ? { ...r, note: TOO_FEW } : r);

function tool<I extends z.ZodType>(t: Tool<I>): Tool<I> { return t; }
const noEngine: ToolResult = { output: { error: "this company has no claims revenue engine configured" }, sources: [] };

export const CLAIMS_TOOLS: Tool[] = [
  // ---- lead generation ---------------------------------------------------------------------------
  tool({
    name: "lead_channels",
    description: "Lead generation by channel: GA4 sessions and enquiry-form rate, CRM enquiries and lead quality, media spend and cost per enquiry, recent months against the months before, with a deterministic diagnosis (traffic fell, on-site conversion fell, spend rose without more enquiries, stable). With a channel, also CRM enquiries by campaign. Amounts in £.",
    domains: ["marketing"],
    input: z.object({ months: z.number().int().min(1).max(6).default(2), priorMonths: z.number().int().min(1).max(12).default(3), channel: z.string().optional() }),
    run({ b }, { months, priorMonths, channel }) {
      if (!b.claims.engine) return noEngine;
      const lc = leadChannels(b, months, priorMonths);
      const rows = lc.channels.filter((c) => !channel || c.channel === channel).map((c) => ({
        channel: c.channel, name: c.name, paid: c.paid, diagnosis: c.diagnosis,
        sessionsPerMonth: c.sessionsPerMonth, priorSessionsPerMonth: c.priorSessionsPerMonth, formRatePct: c.formRatePct, priorFormRatePct: c.priorFormRatePct,
        engagedPct: c.engagedPct, priorEngagedPct: c.priorEngagedPct, enquiriesPerMonth: c.enquiriesPerMonth, priorEnquiriesPerMonth: c.priorEnquiriesPerMonth,
        qualifiedPct: c.qualifiedPct, priorQualifiedPct: c.priorQualifiedPct,
        spendPerMonth: gbp(c.spendPerMonthPence), priorSpendPerMonth: gbp(c.priorSpendPerMonthPence), costPerEnquiry: gbp(c.costPerEnquiryPence), priorCostPerEnquiry: gbp(c.priorCostPerEnquiryPence),
        change: c.change,
      }));
      let campaigns: unknown;
      if (channel) {
        const w = lc.window;
        const es = enquiriesAsOf(b).filter((e) => e.channel === channel);
        const keys = [...new Set(es.map((e) => e.campaign ?? "(none)"))];
        const n = (k: string, from: string, to: string) => es.filter((e) => (e.campaign ?? "(none)") === k && monthOf(e.received_at) >= from && monthOf(e.received_at) <= to).length;
        campaigns = keys.map((k) => ({ campaign: k, enquiriesPerMonth: Math.round(n(k, w.from, w.to) / months), priorEnquiriesPerMonth: Math.round(n(k, w.priorFrom, w.priorTo) / priorMonths) }))
          .filter((c) => c.enquiriesPerMonth || c.priorEnquiriesPerMonth).sort((x, y) => y.enquiriesPerMonth - x.enquiriesPerMonth);
      }
      return { output: { window: lc.window, channels: rows, campaigns, note: "Spend is recorded per channel; campaign-level cost is not available, so campaigns are compared on enquiries only." }, sources: [GA4, ADS, CRM] };
    },
  }),
  tool({
    name: "landing_pages",
    description: "Landing pages: sessions, engagement and enquiry-form rate (GA4) and CRM enquiries, recent months against before, with significance and a diagnosis separating traffic from on-site conversion. For one page (or the page with the largest significant fall) also a weekly series that dates the change.",
    domains: ["marketing"],
    input: z.object({ months: z.number().int().min(1).max(6).default(2), priorMonths: z.number().int().min(1).max(12).default(3), channel: z.string().optional(), page: z.string().optional() }),
    async run({ b, db }, { months, priorMonths, channel, page }) {
      if (!b.claims.engine) return noEngine;
      const pa = pageAnalysis(b, months, priorMonths, channel);
      const pages = pa.pages.filter((p) => !page || p.page === page).slice(0, 10);
      const focus = page ?? pages.find((p) => p.diagnosis !== "stable" && p.significant)?.page;
      let weekly: { week: string; sessions: number; forms: number; formRatePct: number | null }[] | undefined;
      let changeWeek: string | null = null;
      if (focus) {
        const { q } = await import("../db");
        const rows = await q<{ week: string; sessions: number; forms: number }>(db,
          `select to_char(date_trunc('week', day), 'YYYY-MM-DD') week, sum(sessions)::int sessions, sum(enquiry_forms)::int forms from web_analytics_daily
            where landing_page = $1 and day <= $2::date and day > $2::date - 154 and ($3::text is null or channel = $3) group by 1 order by 1`, [focus, b.today, channel ?? null]);
        weekly = rows.map((r) => ({ ...r, formRatePct: pct(r.forms, r.sessions) }));
        const f = pa.pages.find((p) => p.page === focus);
        if (f?.formRatePct !== null && f?.priorFormRatePct !== null && f && f.diagnosis !== "stable") {
          const mid = ((f.formRatePct ?? 0) + (f.priorFormRatePct ?? 0)) / 2;
          const full = weekly.filter((w) => daysBetween(w.week, b.today) >= 7);
          const fall = (f.formRatePct ?? 0) < (f.priorFormRatePct ?? 0);
          for (let i = 0; i < full.length; i++) if (full.slice(i).every((w) => w.formRatePct !== null && (fall ? w.formRatePct < mid : w.formRatePct > mid))) { changeWeek = full[i].week; break; }
        }
      }
      return { output: { window: pa.window, channel: pa.channel, pages, focus: focus ?? null, weekly, changeWeek }, sources: [GA4, CRM] };
    },
  }),
  tool({
    name: "enquiry_funnel",
    description: "Enquiry → assessed → qualified → proposal → signed by monthly cohort (with maturity), the latest mature cohort against the three before (with significance and whether lead quality or close rate moved), and the same comparison by channel.",
    domains: ["marketing", "sales"],
    input: z.object({ months: z.number().int().min(3).max(12).default(6), channel: z.string().optional() }),
    run({ b }, { months, channel }) {
      if (!b.claims.engine) return noEngine;
      const min = b.thresholds.minSample;
      const cmp = funnelCompare(b, channel);
      const byChannel = channel ? undefined : b.claims.engine.channels.map((c) => {
        const f = funnelCompare(b, c.key);
        const few = f.latest.enquiries < min || f.prior.enquiries < min;
        return { channel: c.key, enquiries: f.latest.enquiries, signedPct: few ? null : f.latest.signedPct, priorSignedPct: few ? null : f.prior.signedPct, changePts: few ? null : f.changePts, p: few ? null : f.p, ...(few ? { note: TOO_FEW } : {}) };
      });
      return { output: { channel: channel ?? "all", months: funnelMonths(b, months, channel), comparison: cmp, byChannel }, sources: [CRM] };
    },
  }),
  // ---- conversion ------------------------------------------------------------------------------------
  tool({
    name: "script_adherence",
    description: "Coverage of each call-script step by month (from transcripts labelled against the active script), the share of calls covering every required step, and the last two months' coverage by team. No individual advisors.",
    domains: ["sales"],
    input: z.object({ callType: z.string().default("first_call"), months: z.number().int().min(2).max(12).default(6) }),
    run({ b }, { callType, months }) {
      const script = scriptFor(b, callType);
      if (!script) return { output: { error: `no active script for ${callType}` }, sources: [] };
      const ms = Array.from({ length: months }, (_, i) => addM(b.lastMonth, -(months - 1 - i)));
      const calls = b.claims.calls.filter((c) => c.started_at.slice(0, 10) <= b.today);
      const recent = calls.filter((c) => c.call_type === callType && monthOf(c.started_at) >= addM(b.lastMonth, -1) && monthOf(c.started_at) <= b.lastMonth);
      const min = b.thresholds.minSample;
      const teams = [...new Set(recent.map((c) => c.team ?? "unknown"))].sort().map((team) => {
        const r = recent.filter((c) => (c.team ?? "unknown") === team);
        if (r.length < min) return { team, n: r.length, note: TOO_FEW };
        const steps = Object.fromEntries(script.steps.map((s) => [s.key, pct(r.filter((c) => c.labels.steps[s.key] === "covered").length, r.length)]));
        return { team, n: r.length, steps };
      });
      return {
        output: { script: { key: script.key, name: script.name, version: script.version, callType }, steps: script.steps.map((s) => ({ key: s.key, title: s.title, required: s.required })),
          months: scriptAdherence(calls, script, ms), byTeam: teams, unlabelledCalls: b.claims.unlabelledCalls },
        sources: CALLS,
      };
    },
  }),
  tool({
    name: "winning_calls",
    description: "What converted historically against what recent calls do: for each script step, coverage in the baseline (months 5–12 before) vs recent calls, the conversion of baseline calls that covered vs missed it (lift, p-value), and how often converting calls covered it. Steps with significant lift whose coverage fell are listed as drifting.",
    domains: ["sales"],
    input: z.object({ callType: z.string().default("first_call"), recentMonths: z.number().int().min(1).max(6).default(2) }),
    run({ b }, { callType, recentMonths }) {
      const d = scriptDrift(b, callType, recentMonths);
      if (!d) return { output: { error: `no active script for ${callType}` }, sources: [] };
      return { output: { ...d, minSample: b.thresholds.minSample, conversion: `enquiry signed within ${b.claims.engine?.conversionWindowDays ?? 60} days of the call` }, sources: [...CALLS, CRM] };
    },
  }),
  tool({
    name: "call_patterns",
    description: "Call conversion by call type, channel, team or duration band, objections (raised and handled vs not), or the pairs of script steps whose joint coverage converts best. Only calls whose conversion window has closed count; groups below the minimum sample show 'too few'.",
    domains: ["sales"],
    input: z.object({ by: z.enum(["call_type", "channel", "team", "duration_band", "objection", "step_pairs"]), callType: z.string().default("first_call"), months: z.number().int().min(2).max(24).default(12) }),
    run({ b }, { by, callType, months }) {
      const min = b.thresholds.minSample;
      const from = addM(b.lastMonth, -(months - 1));
      const rows = b.claims.calls.filter((c) => c.started_at.slice(0, 10) <= b.today && monthOf(c.started_at) >= from && (by === "call_type" || c.call_type === callType));
      const keyFns: Record<string, (c: LabelledCall) => string | null> = { call_type: (c) => c.call_type, channel: (c) => c.channel, team: (c) => c.team, duration_band: (c) => durationBand(c.duration_s) };
      let groups: unknown;
      if (by === "objection") groups = objectionPatterns(rows, b.claims.engine?.objections ?? [], min);
      else if (by === "step_pairs") { const s = scriptFor(b, callType); groups = s ? stepPairs(rows, s, min) : []; }
      else groups = groupConversion(rows, keyFns[by], min).map((g) => (g.convertedPct === null ? { ...g, note: TOO_FEW } : g));
      return { output: { by, callType: by === "call_type" ? "all" : callType, from, to: b.lastMonth, minSample: min, groups }, sources: [...CALLS, CRM] };
    },
  }),
  tool({
    name: "upsell_rates",
    description: "Stage 1 → advocacy attach by monthly sales cohort (advocacy bought within the window), the last three mature cohorts against the six before, by channel and by whether the first call covered each script step; and the share of ineligible DST decisions that went on to a Stage 2 appeal.",
    domains: ["sales"],
    input: z.object({ withinDays: z.number().int().min(14).max(120).default(45) }),
    run({ b }, { withinDays }) {
      if (!b.claims.engine) return noEngine;
      const min = b.thresholds.minSample;
      const a = attachCompare(b, "stage1_report", "advocacy", withinDays);
      const st = stagesAsOf(b);
      const caseEnq = new Map(b.claims.cases.map((c) => [c.id, c.enquiry_id]));
      const enqChannel = new Map(b.claims.enquiries.map((e) => [e.id, e.channel]));
      const took = (s: StageRow) => st.some((x) => x.case_id === s.case_id && x.stage === "advocacy" && daysBetween(s.sold_at, x.sold_at) <= withinDays);
      const cohort = (from: string, to: string) => st.filter((s) => s.stage === "stage1_report" && monthOf(s.sold_at) >= from && monthOf(s.sold_at) <= to);
      const rec = cohort(a.recentFrom, a.recentTo), pri = cohort(a.priorFrom, a.priorTo);
      const byChannel = b.claims.engine.channels.map((c) => {
        const r = rec.filter((s) => enqChannel.get(caseEnq.get(s.case_id) ?? "") === c.key), p = pri.filter((s) => enqChannel.get(caseEnq.get(s.case_id) ?? "") === c.key);
        const few = r.length < min || p.length < min;
        return { channel: c.key, n: r.length, attachPct: few ? null : pct(r.filter(took).length, r.length), priorAttachPct: few ? null : pct(p.filter(took).length, p.length), ...(few ? { note: TOO_FEW } : {}) };
      });
      // the first call's script coverage, for the recent cohort's enquiries
      const script = scriptFor(b, "first_call");
      const callOf = new Map<string, LabelledCall>();
      for (const c of b.claims.calls) if (c.call_type === "first_call" && c.enquiry_id && !callOf.has(c.enquiry_id)) callOf.set(c.enquiry_id, c);
      const withCall = rec.map((s) => ({ s, call: callOf.get(caseEnq.get(s.case_id) ?? "") })).filter((x) => x.call);
      const byFirstCallStep = script?.steps.map((step) => {
        const yes = withCall.filter((x) => x.call!.labels.steps[step.key] === "covered"), no = withCall.filter((x) => x.call!.labels.steps[step.key] !== "covered");
        const few = yes.length < min || no.length < min;
        const ty = yes.filter((x) => took(x.s)).length, tn = no.filter((x) => took(x.s)).length;
        const p = few ? null : twoProportionP(ty, yes.length, tn, no.length);
        return { step: step.key, coveredN: yes.length, attachWhenCoveredPct: few ? null : pct(ty, yes.length), missedN: no.length, attachWhenMissedPct: few ? null : pct(tn, no.length), p, significant: p !== null && p < 0.05, ...(few ? { note: TOO_FEW } : {}) };
      }) ?? [];
      const w = windows(b, 3, 6);
      const appealNow = followOnRate(st, "advocacy", "ineligible", "stage2_appeal", w.from, w.to), appealBefore = followOnRate(st, "advocacy", "ineligible", "stage2_appeal", w.priorFrom, w.priorTo);
      return {
        output: { attach: a, byChannel, byFirstCallStep, labelledFirstCalls: withCall.length,
          appealFollowOn: { recent: tooFew(appealNow, min), prior: tooFew(appealBefore, min), from: w.from, to: w.to, priorFrom: w.priorFrom, priorTo: w.priorTo } },
        sources: [...CASES, CRM, ...CALLS],
      };
    },
  }),
  // ---- delivery --------------------------------------------------------------------------------------
  tool({
    name: "case_pipeline",
    description: "Every paid stage: open, past target, share past target, what open stages are waiting on, awaiting decision, last month's submissions, median days to submit and success; plus the ICB regions where past-target stages concentrate.",
    domains: ["delivery"],
    input: z.object({}),
    run({ b }) {
      if (!b.claims.engine) return noEngine;
      const pipe = stagePipeline(stagesAsOf(b), b.claims.engine.stages, b.today, b.lastMonth, b.lastMonth);
      const conc = overdueConcentration(b);
      const open = pipe.reduce((n, s) => n + s.open, 0), overdue = pipe.reduce((n, s) => n + s.overdue, 0);
      return {
        output: { today: b.today, month: b.lastMonth, totals: { open, overdue, overduePct: pct(overdue, open) },
          stages: pipe.map((s) => { const c = conc.find((x) => x.stage === s.stage)!; return { ...s, concentratedRegions: c.concentratedRegions, concentratedOverdue: c.concentratedOverdue, overdueWaiting: c.overdueWaiting }; }) },
        sources: CASES,
      };
    },
  }),
  tool({
    name: "stage_waits",
    description: "Open stages of one stage type grouped by ICB region or by what they are waiting on: open, past target, share past target against the rest (with significance), median days open and how many fall past target within 30 days; by region also the median days from sale to submission (e.g. DST held) recently against before.",
    domains: ["delivery", "clients"],
    input: z.object({ stage: z.string(), by: z.enum(["region", "waiting_on"]).default("region"), recentMonths: z.number().int().min(1).max(6).default(3), priorMonths: z.number().int().min(1).max(12).default(6) }),
    run({ b }, { stage, by, recentMonths, priorMonths }) {
      const s = overdueConcentration(b).find((x) => x.stage === stage);
      if (!s) return { output: { error: `unknown stage ${stage}` }, sources: [] };
      const groups = (by === "region" ? s.byRegion : s.byWaiting).slice(0, 15);
      const turnaround = by === "region" ? stageTurnaround(b, stage, recentMonths, priorMonths) : undefined;
      return {
        output: { stage, name: s.name, targetDays: s.targetDays, by, open: s.open, overdue: s.overdue, overduePct: s.overduePct, concentratedRegions: s.concentratedRegions, concentratedOverdue: s.concentratedOverdue, overdueWaiting: s.overdueWaiting, groups,
          turnaround: turnaround ? { window: turnaround.window, all: turnaround.all, regions: turnaround.regions.slice(0, 12) } : undefined },
        sources: CASES,
      };
    },
  }),
  tool({
    name: "team_capacity",
    description: "Aggregated team capacity by month: FTE, utilisation (productive / available hours) and open roles. Team level only; no individual data.",
    domains: ["delivery", "people"],
    input: z.object({ months: z.number().int().min(1).max(12).default(6) }),
    run({ b }, { months }) {
      const ms = Array.from({ length: months }, (_, i) => addM(b.lastMonth, -(months - 1 - i)));
      const teams = [...new Set(b.claims.capacity.map((c) => c.team))].sort();
      return {
        output: { months: ms, teams: teams.map((team) => ({ team, months: ms.map((m) => ({ month: m, ...(utilisation(b.claims.capacity, m).find((u) => u.team === team) ?? { fte: null, utilisationPct: null }), openRoles: b.headcount.find((h) => h.month === m && h.department === team)?.open_roles ?? null })) })) },
        sources: [{ system: "finance", table: "capacity_monthly" }, { system: "finance", table: "headcount_monthly" }],
      };
    },
  }),
  // ---- client outcomes -------------------------------------------------------------------------------
  tool({
    name: "client_outcomes",
    description: "Decisions by stage in the recent months against before: success rate (eligible, partial or refund), decisions, withdrawals, with significance. Rates below the minimum sample show null.",
    domains: ["clients"],
    input: z.object({ months: z.number().int().min(1).max(6).default(3), priorMonths: z.number().int().min(1).max(12).default(6) }),
    run({ b }, { months, priorMonths }) {
      if (!b.claims.engine) return noEngine;
      return { output: { window: windows(b, months, priorMonths), minSample: b.thresholds.minSample, stages: stageOutcomes(b, months, priorMonths) }, sources: CASES };
    },
  }),
  tool({
    name: "complaints_analysis",
    description: "Complaints per 100 active cases by month; the recent months pooled against before (ratio, significance); by category; how many were on cases with a stage open beyond 75% of its target at the time (delay-linked) and in which ICB regions.",
    domains: ["clients"],
    input: z.object({ months: z.number().int().min(1).max(6).default(2), priorMonths: z.number().int().min(2).max(12).default(6) }),
    run({ b }, { months, priorMonths }) {
      if (!b.claims.engine) return noEngine;
      return { output: { ...complaintsCompare(b, months, priorMonths), ratesPerActiveCases: 100, delayLinkedAtPctOfTarget: 75 }, sources: [{ system: "zoho_crm", table: "complaints" }, ...CASES] };
    },
  }),
];
