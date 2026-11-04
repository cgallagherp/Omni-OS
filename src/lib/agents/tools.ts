// Read tools available to agents. Every tool is deterministic code over the governed data
// snapshot; its output is stored as an evidence record, and findings may only cite evidence.
// A tool declares the data domains it touches; an agent can only call tools inside its
// configured data domains (checked in runTool, whatever the reasoner asks for).
import { z } from "zod";
import type { Business } from "../data/business";
import { customerName, personName, segmentOf } from "../data/business";
import { addMonths, arrAt, bridge, decliningCustomers, monthsBetween, retention12m, trendBy } from "../metrics/revenue";
import { costVariance, daysBetween, integrationHealth, milestoneHealth, newSpendLines, pipelineCoverage, staleDeals, supplierChange } from "../metrics/operating";
import { QUARTERLY_NEW_ARR_TARGET_PENCE, riskScores } from "../metrics/kpis";

export interface ToolContext {
  b: Business;
  db: import("../db").Queryable;
}
export interface ToolResult { output: unknown; sources: { system: string; table: string; ids?: string[] }[] }
export interface Tool<I extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  domains: string[];
  input: I;
  run(ctx: ToolContext, input: z.infer<I>): Promise<ToolResult> | ToolResult;
}

const gbp = (p: number) => Math.round(p) / 100; // outputs carry pounds with pence precision
const segmentF = (b: Business, seg?: string) => {
  if (!seg) return undefined;
  const s = segmentOf(b);
  return (r: { customer_id: string }) => s(r.customer_id) === seg;
};
const FIN = { system: "finance", table: "arr_monthly" };

function tool<I extends z.ZodType>(t: Tool<I>): Tool<I> { return t; }

export const TOOLS: Tool[] = [
  tool({
    name: "kpi_scorecard", description: "Current KPI values against target with deterministic status.", domains: ["strategy"],
    input: z.object({}),
    async run({ db }) {
      const { q } = await import("../db");
      const rows = await q(db, `select distinct on (k.key) k.key, k.name, k.unit, k.direction, v.period, v.actual, v.target, v.status
        from kpis k left join kpi_values v on v.kpi_key = k.key order by k.key, v.period desc`);
      return { output: { kpis: rows }, sources: [{ system: "omni_os", table: "kpi_values" }] };
    },
  }),
  tool({
    name: "flight_plan_status", description: "Flight Plan outcomes, objectives and priorities with owner, status, linked KPI and milestone health.", domains: ["strategy", "execution"],
    input: z.object({}),
    run({ b }) {
      const health = milestoneHealth(b.milestones, b.deps, b.today, b.thresholds.staleUpdateDays);
      const items = b.plan.map((i) => ({
        id: i.id, key: i.key, kind: i.kind, title: i.title, owner: personName(b, i.owner_id), status: i.status, kpi: i.kpi_key, due: i.due_date,
        milestones: b.milestones.filter((m) => m.item_id === i.id).map((m) => ({ id: m.id, title: m.title, due: m.due_date, status: m.status, risk: health.find((h) => h.id === m.id)?.risk })),
      }));
      return { output: { items }, sources: [{ system: "omni_os", table: "flight_plan_items" }, { system: "omni_os", table: "milestones" }] };
    },
  }),
  tool({
    name: "plan_vs_kpi_drift", description: "Plan items whose reported status is more optimistic than their linked KPI's computed status.", domains: ["strategy"],
    input: z.object({}),
    async run({ b, db }) {
      const { q } = await import("../db");
      const kpis = await q<{ key: string; name: string; status: string; actual: number; target: number }>(db,
        `select distinct on (k.key) k.key, k.name, v.status, v.actual, v.target from kpis k join kpi_values v on v.kpi_key = k.key order by k.key, v.period desc`);
      const rank: Record<string, number> = { on_track: 0, at_risk: 1, off_track: 2, not_reported: 2 };
      const planRank: Record<string, number> = { on_track: 0, not_started: 0, at_risk: 1, off_track: 2, done: 0, stopped: 0 };
      const drift = b.plan.filter((i) => i.kpi_key).map((i) => ({ item: i, kpi: kpis.find((k) => k.key === i.kpi_key) }))
        .filter((x) => x.kpi && rank[x.kpi.status] > planRank[x.item.status])
        .map((x) => ({ itemId: x.item.id, item: x.item.title, itemStatus: x.item.status, owner: personName(b, x.item.owner_id), kpi: x.kpi!.key, kpiName: x.kpi!.name, kpiStatus: x.kpi!.status, actual: x.kpi!.actual, target: x.kpi!.target }));
      return { output: { drift }, sources: [{ system: "omni_os", table: "flight_plan_items" }, { system: "omni_os", table: "kpi_values" }] };
    },
  }),
  tool({
    name: "open_investigations", description: "Investigations currently open, with status and summary.", domains: ["strategy"],
    input: z.object({}),
    async run({ db }) {
      const { q } = await import("../db");
      const rows = await q(db, "select id, subject, title, domain, status, severity, summary from investigations where status not in ('resolved','dismissed') order by severity desc");
      return { output: { investigations: rows }, sources: [{ system: "omni_os", table: "investigations" }] };
    },
  }),
  tool({
    name: "lessons_for", description: "Active lessons learned for a scope (detector or agent).", domains: ["strategy"],
    input: z.object({ scope: z.string() }),
    async run({ db }, { scope }) {
      const { q } = await import("../db");
      const rows = await q(db, "select lesson, adjustment, created_at from lessons where active and scope in ($1,'all') order by created_at desc limit 10", [scope]);
      return { output: { lessons: rows }, sources: [{ system: "omni_os", table: "lessons" }] };
    },
  }),
  // ---- revenue ---------------------------------------------------------------------------
  tool({
    name: "arr_bridge", description: "ARR bridge (opening, new, expansion, contraction, churn, reactivation, acquired, closing) for a window, optionally for one segment. Amounts in £.", domains: ["revenue"],
    input: z.object({ months: z.number().int().min(1).max(12).default(3), segment: z.string().optional() }),
    run({ b }, { months, segment }) {
      const from = addMonths(b.lastMonth, -(months - 1));
      const br = bridge(b.arr, from, b.lastMonth, segmentF(b, segment));
      return {
        output: { segment: segment ?? "all", from, to: b.lastMonth, opening: gbp(br.opening), closing: gbp(br.closing), change: gbp(br.closing - br.opening),
          changePct: br.opening ? Math.round(((br.closing - br.opening) / br.opening) * 1000) / 10 : null,
          movements: Object.fromEntries(Object.entries(br.byType).map(([k, v]) => [k, gbp(v)])), reconciles: br.reconciles },
        sources: [FIN],
      };
    },
  }),
  tool({
    name: "arr_trend", description: "Monthly ARR trend by segment or product over the last 6 months with 3-month change. Optionally restrict to a segment when grouping by product.", domains: ["revenue"],
    input: z.object({ by: z.enum(["segment", "product"]), segment: z.string().optional() }),
    run({ b }, { by, segment }) {
      const seg = segmentOf(b);
      const rows = segment ? b.arr.filter((r) => seg(r.customer_id) === segment) : b.arr;
      const t = trendBy(rows, b.lastMonth, by === "segment" ? (r) => seg(r.customer_id) : (r) => r.product_key);
      return { output: { by, segment: segment ?? "all", series: t.map((s) => ({ key: s.key, latest: gbp(s.months[s.months.length - 1].arr), change3m: gbp(s.change3m), change3mPct: s.change3mPct, months: s.months.map((m) => ({ month: m.month, arr: gbp(m.arr) })) })) }, sources: [FIN] };
    },
  }),
  tool({
    name: "declining_customers", description: "Customers whose ARR fell over the window, with product-level detail and contract anniversary (renewal) month.", domains: ["revenue"],
    input: z.object({ months: z.number().int().min(1).max(12).default(3), segment: z.string().optional(), limit: z.number().int().max(30).default(10) }),
    run({ b }, { months, segment, limit }) {
      const from = addMonths(b.lastMonth, -(months - 1));
      const list = decliningCustomers(b.arr, from, b.lastMonth, segmentF(b, segment)).slice(0, limit);
      const out = list.map((d) => {
        const c = b.customers.find((x) => x.id === d.customer_id)!;
        const prods = [...new Set(b.arr.filter((r) => r.customer_id === d.customer_id).map((r) => r.product_key))].map((p) => {
          const before = arrAt(b.arr, addMonths(from, -1), (r) => r.customer_id === d.customer_id && r.product_key === p);
          const after = arrAt(b.arr, b.lastMonth, (r) => r.customer_id === d.customer_id && r.product_key === p);
          const changeMonth = monthsBetween(from, b.lastMonth).find((m) => arrAt(b.arr, m, (r) => r.customer_id === d.customer_id && r.product_key === p) !== arrAt(b.arr, addMonths(m, -1), (r) => r.customer_id === d.customer_id && r.product_key === p));
          return { product: p, before: gbp(before), after: gbp(after), change: gbp(after - before), changeMonth };
        }).filter((p) => p.change !== 0);
        const renewalMonth = c.renewal_date ? Number(c.renewal_date.slice(5, 7)) : null;
        return { customerId: c.id, customer: c.name, segment: c.segment, before: gbp(d.before), after: gbp(d.after), change: gbp(d.change), churned: d.after === 0, products: prods,
          changeAtContractAnniversary: renewalMonth !== null && prods.some((p) => p.changeMonth && Number(p.changeMonth.slice(5, 7)) === renewalMonth),
          accountOwner: personName(b, c.account_owner_id), accountOwnerId: c.account_owner_id };
      });
      return { output: { from, to: b.lastMonth, customers: out, totalDecline: gbp(list.reduce((s, d) => s + d.change, 0)) }, sources: [FIN, { system: "crm", table: "customers", ids: out.map((c) => c.customerId) }] };
    },
  }),
  tool({
    name: "retention_12m", description: "12-month NRR and GRR overall or for a segment.", domains: ["revenue"],
    input: z.object({ segment: z.string().optional() }),
    run({ b }, { segment }) {
      const r = retention12m(b.arr, b.lastMonth, segmentF(b, segment));
      return { output: { segment: segment ?? "all", ...r, basePence: undefined, base: gbp(r.basePence) }, sources: [FIN] };
    },
  }),
  // ---- retention -------------------------------------------------------------------------
  tool({
    name: "renewal_risk_list", description: "Customers renewing within a window ranked by deterministic renewal-risk score (0–100) with score components and signals.", domains: ["retention"],
    input: z.object({ withinDays: z.number().int().max(365).default(120), minScore: z.number().default(0), segment: z.string().optional() }),
    run({ b }, { withinDays, minScore, segment }) {
      const list = riskScores(b).filter((r) => r.daysToRenewal !== null && r.daysToRenewal >= 0 && r.daysToRenewal <= withinDays && r.score >= minScore)
        .filter((r) => !segment || b.customers.find((c) => c.id === r.customerId)?.segment === segment)
        .sort((a, b2) => b2.score - a.score)
        .map((r) => { const c = b.customers.find((x) => x.id === r.customerId)!; return { customerId: c.id, customer: c.name, segment: c.segment, renewalDate: c.renewal_date, daysToRenewal: r.daysToRenewal, arr: gbp(r.arrPence), score: r.score, components: r.components, signals: r.signals, csm: personName(b, c.csm_id), csmId: c.csm_id, accountOwner: personName(b, c.account_owner_id), accountOwnerId: c.account_owner_id }; });
      return { output: { threshold: b.thresholds.renewalRiskScore, customers: list, arrAtRisk: list.filter((c) => c.score >= b.thresholds.renewalRiskScore).reduce((s, c) => s + c.arr, 0) },
        sources: [{ system: "hubspot_service", table: "support_tickets" }, { system: "pendo", table: "usage_monthly" }, FIN] };
    },
  }),
  tool({
    name: "customer_profile", description: "One customer: ARR by product, renewal, open deals, recent tickets and usage trend.", domains: ["retention", "commercial", "revenue"],
    input: z.object({ customerId: z.string() }),
    run({ b }, { customerId }) {
      const c = b.customers.find((x) => x.id === customerId);
      if (!c) return { output: { error: `unknown customer ${customerId}` }, sources: [] };
      const arr = b.arr.filter((r) => r.customer_id === c.id && r.month === b.lastMonth).map((r) => ({ product: r.product_key, arr: gbp(r.arr_pence) }));
      const tickets = b.tickets.filter((t) => t.customer_id === c.id && daysBetween(t.opened_at, b.today) <= 120).map((t) => ({ id: t.id, opened: t.opened_at.slice(0, 10), priority: t.priority, open: !t.closed_at, csat: t.csat, escalated: t.escalated }));
      const usage = monthsBetween(addMonths(b.lastMonth, -5), b.lastMonth).map((m) => ({ month: m, active: b.usage.filter((u) => u.customer_id === c.id && u.month === m).reduce((s, u) => s + u.active_users, 0), licensed: b.usage.filter((u) => u.customer_id === c.id && u.month === m).reduce((s, u) => s + u.licensed_users, 0) }));
      const deals = b.deals.filter((d) => d.customer_id === c.id && !d.closed).map((d) => ({ id: d.id, name: d.name, kind: d.kind, stage: d.stage, amount: gbp(d.amount_pence), closeDate: d.close_date, lastActivity: d.last_activity_at?.slice(0, 10) }));
      return { output: { customerId: c.id, customer: c.name, segment: c.segment, renewalDate: c.renewal_date, accountOwner: personName(b, c.account_owner_id), csm: personName(b, c.csm_id), arr, tickets, usage, deals },
        sources: [{ system: "hubspot_crm", table: "customers", ids: [c.id] }, { system: "hubspot_service", table: "support_tickets" }, { system: "pendo", table: "usage_monthly" }, FIN] };
    },
  }),
  tool({
    name: "ticket_breakdown", description: "Support tickets in the last 90 days vs the prior 90 for a set of customers, by priority and category.", domains: ["retention"],
    input: z.object({ customerIds: z.array(z.string()).max(30) }),
    run({ b }, { customerIds }) {
      const rows = customerIds.map((id) => {
        const t = b.tickets.filter((x) => x.customer_id === id);
        const d = (x: { opened_at: string }) => daysBetween(x.opened_at, b.today);
        const recent = t.filter((x) => d(x) <= 90), prior = t.filter((x) => d(x) > 90 && d(x) <= 180);
        const sev = (xs: typeof t) => xs.filter((x) => x.priority === "p1" || x.priority === "p2").length;
        return { customerId: id, customer: customerName(b, id), recentSevere: sev(recent), priorSevere: sev(prior), recentTotal: recent.length, openNow: t.filter((x) => !x.closed_at).length, escalations: recent.filter((x) => x.escalated).length };
      });
      return { output: { customers: rows }, sources: [{ system: "hubspot_service", table: "support_tickets" }] };
    },
  }),
  tool({
    name: "usage_trend", description: "Active and licensed users per month for a set of customers (last 6 months).", domains: ["retention"],
    input: z.object({ customerIds: z.array(z.string()).max(30) }),
    run({ b }, { customerIds }) {
      const months = monthsBetween(addMonths(b.lastMonth, -5), b.lastMonth);
      return { output: { customers: customerIds.map((id) => ({ customerId: id, customer: customerName(b, id), months: months.map((m) => ({ month: m, active: b.usage.filter((u) => u.customer_id === id && u.month === m).reduce((s, u) => s + u.active_users, 0) })) })) }, sources: [{ system: "pendo", table: "usage_monthly" }] };
    },
  }),
  // ---- commercial ------------------------------------------------------------------------
  tool({
    name: "pipeline_coverage", description: "Open new/cross-sell/upsell pipeline closing in 90 days vs the quarterly new-ARR target.", domains: ["commercial"],
    input: z.object({}),
    run({ b }) {
      const pc = pipelineCoverage(b.deals, b.today, QUARTERLY_NEW_ARR_TARGET_PENCE);
      return { output: { ...pc, pipeline: gbp(pc.pipelinePence), target: gbp(pc.targetPence), pipelinePence: undefined, targetPence: undefined, minimum: b.thresholds.pipelineCoverageMin }, sources: [{ system: "hubspot_crm", table: "deals" }] };
    },
  }),
  tool({
    name: "stale_deals", description: "Open deals with no recorded activity for longer than the staleness threshold.", domains: ["commercial"],
    input: z.object({ kind: z.enum(["any", "new", "renewal", "cross_sell", "upsell"]).default("any") }),
    run({ b }, { kind }) {
      const list = staleDeals(b.deals, b.today, b.thresholds.staleUpdateDays).filter((d) => kind === "any" || d.kind === kind)
        .map((d) => ({ dealId: d.id, name: d.name, kind: d.kind, stage: d.stage, amount: gbp(d.amount_pence), closeDate: d.close_date, daysSinceActivity: d.daysSinceActivity, owner: personName(b, d.owner_id), ownerId: d.owner_id, customerId: d.customer_id }));
      return { output: { staleDays: b.thresholds.staleUpdateDays, deals: list }, sources: [{ system: "hubspot_crm", table: "deals", ids: list.map((d) => d.dealId) }] };
    },
  }),
  tool({
    name: "cross_sell_whitespace", description: "Customers in a segment that do not yet buy a given product (cross-sell whitespace) with their current ARR.", domains: ["commercial"],
    input: z.object({ product: z.string(), segment: z.string().optional() }),
    run({ b }, { product, segment }) {
      const by = new Map<string, Set<string>>();
      for (const r of b.arr) if (r.month === b.lastMonth) { if (!by.has(r.customer_id)) by.set(r.customer_id, new Set()); by.get(r.customer_id)!.add(r.product_key); }
      const list = b.customers.filter((c) => by.has(c.id) && !by.get(c.id)!.has(product) && (!segment || c.segment === segment))
        .map((c) => ({ customerId: c.id, customer: c.name, segment: c.segment, currentProducts: [...by.get(c.id)!], arr: gbp(arrAt(b.arr, b.lastMonth, (r) => r.customer_id === c.id)) }))
        .sort((x, y) => y.arr - x.arr);
      return { output: { product, segment: segment ?? "all", count: list.length, customers: list.slice(0, 25) }, sources: [FIN] };
    },
  }),
  tool({
    name: "customer_concentration", description: "Share of ARR held by the largest customers.", domains: ["commercial", "revenue"],
    input: z.object({ top: z.number().int().max(50).default(10) }),
    run({ b }, { top }) {
      const by = new Map<string, number>();
      for (const r of b.arr) if (r.month === b.lastMonth) by.set(r.customer_id, (by.get(r.customer_id) ?? 0) + r.arr_pence);
      const total = [...by.values()].reduce((s, v) => s + v, 0);
      const list = [...by.entries()].sort((a, c) => c[1] - a[1]).slice(0, top);
      return { output: { total: gbp(total), topShare: total ? Math.round((list.reduce((s, x) => s + x[1], 0) / total) * 1000) / 10 : null, customers: list.map(([id, v]) => ({ customerId: id, customer: customerName(b, id), arr: gbp(v) })) }, sources: [FIN] };
    },
  }),
  // ---- cost --------------------------------------------------------------------------------
  tool({
    name: "cost_variance", description: "Actual vs budget over the last n months by category, cost centre or cost centre×category. Amounts in £.", domains: ["cost"],
    input: z.object({ months: z.number().int().min(1).max(12).default(3), by: z.enum(["category", "cost_centre", "centre_category"]).default("category"), category: z.string().optional() }),
    run({ b }, { months, by, category }) {
      const ms = monthsBetween(addMonths(b.lastMonth, -(months - 1)), b.lastMonth);
      const ledger = category ? b.ledger.filter((l) => l.category === category) : b.ledger;
      const budgets = category ? b.budgets.filter((l) => l.category === category) : b.budgets;
      const key = by === "category" ? (r: { category: string }) => r.category : by === "cost_centre" ? (r: { cost_centre: string }) => r.cost_centre : (r: { cost_centre: string; category: string }) => `${r.cost_centre} / ${r.category}`;
      const v = costVariance(ledger, budgets, ms, key as never);
      return { output: { months: ms, by, rows: v.map((x) => ({ key: x.key, actual: gbp(x.actual), budget: gbp(x.budget), variance: gbp(x.variance), variancePct: x.variancePct })) }, sources: [{ system: "finance", table: "cost_ledger" }, { system: "finance", table: "budgets" }] };
    },
  }),
  tool({
    name: "supplier_change", description: "Average monthly spend by supplier in a category: recent months vs the base period.", domains: ["cost"],
    input: z.object({ category: z.string(), recentMonths: z.number().int().min(1).max(6).default(3), baseMonths: z.number().int().min(1).max(12).default(6) }),
    run({ b }, { category, recentMonths, baseMonths }) {
      const recent = monthsBetween(addMonths(b.lastMonth, -(recentMonths - 1)), b.lastMonth);
      const base = monthsBetween(addMonths(b.lastMonth, -(recentMonths + baseMonths - 1)), addMonths(b.lastMonth, -recentMonths));
      return { output: { category, recent, base, suppliers: supplierChange(b.ledger, category, recent, base).map((s) => ({ supplier: s.supplier, monthlyBefore: gbp(s.monthlyBefore), monthlyAfter: gbp(s.monthlyAfter), change: gbp(s.change) })) }, sources: [{ system: "finance", table: "cost_ledger" }] };
    },
  }),
  tool({
    name: "new_spend_lines", description: "Ledger lines in a category that appear in recent months but not in the base period (new commitments, duplicate services).", domains: ["cost"],
    input: z.object({ category: z.string(), recentMonths: z.number().int().min(1).max(6).default(3), baseMonths: z.number().int().min(1).max(12).default(6) }),
    run({ b }, { category, recentMonths, baseMonths }) {
      const recent = monthsBetween(addMonths(b.lastMonth, -(recentMonths - 1)), b.lastMonth);
      const base = monthsBetween(addMonths(b.lastMonth, -(recentMonths + baseMonths - 1)), addMonths(b.lastMonth, -recentMonths));
      const lines = newSpendLines(b.ledger, category, recent, base);
      return { output: { category, recent, lines: lines.map((l) => ({ ...l, total: gbp(l.total), monthly: gbp(Math.round(l.total / l.months)) })), total: gbp(lines.reduce((s, l) => s + l.total, 0)) }, sources: [{ system: "finance", table: "cost_ledger" }] };
    },
  }),
  tool({
    name: "headcount_trend", description: "Aggregated FTE and employment cost by department (no individual data).", domains: ["cost", "people"],
    input: z.object({ months: z.number().int().min(1).max(12).default(6) }),
    run({ b }, { months }) {
      const ms = monthsBetween(addMonths(b.lastMonth, -(months - 1)), b.lastMonth);
      const rows = ms.map((m) => ({ month: m, fte: Math.round(b.headcount.filter((h) => h.month === m).reduce((s, h) => s + h.fte, 0) * 10) / 10, cost: gbp(b.headcount.filter((h) => h.month === m).reduce((s, h) => s + h.employment_cost_pence, 0)) }));
      return { output: { months: rows }, sources: [{ system: "finance", table: "headcount_monthly" }] };
    },
  }),
  // ---- execution ---------------------------------------------------------------------------
  tool({
    name: "milestone_health", description: "Every open milestone with lateness, staleness, blockers and dependency risk.", domains: ["execution"],
    input: z.object({ onlyAtRisk: z.boolean().default(true) }),
    run({ b }, { onlyAtRisk }) {
      const h = milestoneHealth(b.milestones, b.deps, b.today, b.thresholds.staleUpdateDays).filter((x) => !onlyAtRisk || !["ok", "done"].includes(x.risk));
      return { output: { today: b.today, milestones: h.map((x) => { const m = b.milestones.find((y) => y.id === x.id)!; const item = b.plan.find((i) => i.id === m.item_id); return { ...x, due: m.due_date, status: m.status, progress: m.progress_pct, blocker: m.blocker, owner: personName(b, m.owner_id), ownerId: m.owner_id, priority: item?.title, priorityId: item?.id, priorityOwnerId: item?.owner_id, priorityDue: item?.due_date }; }) }, sources: [{ system: "omni_os", table: "milestones" }] };
    },
  }),
  tool({
    name: "milestone_detail", description: "One milestone with its dependencies, dependants, owner, related open tasks and update history.", domains: ["execution"],
    input: z.object({ milestoneId: z.string() }),
    async run({ b, db }, { milestoneId }) {
      const { q } = await import("../db");
      const m = b.milestones.find((x) => x.id === milestoneId);
      if (!m) return { output: { error: "unknown milestone" }, sources: [] };
      const h = milestoneHealth(b.milestones, b.deps, b.today, b.thresholds.staleUpdateDays).find((x) => x.id === m.id)!;
      const tasks = await q(db, "select t.title, t.status, t.due_date, t.owner_id from tasks t join actions a on a.id = t.action_id where a.payload->>'milestone_id' = $1", [m.id]);
      const replies = await q(db, "select m.subject, m.reply, m.replied_at from messages m join actions a on a.id = m.action_id where (a.payload->>'to_person_id') = $1 and m.investigation_id is not null and m.reply is not null order by m.replied_at", [m.owner_id]);
      return { output: { id: m.id, title: m.title, due: m.due_date, originalDue: m.original_due_date, status: m.status, progress: m.progress_pct, blocker: m.blocker, owner: personName(b, m.owner_id), ownerId: m.owner_id, lastUpdate: m.last_update_at?.slice(0, 10), health: h, tasks, replies }, sources: [{ system: "omni_os", table: "milestones", ids: [m.id] }] };
    },
  }),
  tool({
    name: "open_tasks", description: "Open tasks with owner and due date, optionally overdue only.", domains: ["execution"],
    input: z.object({ overdueOnly: z.boolean().default(false) }),
    async run({ b, db }, { overdueOnly }) {
      const { q } = await import("../db");
      const rows = await q<{ id: string; title: string; owner_id: string; due_date: string; status: string }>(db, "select id, title, owner_id, due_date, status from tasks where status in ('open','in_progress') and ($1::boolean is false or due_date < $2::date) order by due_date", [overdueOnly, b.today]);
      return { output: { tasks: rows.map((t) => ({ ...t, owner: personName(b, t.owner_id) })) }, sources: [{ system: "omni_os", table: "tasks" }] };
    },
  }),
  // ---- M&A ---------------------------------------------------------------------------------
  tool({
    name: "ma_strategy", description: "The agreed acquisition thesis and criteria.", domains: ["ma"],
    input: z.object({}),
    run({ b }) { return { output: b.maStrategy ?? { error: "no strategy recorded" }, sources: [{ system: "omni_os", table: "ma_strategy" }] }; },
  }),
  tool({
    name: "ma_pipeline", description: "Acquisition targets with stage, days since last activity, thesis fit checks. Unknown financials stay unknown.", domains: ["ma"],
    input: z.object({}),
    run({ b }) {
      const crit = b.maStrategy?.criteria;
      const list = b.maTargets.map((t) => {
        const sectorFit = !crit || crit.sectors.some((s) => (t.sector ?? "").toLowerCase().includes(s.split(" ")[0].toLowerCase()));
        const geoFit = !crit || !/(\bEU\b|europe|us\b|usa)/i.test(t.sector ?? "");
        const sizeFit = t.revenue_pence === null ? "unknown" : (!crit?.minRevenuePence || t.revenue_pence >= crit.minRevenuePence) && (!crit?.maxRevenuePence || t.revenue_pence <= crit.maxRevenuePence);
        return { targetId: t.id, name: t.name, sector: t.sector, stage: t.stage, revenue: t.revenue_pence === null ? "unknown" : gbp(t.revenue_pence), daysSinceActivity: t.last_activity_at ? daysBetween(t.last_activity_at.slice(0, 10), b.today) : null, owner: personName(b, t.owner_id), ownerId: t.owner_id, fit: { sector: sectorFit, geography: geoFit, size: sizeFit } };
      });
      return { output: { staleDays: b.thresholds.maStaleDays, targets: list }, sources: [{ system: "omni_os", table: "ma_targets" }] };
    },
  }),
  tool({
    name: "search_ma_sources", description: "Search the approved M&A sources (simulated dataset until Companies House access is approved). Returns only what the source holds.", domains: ["ma"],
    input: z.object({ query: z.string() }),
    run(_ctx, { query }) {
      return { output: { query, results: [], note: "Approved M&A source is in simulated mode and holds no records for this query." }, sources: [{ system: "ma_sources", table: "search" }] };
    },
  }),
  // ---- integration ------------------------------------------------------------------------
  tool({
    name: "acquisition_documents", description: "Documents held for an acquisition, with passage ids for citation.", domains: ["integration"],
    input: z.object({ acquisitionId: z.string() }),
    async run({ db }, { acquisitionId }) {
      const { q } = await import("../db");
      const rows = await q<{ document_id: string; title: string; kind: string; passage_id: string; seq: number; heading: string; text: string }>(db,
        `select d.id document_id, d.title, d.kind, p.id passage_id, p.seq, p.heading, p.text from documents d join document_passages p on p.document_id = d.id
         where d.acquisition_id = $1 order by d.title, p.seq`, [acquisitionId]);
      return { output: { passages: rows }, sources: [{ system: "m365", table: "documents", ids: [...new Set(rows.map((r) => r.document_id))] }] };
    },
  }),
  tool({
    name: "search_passages", description: "Find passages in an acquisition's documents containing any of the given words.", domains: ["integration"],
    input: z.object({ acquisitionId: z.string(), words: z.array(z.string()).min(1).max(8) }),
    async run({ db }, { acquisitionId, words }) {
      const { q } = await import("../db");
      const rows = await q(db, `select p.id passage_id, d.title, p.heading, p.text from documents d join document_passages p on p.document_id = d.id
        where d.acquisition_id = $1 and p.text ~* $2 order by d.title, p.seq`, [acquisitionId, words.map((w) => w.replace(/[^\w ]/g, "")).join("|")]);
      return { output: { passages: rows }, sources: [{ system: "m365", table: "document_passages" }] };
    },
  }),
  tool({
    name: "integration_status", description: "Approved integration plan health for an acquisition: overdue, dependency risk, done-but-unverified, verified completion.", domains: ["integration"],
    input: z.object({ acquisitionId: z.string() }),
    run({ b }, { acquisitionId }) {
      const items = b.integrationItems.filter((i) => i.acquisition_id === acquisitionId);
      const h = integrationHealth(items, b.today);
      const fmt = (i: (typeof items)[number] & { daysLate?: number }) => ({ id: i.id, key: i.key, title: i.title, workstream: i.workstream, due: i.due_date, status: i.status, owner: personName(b, i.owner_id), ownerId: i.owner_id, humanOnly: i.human_only, daysLate: i.daysLate });
      return { output: { acquisitionId, planItems: items.length, completePct: h.completePct, overdue: h.overdue.map(fmt), dependencyRisk: h.dependencyRisk.map(fmt), unverified: h.unverified.map(fmt) }, sources: [{ system: "omni_os", table: "integration_items" }] };
    },
  }),
  tool({
    name: "synergy_status", description: "Synergy targets vs verified actuals (only verified actuals count).", domains: ["integration"],
    input: z.object({ acquisitionId: z.string() }),
    run({ b }, { acquisitionId }) {
      const s = b.synergies.filter((x) => x.acquisition_id === acquisitionId);
      return { output: { synergies: s.map((x) => ({ title: x.title, kind: x.kind, target: gbp(x.target_pence), verified: gbp(x.verified_actual_pence), due: x.due_date })), verifiedTotal: gbp(s.reduce((t, x) => t + x.verified_actual_pence, 0)) }, sources: [{ system: "omni_os", table: "synergies" }] };
    },
  }),
];

export const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]));
