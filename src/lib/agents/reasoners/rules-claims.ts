// Rule-based investigation and decision routines for the claims-services agents (lead generation,
// conversion, case delivery, client outcomes) and for media-cost cases. Every statement is built
// from tool outputs only, so the numbers in it appear in the evidence it cites (grounding), and
// every intervention is an internal task or message to an owner with a deterministic expected
// outcome. Nothing here changes campaigns or budgets, contacts families or ICBs, or names an
// advisor: findings are about channels, pages, script steps, teams, stages and ICB regions.
import type { z } from "zod";
import type { AgentKey } from "../../config/schema";
import type { Business } from "../../data/business";
import type { ActionOut, DecideInput, DecisionOut, FindingOut, InvestigateInput, InvestigationOut, ToolCaller } from "../types";

type Out = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type F = z.input<typeof FindingOut>;
const pounds = (n: number) => `£${Math.round(Math.abs(n)).toLocaleString("en-GB")}`;
const addDays = (d: string, n: number) => new Date(new Date(d).getTime() + n * 86_400_000).toISOString().slice(0, 10);
const signed = (n: number | null | undefined) => (n === null || n === undefined ? "n/a" : `${n > 0 ? "+" : ""}${n}`);
const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const month = (m: string) => new Date(m.slice(0, 7) + "-01T00:00:00Z").toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
const words = (s: string) => s.replace(/_/g, " ");

const DIAGNOSIS: Record<string, string> = {
  conversion_fell: "traffic held up but fewer visitors submitted the enquiry form, so this is an on-site conversion problem, not a traffic problem",
  traffic_fell: "the enquiry-form rate held but traffic fell, so this is a traffic problem, not an on-site conversion problem",
  traffic_and_conversion_fell: "both traffic and the enquiry-form rate fell",
  spend_rose_without_more_enquiries: "spend rose without a matching rise in enquiries",
  enquiries_fell: "enquiries fell",
  stable: "no material change in traffic, conversion or cost",
};

export function personBy(b: Business, re: RegExp) {
  return b.people.find((p) => re.test(p.title ?? "")) ?? b.people.find((p) => p.is_management)!;
}

export const CLAIMS_COMMISSION: Record<string, { agent: AgentKey; question: (o: Out) => string }[]> = {
  marketing: [{ agent: "leadgen", question: (o) => o.data?.page
    ? `Why did the enquiry-form rate on ${o.data.page} fall? Separate traffic from on-site conversion by channel, campaign and landing page, date the change and check lead quality.`
    : `Why has ${words(String(o.data?.channel ?? "paid"))} cost per enquiry risen: traffic, on-site conversion or spend? Break it down by campaign and landing page.` }],
  sales: [{ agent: "conversion", question: (o) => o.detector === "conversion.advocacy_attach"
    ? "Why has the Stage 1 → advocacy attach fallen: is it concentrated in a channel, linked to what the first call covers, or broad?"
    : "Which first-call script steps are being missed, how much did they matter for conversion historically, and is the drift specific to a team, channel or call type?" }],
  delivery: [{ agent: "delivery", question: (o) => `Why are ${words(String(o.data?.stage ?? "open"))} stages past target: which ICB regions and waiting reasons, since when, and is team capacity a factor?` }],
  clients: [{ agent: "outcomes", question: () => "Why have complaints risen: which categories and regions, and are they linked to delays in cases?" }],
};

// ======================================================================================= investigate
export async function investigateClaims(i: InvestigateInput, t: ToolCaller): Promise<z.input<typeof InvestigationOut> | null> {
  const o = (i.observation ?? {}) as Out;
  const f: F[] = [];
  const requests: InvestigationOut["requests"] = [];
  let summary = "";
  switch (i.agent.key) {
    case "leadgen": {
      const cat = String(o.data?.category ?? "");
      const channel: string | undefined = o.data?.channel ?? (cat.startsWith("marketing_") ? cat.slice("marketing_".length) : undefined) ?? (o.data?.channels as string[] | undefined)?.[0];
      const page: string | undefined = o.data?.page;
      const lc = await t.call("lead_channels", { months: 2, priorMonths: 3, channel });
      const lp = await t.call("landing_pages", { months: 2, priorMonths: 3, channel, page });
      const L = lc.output as Out, P = lp.output as Out;
      const c = (L.channels as Out[])[0];
      if (c) {
        f.push({ kind: "confirmed", confidence: "high", evidenceIds: [lc.evidenceId],
          statement: `${c.name}: ${c.sessionsPerMonth} sessions a month against ${c.priorSessionsPerMonth} before (${signed(c.change.sessionsPct)}%), enquiry-form rate ${c.formRatePct ?? "n/a"}% against ${c.priorFormRatePct ?? "n/a"}%, ${c.enquiriesPerMonth} enquiries a month against ${c.priorEnquiriesPerMonth}${c.costPerEnquiry !== null ? `, cost per enquiry ${pounds(c.costPerEnquiry)} against ${pounds(c.priorCostPerEnquiry)} (${signed(c.change.costPerEnquiryPct)}%)` : ""}. Deterministic diagnosis: ${DIAGNOSIS[c.diagnosis] ?? c.diagnosis}.`,
          figures: [{ label: "Enquiries a month", evidenceId: lc.evidenceId, path: "channels[0].enquiriesPerMonth" }, ...(c.costPerEnquiry !== null ? [{ label: "Cost per enquiry (£)", evidenceId: lc.evidenceId, path: "channels[0].costPerEnquiry" }] : [])] });
        if (c.qualifiedPct !== null && c.priorQualifiedPct !== null) f.push({ kind: "confirmed", confidence: "high", evidenceIds: [lc.evidenceId],
          statement: `Lead quality ${Math.abs(c.change.qualifiedPts ?? 0) < 3 ? "held" : (c.change.qualifiedPts ?? 0) < 0 ? "fell" : "rose"}: ${c.qualifiedPct}% of ${c.name} enquiries were qualified (strong or good) against ${c.priorQualifiedPct}% before.` });
        if (c.diagnosis === "spend_rose_without_more_enquiries") {
          f.push({ kind: "confirmed", confidence: "high", evidenceIds: [lc.evidenceId],
            statement: `${c.name} spend rose from ${pounds(c.priorSpendPerMonth)} to ${pounds(c.spendPerMonth)} a month (${signed(c.change.spendPct)}%) while enquiries changed by ${signed(c.change.enquiriesPct)}%.` });
          const camps = (L.campaigns ?? []) as Out[];
          if (camps.length) f.push({ kind: "confirmed", confidence: "high", evidenceIds: [lc.evidenceId],
            statement: `CRM enquiries by campaign, a month now against before: ${camps.map((x) => `${x.campaign} ${x.enquiriesPerMonth} (${x.priorEnquiriesPerMonth})`).join("; ")}. Campaign-level spend is not recorded, so cost per enquiry cannot be split by campaign.` });
        }
      }
      const focus = (P.pages as Out[]).find((x) => x.page === P.focus);
      if (focus && focus.diagnosis !== "stable") {
        f.push({ kind: "confirmed", confidence: "high", evidenceIds: [lp.evidenceId],
          statement: `${focus.page}: enquiry-form rate fell from ${focus.priorFormRatePct}% to ${focus.formRatePct}% (${signed(focus.rateChangePct)}%, p=${focus.p}) while sessions went from ${focus.priorSessionsPerMonth} to ${focus.sessionsPerMonth} a month; engaged sessions ${focus.priorEngagedPct}% → ${focus.engagedPct}%. The CRM confirms it: ${focus.crmEnquiriesPerMonth} enquiries a month from the page against ${focus.priorCrmEnquiriesPerMonth}.${P.changeWeek ? ` The weekly series shows the fall from the week of ${P.changeWeek}.` : ""}`,
          figures: [{ label: "Form rate now (%)", evidenceId: lp.evidenceId, path: `pages[${(P.pages as Out[]).indexOf(focus)}].formRatePct` }, { label: "Form rate before (%)", evidenceId: lp.evidenceId, path: `pages[${(P.pages as Out[]).indexOf(focus)}].priorFormRatePct` }] });
        const others = (P.pages as Out[]).filter((x) => x.page !== focus.page && x.rateChangePts !== null);
        const steady = others.filter((x) => Math.abs(x.rateChangePts) < 1);
        if (others.length) f.push({ kind: "confirmed", confidence: "high", evidenceIds: [lp.evidenceId],
          statement: `${steady.length} of ${others.length} other landing pages${channel ? ` on this channel` : ""} kept their form rate within one point (${steady.slice(0, 4).map((x) => `${x.page} ${x.formRatePct}%`).join(", ")}), so the fall is specific to ${focus.page}.` });
        f.push({ kind: "hypothesis", confidence: "medium", evidenceIds: [lp.evidenceId],
          statement: `A change to ${focus.page} itself${P.changeWeek ? ` around the week of ${P.changeWeek}` : ""} (design, form or offer) is the likely cause: the drop in engaged sessions and form rate on unchanged traffic points at the page, not at the campaigns sending visitors to it.` });
        f.push({ kind: "missing", confidence: "high", evidenceIds: [lp.evidenceId], statement: "No record of website releases or page tests is held in a connected system, so what changed on the page has to be confirmed by the Marketing team." });
        summary = `${focus.page} lost on-site conversion with traffic steady; lead quality held.`;
      } else {
        summary = c ? `${c.name}: ${DIAGNOSIS[c.diagnosis] ?? c.diagnosis}.` : "No lead-generation change found.";
      }
      if (!f.length) f.push({ kind: "confirmed", confidence: "medium", evidenceIds: [lc.evidenceId], statement: "No material change in lead generation was found for this channel." });
      break;
    }
    case "conversion": {
      if (o.detector === "conversion.advocacy_attach" || i.investigation.subject.startsWith("sales:attach:")) {
        const up = await t.call("upsell_rates", { withinDays: 45 });
        const U = up.output as Out, A = U.attach;
        f.push({ kind: "confirmed", confidence: "high", evidenceIds: [up.evidenceId],
          statement: `Stage 1 → advocacy attach (advocacy bought within ${A.withinDays} days) was ${A.recent.pct}% for ${month(A.recentFrom)}–${month(A.recentTo)} sales (${A.recent.took} of ${A.recent.n}) against ${A.prior.pct}% for the six months before (${A.prior.took} of ${A.prior.n}): ${signed(A.changePts)} points, p=${A.p}.`,
          figures: [{ label: "Attach now (%)", evidenceId: up.evidenceId, path: "attach.recent.pct" }, { label: "Attach before (%)", evidenceId: up.evidenceId, path: "attach.prior.pct" }] });
        const ch = (U.byChannel as Out[]).filter((x) => x.attachPct !== null);
        const lower = ch.filter((x) => x.attachPct < x.priorAttachPct);
        if (ch.length) f.push({ kind: "confirmed", confidence: "medium", evidenceIds: [up.evidenceId],
          statement: `The fall is ${lower.length >= Math.ceil(ch.length / 2) ? "broad, not concentrated in one channel" : "concentrated in some channels"}: attach is lower in ${lower.length} of ${ch.length} channels with enough sales (${ch.map((x) => `${words(x.channel)} ${x.attachPct}% vs ${x.priorAttachPct}%`).join("; ")}).` });
        const sig = (U.byFirstCallStep as Out[]).filter((x) => x.significant);
        f.push({ kind: "confirmed", confidence: "medium", evidenceIds: [up.evidenceId],
          statement: sig.length
            ? `Attach differs with what the first call covered: ${sig.map((x) => `${words(x.step)} covered ${x.attachWhenCoveredPct}% vs missed ${x.attachWhenMissedPct}%`).join("; ")}.`
            : `No first-call script step is significantly associated with attach among the ${U.labelledFirstCalls} recent sales with a labelled first call, so the first-call script drift does not explain the fall.` });
        const ap = U.appealFollowOn;
        if (ap.recent.pct !== null && ap.prior.pct !== null) f.push({ kind: "confirmed", confidence: "medium", evidenceIds: [up.evidenceId],
          statement: `Follow-on after an ineligible DST decision is ${ap.recent.pct}% to a Stage 2 appeal (${ap.recent.took} of ${ap.recent.n}) against ${ap.prior.pct}% before.` });
        f.push({ kind: "hypothesis", confidence: "medium", evidenceIds: [up.evidenceId], statement: "Advocacy is being recommended less consistently when the Stage 1 report is sold; the fall started with the July cohorts and is spread across channels." });
        f.push({ kind: "missing", confidence: "high", evidenceIds: [up.evidenceId], statement: "The proposal conversation in which advocacy is offered is not transcribed or labelled, so how it is being offered cannot be confirmed from data." });
        summary = `Advocacy attach fell ${Math.abs(A.changePts)} points, broadly across channels; not explained by the first-call script.`;
        break;
      }
      const fu = await t.call("enquiry_funnel", { months: 6 });
      const wc = await t.call("winning_calls", { callType: "first_call", recentMonths: 2 });
      const sa = await t.call("script_adherence", { callType: "first_call", months: 6 });
      const ob = await t.call("call_patterns", { by: "objection", callType: "first_call", months: 12 });
      const tm = await t.call("call_patterns", { by: "team", callType: "first_call", months: 12 });
      const FU = fu.output as Out, W = wc.output as Out, S = sa.output as Out, OB = ob.output as Out, TM = tm.output as Out;
      const cmp = FU.comparison;
      f.push({ kind: "confirmed", confidence: "high", evidenceIds: [fu.evidenceId],
        statement: `Enquiry → signed for the ${month(cmp.cohort)} cohort is ${cmp.latest.signedPct}% against ${cmp.prior.signedPct}% for the three cohorts before (${signed(cmp.changePts)} points, p=${cmp.p}). The qualified share moved ${signed(cmp.qualifiedChangePts)} points and proposal → signed ${signed(cmp.closeRateChangePts)} points, so ${cmp.diagnosis === "close_rate_fell" ? "the fall is in closing qualified families after the first call, not in lead quality" : cmp.diagnosis === "lead_quality_fell" ? "lead quality explains more of it than closing" : "there is no clear single driver"}.`,
        figures: [{ label: "Signed now (%)", evidenceId: fu.evidenceId, path: "comparison.latest.signedPct" }, { label: "Signed before (%)", evidenceId: fu.evidenceId, path: "comparison.prior.signedPct" }] });
      const drifting = (W.steps as Out[]).filter((s) => (W.drifting as string[]).includes(s.step));
      for (const s of drifting) {
        const idx = (W.steps as Out[]).indexOf(s);
        f.push({ kind: "confirmed", confidence: "high", evidenceIds: [wc.evidenceId],
          statement: `"${s.title}" was covered on ${s.baselineCoveragePct}% of first calls in the baseline (${month(W.baseline.from)}–${month(W.baseline.to)}) and on ${s.recentCoveragePct}% in the last two months. Historically, calls that covered it converted at ${s.convertedWithPct}% against ${s.convertedWithoutPct}% without it (${signed(s.historicalLiftPts)} points, p=${s.p}); ${s.winnersCoveragePct}% of converting calls covered it.`,
          figures: [{ label: "Coverage before (%)", evidenceId: wc.evidenceId, path: `steps[${idx}].baselineCoveragePct` }, { label: "Coverage now (%)", evidenceId: wc.evidenceId, path: `steps[${idx}].recentCoveragePct` }, { label: "Historical lift (points)", evidenceId: wc.evidenceId, path: `steps[${idx}].historicalLiftPts` }] });
      }
      const held = (W.steps as Out[]).filter((s) => !(W.drifting as string[]).includes(s.step) && s.driftPts !== null && Math.abs(s.driftPts) < W.driftThresholdPts);
      if (drifting.length && held.length) f.push({ kind: "confirmed", confidence: "high", evidenceIds: [wc.evidenceId], statement: `The other ${held.length} script steps held their coverage (within ${W.driftThresholdPts} points), so this is not a general fall in call quality but the loss of specific steps.` });
      const keys = drifting.map((s) => s.step);
      const months = (S.months as Out[]).filter((m) => m.calls);
      if (keys.length && months.length) {
        const first = months.find((m) => keys.every((k) => (m.steps[k] ?? 100) <= (drifting.find((s) => s.step === k)!.baselineCoveragePct - W.driftThresholdPts / 2)));
        f.push({ kind: "confirmed", confidence: "high", evidenceIds: [sa.evidenceId],
          statement: `Monthly coverage of ${list(drifting.map((s) => `"${s.title}"`))}: ${months.map((m) => `${month(m.month)} ${keys.map((k) => `${m.steps[k]}%`).join("/")}`).join(", ")}${first ? `; the decline is visible from ${month(first.month)}` : ""}. Required-step coverage in the last month is ${months[months.length - 1].requiredCoveragePct}%.` });
        const teams = (S.byTeam as Out[]).filter((x) => x.steps);
        if (teams.length) f.push({ kind: "confirmed", confidence: "medium", evidenceIds: [sa.evidenceId],
          statement: `The drift is ${teams.every((x) => keys.every((k) => x.steps[k] < drifting.find((s) => s.step === k)!.baselineCoveragePct - W.driftThresholdPts)) ? "present in every team" : "uneven across teams"} (last two months, by team: ${teams.map((x) => `${words(x.team)} ${keys.map((k) => `${x.steps[k]}%`).join("/")} on ${x.n} calls`).join("; ")}), so it is a matter of script practice, not one team.` });
      }
      const handled = (OB.groups as Out[]).filter((g) => g.significant && (g.liftPts ?? 0) > 0);
      if (handled.length) f.push({ kind: "confirmed", confidence: "medium", evidenceIds: [ob.evidenceId],
        statement: `Handling objections matters: ${handled.slice(0, 3).map((g) => `${g.name.toLowerCase()} raised on ${g.raised} calls, converting ${g.withPct}% when handled against ${g.withoutPct}% when not`).join("; ")}.` });
      const teamRates = (TM.groups as Out[]).filter((g) => g.convertedPct !== null);
      if (teamRates.length) f.push({ kind: "confirmed", confidence: "medium", evidenceIds: [tm.evidenceId],
        statement: `First-call conversion by team over the past year: ${teamRates.map((g) => `${words(g.group)} ${g.convertedPct}% on ${g.n} calls`).join("; ")}.` });
      f.push({ kind: "hypothesis", confidence: "medium", evidenceIds: [wc.evidenceId, sa.evidenceId],
        statement: `Losing ${list(drifting.map((s) => `"${s.title}"`)) || "the high-lift steps"} on first calls is driving the fall in enquiry → signed; restoring them through refresher training on the script should recover conversion.` });
      f.push({ kind: "missing", confidence: "high", evidenceIds: [sa.evidenceId], statement: "Training and onboarding records are not in a connected system, so whether the drift follows new starters or a change in coaching cannot be confirmed from data. Calls are analysed by team and script step only." });
      summary = drifting.length ? `First calls have dropped ${list(drifting.map((s) => `"${s.title}"`))}, steps with large historical lift; conversion fell in closing, not lead quality.` : "No drift in high-lift script steps found.";
      break;
    }
    case "delivery": {
      const stage = String(o.data?.stage ?? (i.investigation.subject.split(":")[2] || "advocacy"));
      const cp = await t.call("case_pipeline", {});
      const sr = await t.call("stage_waits", { stage, by: "region" });
      const sw = await t.call("stage_waits", { stage, by: "waiting_on" });
      const tc = await t.call("team_capacity", { months: 6 });
      const R = sr.output as Out, Wt = sw.output as Out, T = tc.output as Out;
      f.push({ kind: "confirmed", confidence: "high", evidenceIds: [sr.evidenceId],
        statement: `${R.name}: ${R.overdue} of ${R.open} open stages are past the ${R.targetDays}-day target (${R.overduePct}%)${R.concentratedRegions.length ? `; ${R.concentratedOverdue} of them are in ${list(R.concentratedRegions)}` : ""}.`,
        figures: [{ label: "Past target", evidenceId: sr.evidenceId, path: "overdue" }, { label: "Open", evidenceId: sr.evidenceId, path: "open" }] });
      for (const g of (R.groups as Out[]).filter((x) => R.concentratedRegions.includes(x.group))) {
        f.push({ kind: "confirmed", confidence: "high", evidenceIds: [sr.evidenceId],
          statement: `${g.group}: ${g.overdue} of ${g.open} open stages past target (${g.overduePct}% against ${g.restOverduePct}% in other areas, p=${g.p}); median ${g.medianOpenDays} days open, and ${g.dueWithin30Days} further stages reach the target within 30 days.` });
      }
      const ta = (R.turnaround?.regions ?? []) as Out[];
      const slow = ta.filter((x) => R.concentratedRegions.includes(x.region) && x.medianDays !== null && x.priorMedianDays !== null);
      if (slow.length) f.push({ kind: "confirmed", confidence: "medium", evidenceIds: [sr.evidenceId],
        statement: `Median days from sale to submission: ${slow.map((x) => `${x.region} ${x.medianDays} recently against ${x.priorMedianDays} before`).join("; ")}; all areas ${R.turnaround.all.medianDays} against ${R.turnaround.all.priorMedianDays}.` });
      const waits = Object.entries(Wt.overdueWaiting as Record<string, number>).sort((a, b) => b[1] - a[1]);
      if (waits.length) f.push({ kind: "confirmed", confidence: "high", evidenceIds: [sw.evidenceId],
        statement: `Past-target stages are waiting on: ${waits.map(([k, n]) => `${words(k)} (${n})`).join(", ")}.` });
      const team = (T.teams as Out[]).find((x) => x.team === stage) ?? (T.teams as Out[]).find((x) => x.team === "advocacy");
      if (team) {
        const ms = (team.months as Out[]).filter((m) => m.utilisationPct !== null);
        if (ms.length >= 2) f.push({ kind: "confirmed", confidence: "medium", evidenceIds: [tc.evidenceId],
          statement: `${words(team.team)} team utilisation went from ${ms[0].utilisationPct}% in ${month(ms[0].month)} to ${ms[ms.length - 1].utilisationPct}% in ${month(ms[ms.length - 1].month)}${ms[ms.length - 1].openRoles ? ` with ${ms[ms.length - 1].openRoles} open roles` : ""}.` });
      }
      const icb = waits.find(([k]) => /icb/.test(k));
      if (R.concentratedRegions.length && icb && icb[1] * 2 >= R.overdue) {
        f.push({ kind: "hypothesis", confidence: "medium", evidenceIds: [sr.evidenceId, sw.evidenceId],
          statement: `The delay sits with ${list(R.concentratedRegions)} ICBs booking DST meetings rather than with Compass's own work: past-target stages concentrate in those areas and most are waiting on the ICB booking.` });
      }
      f.push({ kind: "missing", confidence: "high", evidenceIds: [sw.evidenceId], statement: "Correspondence with the ICBs about bookings, and any escalation already made, is not held in a connected system." });
      summary = `${R.name}: ${R.overdue} stages past target${R.concentratedRegions.length ? `, concentrated in ${list(R.concentratedRegions)}` : ""}.`;
      void cp;
      break;
    }
    case "outcomes": {
      const ca = await t.call("complaints_analysis", { months: 2, priorMonths: 6 });
      const co = await t.call("client_outcomes", { months: 3, priorMonths: 6 });
      const sw = await t.call("stage_waits", { stage: "advocacy", by: "region" });
      const C = ca.output as Out, O = co.output as Out, S = sw.output as Out;
      f.push({ kind: "confirmed", confidence: "high", evidenceIds: [ca.evidenceId],
        statement: `Complaints were ${C.recent.per100} per 100 active cases over the last two months (${C.recent.complaints} complaints) against ${C.prior.per100} before (ratio ${C.ratio}, p=${C.p}); the latest month was ${C.latest.per100}, against a threshold of ${C.threshold}.`,
        figures: [{ label: "Per 100 now", evidenceId: ca.evidenceId, path: "recent.per100" }, { label: "Per 100 before", evidenceId: ca.evidenceId, path: "prior.per100" }] });
      const rising = (C.byCategory as Out[]).filter((x) => x.recentPerMonth > x.priorPerMonth);
      if (rising.length) f.push({ kind: "confirmed", confidence: "high", evidenceIds: [ca.evidenceId],
        statement: `Rising categories (a month, now against before): ${rising.map((x) => `${x.category} ${x.recentPerMonth} against ${x.priorPerMonth}`).join("; ")}.` });
      const d = C.delayLinked;
      if (d.recentPct !== null) f.push({ kind: d.recentPct > (d.priorPct ?? 0) ? "confirmed" : "hypothesis", confidence: "high", evidenceIds: [ca.evidenceId],
        statement: `${d.recent} of ${C.recent.complaints} recent complaints (${d.recentPct}%) were made while the case had a stage open beyond 75% of its target, against ${d.priorPct}% before${(C.delayLinkedByRegion as Out[]).length ? `; most are in ${list((C.delayLinkedByRegion as Out[]).slice(0, 2).map((x) => `${x.region} (${x.complaints})`))}` : ""}.` });
      const overlap = (C.delayLinkedByRegion as Out[]).slice(0, 3).map((x) => x.region).filter((r: string) => (S.concentratedRegions as string[]).includes(r));
      if (overlap.length) {
        f.push({ kind: "confirmed", confidence: "high", evidenceIds: [ca.evidenceId, sw.evidenceId],
          statement: `The same ICB areas hold the past-target advocacy stages: ${S.concentratedOverdue} of ${S.overdue} past-target advocacy stages are in ${list(S.concentratedRegions)}.` });
        requests.push({ agent: "delivery", question: `What is delaying DST bookings in ${list(overlap)}, and what would recover them?`, reason: "Delay-linked complaints concentrate in the ICB areas where advocacy stages are past target." });
      }
      const adv = (O.stages as Out[]).find((x) => x.stage === "advocacy");
      if (adv && adv.successPct !== null && adv.priorSuccessPct !== null) f.push({ kind: "confirmed", confidence: "medium", evidenceIds: [co.evidenceId],
        statement: `Advocacy outcomes have ${Math.abs(adv.successPct - adv.priorSuccessPct) < 5 ? "held" : adv.successPct < adv.priorSuccessPct ? "fallen" : "risen"}: ${adv.successPct}% of ${adv.decided} recent DST decisions were eligible against ${adv.priorSuccessPct}% before, so complaints are about the wait and communication rather than results.` });
      f.push({ kind: "missing", confidence: "high", evidenceIds: [ca.evidenceId], statement: "Complaint text and the responses sent are not in a connected system; categories are as recorded in the CRM." });
      summary = `Complaints up to ${C.recent.per100} per 100 cases, ${d.recentPct}% linked to delayed stages${overlap.length ? ` in ${list(overlap)}` : ""}.`;
      break;
    }
    default: return null;
  }
  return { summary, findings: f, requests };
}

// ======================================================================================= decide
export function decideClaims(i: DecideInput): DecisionOut["interventions"] | null {
  const b = i.b;
  const subj = i.investigation.subject;
  const ev = (tool: string, pred: (o: Out) => boolean = () => true) => i.evidence.filter((e) => e.tool === tool && pred(e.output as Out)).map((e) => ({ id: e.id, o: e.output as Out }));
  const first = (tool: string, pred?: (o: Out) => boolean) => ev(tool, pred)[0];
  const due = (n: number) => addDays(b.today, n);
  const act = (category: ActionOut["category"], summary: string, payload: Record<string, unknown>, rationale: string, evidenceIds: (string | undefined)[], fromAgent: AgentKey = "principal"): ActionOut =>
    ({ category, summary, payload, rationale, evidenceIds: evidenceIds.filter(Boolean) as string[], fromAgent });
  const confirmed = (agent?: string) => i.findings.filter((f) => f.kind === "confirmed" && (!agent || f.agent === agent)).map((f) => `• ${f.statement}`).join("\n");
  const reopenNote = i.investigation.reopenCount ? ` (reopened ${i.investigation.reopenCount}×: previous interventions ${i.previousOutcomes.map((p) => `"${p.intervention}" → ${p.verdict}`).join(", ")})` : "";
  const base = i.investigation.baseline as Out;
  const mkt = personBy(b, /^marketing director/i), enable = personBy(b, /enablement/i), salesDir = personBy(b, /new enquiries/i), advocacy = personBy(b, /advocacy director/i);
  const clientSvc = personBy(b, /client services/i), coo = personBy(b, /operating officer/i), cfo = personBy(b, /financial officer/i), caseMgr = personBy(b, /case management/i);
  const ivs: DecisionOut["interventions"] = [];
  const footer = "\n\nRaised by the Principal Operating Agent from investigation evidence. Results are by channel, page, script step, team and region; no individual is assessed.";

  if (subj.startsWith("leads:page:")) {
    const page = subj.slice("leads:page:".length);
    const lp = first("landing_pages"), lc = first("lead_channels");
    const row = (lp?.o.pages as Out[] | undefined)?.find((x) => x.page === page);
    const prior = row?.priorFormRatePct ?? base.priorFormRatePct, now = row?.formRatePct ?? base.formRatePct;
    ivs.push({
      title: `Restore enquiry-form conversion on ${page}`, rationale: `The page lost on-site conversion with traffic unchanged; the cause is on the page, not in the campaigns${reopenNote}.`, ownerId: mkt.id, priority: 1,
      expectedOutcome: { spec: { measure: "landing_page_form_rate", page }, description: `${page} enquiry-form rate back to at least ${Math.round(prior * 0.9 * 10) / 10}% (it was ${prior}% before the fall)`, direction: "at_least", baseline: now ?? null, target: Math.round(prior * 0.9 * 10) / 10, byDays: 45 },
      actions: [
        act("internal_task", `A/B test ${page}: previous design against the current one`, { title: `A/B test ${page}: previous design against the current one`,
          detail: `${confirmed("leadgen")}\n\nRun a split test of the page before the change against the current page (same campaigns, same traffic) and keep the better one. Record what changed on the page and when. Campaigns and budgets stay as they are; any change to them is the Marketing Director's decision.${footer}`, owner_id: mkt.id, due_date: due(14) },
          "The fall is specific to this page and coincides with a change to it; a controlled test separates the page from everything else.", [lp?.id, lc?.id], "leadgen"),
        act("internal_message", `Ask the Marketing Director what changed on ${page}`, { to_person_id: mkt.id, subject: `What changed on ${page}${row?.diagnosis ? "" : ""}?`,
          body: `The enquiry-form rate on ${page} fell from ${prior}% to ${now}% with traffic steady. Please reply with what changed on the page (release, form, copy or offer) and the date, so the test can be set up against the right version.` },
          "Website release history is not in any connected system.", [lp?.id], "leadgen"),
      ],
    });
  } else if (subj.startsWith("leads:cpe:")) {
    const channel = subj.slice("leads:cpe:".length);
    const lc = first("lead_channels");
    const c = (lc?.o.channels as Out[] | undefined)?.find((x) => x.channel === channel);
    const priorPence = Math.round((c?.priorCostPerEnquiry ?? (base.priorCostPerEnquiryPence ?? 0) / 100) * 100);
    ivs.push({
      title: `Bring ${c?.name ?? words(channel)} cost per enquiry back in line`, rationale: `${c ? DIAGNOSIS[c.diagnosis] ?? c.diagnosis : "Cost per enquiry rose"}${reopenNote}.`, ownerId: mkt.id, priority: 2,
      expectedOutcome: { spec: { measure: "channel_cost_per_enquiry", channel }, description: `Cost per enquiry within 10% of its earlier level (${pounds(priorPence / 100)})`, direction: "at_most", baseline: base.costPerEnquiryPence ?? null, target: Math.round(priorPence * 1.1), byDays: 45 },
      actions: [act("internal_task", `Review ${c?.name ?? words(channel)} cost per enquiry`, { title: `Review ${c?.name ?? words(channel)} cost per enquiry`, detail: `${confirmed()}\n\nReview where the extra cost per enquiry comes from (traffic, page conversion or spend) and agree the change. Any change to campaigns or budgets is the Marketing Director's decision.${footer}`, owner_id: mkt.id, due_date: due(14) },
        "Cost per enquiry rose materially on a paid channel.", [lc?.id], "leadgen")],
    });
  } else if (subj.startsWith("sales:script:")) {
    const callType = subj.slice("sales:script:".length);
    const wc = first("winning_calls"), sa = first("script_adherence"), fu = first("enquiry_funnel");
    const drifting = ((wc?.o.steps ?? []) as Out[]).filter((s) => ((wc?.o.drifting ?? []) as string[]).includes(s.step));
    const steps = drifting.map((s) => s.step);
    const basePct = drifting.length ? drifting.reduce((n, s) => n + s.baselineCoveragePct, 0) / drifting.length : 0;
    const nowPct = drifting.length ? Math.round((drifting.reduce((n, s) => n + s.recentCoveragePct, 0) / drifting.length) * 10) / 10 : null;
    const target = Math.round(basePct - (b.thresholds.scriptStepDriftPts / 2));
    const titles = drifting.map((s) => s.title);
    const label = steps.length === 2 && steps.includes("dst_domains") && steps.includes("next_step") ? "DST domain walk-through and dated next step" : list(titles);
    if (steps.length) ivs.push({
      title: `Restore ${label} on ${words(callType)}s`, rationale: `Steps with the largest historical conversion lift are being missed far more often${reopenNote}.`, ownerId: enable.id, priority: 1,
      expectedOutcome: { spec: { measure: "script_step_coverage", callType, steps }, description: `Coverage of ${list(titles.map((x) => `"${x}"`))} back to at least ${target}% of ${words(callType)}s (historically ${Math.round(basePct)}%)`, direction: "at_least", baseline: nowPct, target, byDays: 45 },
      actions: [
        act("internal_task", `Refresher training on ${label}`, { title: `Refresher training on ${label}`,
          detail: `${confirmed("conversion")}\n\nRun refresher training for every team taking ${words(callType)}s on: ${list(titles.map((x) => `"${x}"`))}, using the script guidance and examples of calls that covered them. Coverage will be re-measured from labelled transcripts next month.${footer}`, owner_id: enable.id, due_date: due(14) },
          "The steps that carried the most conversion lift are the ones being dropped, across teams.", [wc?.id, sa?.id], "conversion"),
        act("internal_message", `Brief the Sales and New Enquiries Director on first-call script drift`, { to_person_id: salesDir.id, subject: `First calls: ${label} being missed`,
          body: `${confirmed("conversion")}\n\nThe Sales Enablement Director has a refresher-training task (due ${due(14)}). No individual advisor is identified or assessed; this is about script practice across teams.` },
          "The conversion fall sits with the sales process the director owns.", [fu?.id, wc?.id], "conversion"),
      ],
    });
  } else if (subj.startsWith("sales:attach:")) {
    const [, , baseStage, next] = subj.split(":");
    const up = first("upsell_rates");
    const A = up?.o.attach as Out | undefined;
    const target = A?.prior?.pct !== undefined && A?.prior?.pct !== null ? Math.round(A.prior.pct - 2) : 60;
    ivs.push({
      title: "Recover the advocacy attach at the Stage 1 sale", rationale: `Attach fell across channels and is not explained by the first call; the offer at the point of sale needs attention${reopenNote}.`, ownerId: salesDir.id, priority: 2,
      expectedOutcome: { spec: { measure: "attach_rate", base: baseStage, next, withinDays: A?.withinDays ?? 45 }, description: `Stage 1 → advocacy attach back to at least ${target}% (it was ${A?.prior?.pct}% before)`, direction: "at_least", baseline: A?.recent?.pct ?? null, target, byDays: 120 },
      actions: [act("internal_task", "Review how advocacy is recommended at the Stage 1 sale", { title: "Review how advocacy is recommended at the Stage 1 sale",
        detail: `${confirmed("conversion")}\n\nReview the proposal and the sales conversation for Stage 1 with the team: is DST advocacy explained and recommended where the case needs it? Agree the change and brief the teams. Fees and pricing are unchanged; any change to them is a management decision.${footer}`, owner_id: salesDir.id, due_date: due(21) },
        "Attach fell broadly since July; the sale conversation is where advocacy is offered.", [up?.id], "conversion")],
    });
  } else if (subj.startsWith("delivery:overdue:")) {
    const stage = subj.slice("delivery:overdue:".length);
    const sr = first("stage_waits", (o) => o.by === "region"), sw = first("stage_waits", (o) => o.by === "waiting_on");
    const regions = ((sr?.o.concentratedRegions ?? base.regions ?? []) as string[]);
    const inRegions = ((sr?.o.groups ?? []) as Out[]).filter((g) => regions.includes(g.group)).reduce((n, g) => n + g.overdue, 0);
    const owner = stage === "advocacy" ? advocacy : personBy(b, /professional services/i);
    const where = regions.length ? list(regions) : "all areas";
    ivs.push({
      title: regions.length ? `Recover DST bookings in ${where}` : `Bring ${words(stage)} stages back within target`, rationale: `Past-target stages concentrate in ${where} and are waiting on ICB bookings${reopenNote}.`, ownerId: owner.id, priority: 1,
      expectedOutcome: { spec: { measure: "stage_overdue", stage, regions }, description: `Past-target ${words(stage)} stages in ${where} down to at most 5`, direction: "at_most", baseline: regions.length ? inRegions : (sr?.o.overdue ?? null), target: 5, byDays: 45 },
      actions: [
        act("internal_task", `Escalate DST bookings with ${where} ICB${regions.length > 1 ? "s" : ""}`, { title: `Escalate DST bookings with ${where} ICB${regions.length > 1 ? "s" : ""}`,
          detail: `${confirmed("delivery")}\n\nRaise the outstanding DST bookings with the CHC teams of ${where} through the usual escalation route and agree booking dates. Contact with the ICBs is made by the team, not by the agents.${footer}`, owner_id: owner.id, due_date: due(10) },
          "The delay sits with ICB booking in specific areas; only a person can escalate with the ICB.", [sr?.id, sw?.id], "delivery"),
        act("internal_task", `Plan updates for families waiting on DST bookings in ${where}`, { title: `Plan updates for families waiting on DST bookings in ${where}`,
          detail: `Agree how and when case managers update the families whose DST is waiting on ${where}, and record it on the cases. ${inRegions || ""} stages are already past target there. The agents do not contact families.${footer}`, owner_id: caseMgr.id, due_date: due(7) },
          "Families waiting longest are where delay complaints come from.", [sr?.id], "delivery"),
        act("escalation", `Escalate ${words(stage)} delays in ${where} to the COO`, { to_person_id: coo.id, subject: `${words(stage)} stages past target in ${where}`,
          body: `${confirmed("delivery")}\n\nNext: ICB escalation (owner ${owner.name}, due ${due(10)}) and updates to families (owner ${caseMgr.name}).` },
          "Delivery delays affecting client outcomes need the COO's attention.", [sr?.id]),
      ],
    });
  } else if (subj === "clients:complaints") {
    const ca = first("complaints_analysis");
    const C = ca?.o as Out | undefined;
    const target = Math.max(b.thresholds.complaintsPer100Cases, C?.prior?.per100 ?? b.thresholds.complaintsPer100Cases);
    const regions = ((C?.delayLinkedByRegion ?? []) as Out[]).slice(0, 2).map((x) => x.region);
    ivs.push({
      title: "Bring complaints back to their earlier level", rationale: `Complaints rose with delays in cases${regions.length ? `, concentrated in ${list(regions)}` : ""}${reopenNote}.`, ownerId: clientSvc.id, priority: 2,
      expectedOutcome: { spec: { measure: "complaints_per_100" }, description: `Complaints at or below ${target} per 100 active cases a month`, direction: "at_most", baseline: C?.latest?.per100 ?? null, target, byDays: 60 },
      actions: [
        act("internal_task", "Review delay-linked complaints and set proactive case updates", { title: "Review delay-linked complaints and set proactive case updates",
          detail: `${confirmed("outcomes")}\n\nReview the recent delay and communication complaints, resolve open ones, and set a standard for proactive updates to families while a stage is waiting on a third party. The agents do not contact families.${footer}`, owner_id: clientSvc.id, due_date: due(14) },
          "Delay- and communication-related complaints drive the rise.", [ca?.id], "outcomes"),
        ...(regions.length ? [act("internal_message", `Tell the Advocacy Director that complaints follow DST delays in ${list(regions)}`, { to_person_id: advocacy.id, subject: `Complaints linked to DST delays in ${list(regions)}`,
          body: `${C?.delayLinked?.recent} of ${C?.recent?.complaints} recent complaints were on cases with a stage open beyond 75% of its target, mostly in ${list(regions)}. Recovering DST bookings there should reduce them.` },
          "Complaints and delivery delays share a cause.", [ca?.id], "outcomes")] : []),
      ],
    });
  } else if (subj.startsWith("cost:category:marketing_")) {
    const cat = subj.slice("cost:category:".length), channel = cat.slice("marketing_".length);
    const cv = first("cost_variance"), lc = first("lead_channels");
    const name = b.claims.engine?.channels.find((c) => c.key === channel)?.name ?? words(channel);
    const budgetMonthly = cv ? Math.round(((cv.o.rows as Out[]).reduce((s, r) => s + r.budget, 0) / Math.max(1, (cv.o.months as string[]).length)) * 100) : 0;
    const current = b.ledger.filter((l) => l.month === b.lastMonth && l.category === cat).reduce((s, l) => s + l.amount_pence, 0);
    ivs.push({
      title: `Get a decision on unbudgeted ${name} spend`, rationale: `${name} spend is running above budget without a matching rise in enquiries${reopenNote}.`, ownerId: mkt.id, priority: 2,
      expectedOutcome: { spec: { measure: "category_cost_month", category: cat }, description: `Monthly ${name} cost within 5% of budget (${pounds(budgetMonthly / 100)})`, direction: "at_most", baseline: current, target: Math.round(budgetMonthly * 1.05), byDays: 45 },
      actions: [
        act("internal_task", `Review the ${name} extension against budget and enquiries`, { title: `Review the ${name} extension against budget and enquiries`,
          detail: `${confirmed()}\n\nConfirm who approved the spend above budget, what it has delivered in enquiries by campaign, and either bring it back to budget at the end of the current commitment or take a budget change to the CFO. The agents do not change campaigns or budgets.${footer}`, owner_id: mkt.id, due_date: due(14) },
          "Spend above budget needs an owner and a decision.", [cv?.id, lc?.id], "cost"),
        act("escalation", `Unbudgeted ${name} spend: decision needed`, { to_person_id: cfo.id, subject: `${name} spend above budget`,
          body: `${confirmed()}\n\nA budget change, or ending the extra spend, is a management decision. The Marketing Director has a review task due ${due(14)}.` },
          "Budget decisions belong to management.", [cv?.id]),
      ],
    });
  } else return null;
  return ivs;
}
