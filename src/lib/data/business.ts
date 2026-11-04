// Loads the governed business data and operating records into a snapshot that the metric
// functions, detectors and agent tools work from. Read with whichever role calls it (the agent
// runtime or the web app); neither can write governed data.
import type { Queryable } from "../db";
import { q } from "../db";
import type { ArrRow, CustomerAttrs } from "../metrics/revenue";
import type { FinanceRow } from "../metrics/finance";
import type { BudgetRow, DealRow, IntegrationItemRow, LedgerRow, MilestoneRow, TicketRow, UsageRow, DependencyRow } from "../metrics/operating";

export interface Thresholds {
  arrMonthlyDeclinePct: number; arrMinMovementPence: number; renewalWindowDays: number; renewalRiskScore: number;
  costVariancePct: number; costMinVariancePence: number; milestoneSlipDays: number; staleUpdateDays: number;
  pipelineCoverageMin: number; maStaleDays: number;
}

export interface Business {
  today: string;
  lastMonth: string;               // last closed month with ARR data
  company: { name: string; currency: string; business_model: { segments: { key: string; name: string }[]; products: { key: string; name: string }[] }; reporting: { thresholds: Thresholds } };
  thresholds: Thresholds;
  customers: (CustomerAttrs & { region: string | null; account_owner_id: string | null; csm_id: string | null; synthetic: boolean })[];
  products: { key: string; name: string; family: string | null }[];
  people: { id: string; name: string; title: string | null; email: string | null; department: string | null; is_management: boolean }[];
  arr: ArrRow[];
  usage: UsageRow[];
  tickets: TicketRow[];
  ledger: LedgerRow[];
  budgets: BudgetRow[];
  /** recognised revenue by month (actual and budget) from the finance system */
  finance: FinanceRow[];
  headcount: { month: string; department: string; fte: number; employment_cost_pence: number; open_roles: number }[];
  deals: DealRow[];
  plan: { id: string; key: string | null; kind: string; parent_id: string | null; title: string; owner_id: string | null; kpi_key: string | null; due_date: string | null; status: string }[];
  milestones: MilestoneRow[];
  deps: DependencyRow[];
  acquisitions: { id: string; name: string; completion_date: string | null; status: string; integration_lead_id: string | null }[];
  integrationItems: IntegrationItemRow[];
  synergies: { id: string; acquisition_id: string; title: string; kind: string; target_pence: number; verified_actual_pence: number; due_date: string | null }[];
  maTargets: { id: string; name: string; sector: string | null; stage: string; revenue_pence: number | null; source: string | null; owner_id: string | null; last_activity_at: string | null; created_at: string }[];
  maStrategy: { thesis: string; criteria: { sectors: string[]; geographies: string[]; minRevenuePence: number | null; maxRevenuePence: number | null; mustHave: string[] } } | null;
  synthetic: boolean;
}

const ts = (v: unknown) => (v instanceof Date ? v.toISOString() : (v as string | null));

export async function loadBusiness(db: Queryable, today: string): Promise<Business> {
  const [company] = await q<Business["company"]>(db, "select name, currency, business_model, reporting from companies");
  const [customers, products, people, arr, usage, tickets, ledger, budgets, finance, headcount, deals, plan, milestones, deps, acquisitions, items, synergies, maTargets, maStrategy] = await Promise.all([
    q<Business["customers"][number]>(db, "select id, name, segment, region, renewal_date, account_owner_id, csm_id, synthetic from customers order by id"),
    q<Business["products"][number]>(db, "select key, name, family from products order by key"),
    q<Business["people"][number]>(db, "select id, full_name as name, title, email, department, is_leadership as is_management from crew_members where active and not is_open_seat order by full_name"),
    q<ArrRow>(db, "select month, customer_id, product_key, arr_pence, change_reason from arr_monthly order by month"),
    q<UsageRow>(db, "select month, customer_id, product_key, licensed_users, active_users, sessions from usage_monthly"),
    q<TicketRow>(db, "select id, customer_id, opened_at, closed_at, priority, csat, escalated from support_tickets where opened_at > $1::date - 400", [today]),
    q<LedgerRow>(db, "select month, cost_centre, category, supplier, amount_pence, description from cost_ledger"),
    q<BudgetRow>(db, "select month, cost_centre, category, amount_pence from budgets"),
    q<FinanceRow>(db, "select month, line, scenario, amount_pence from finance_monthly"),
    q<Business["headcount"][number]>(db, "select month, department, fte, employment_cost_pence, open_roles from headcount_monthly"),
    q<DealRow>(db, "select id, customer_id, name, kind, stage, amount_pence, close_date, owner_id, last_activity_at, closed, won from deals"),
    q<Business["plan"][number]>(db, `select * from (
        select w.id, w.key, 'outcome' kind, null::uuid parent_id, w.title, w.owner_id, (select m.key from metric_links l join metrics m on m.id = l.metric_id where l.winning_move_id = w.id limit 1) kpi_key, w.due_date, w.status::text status, 0 lvl, w.sort_order from winning_moves w where not w.archived
        union all select g.id, g.key, 'objective', g.winning_move_id, g.title, g.owner_id, (select m.key from metric_links l join metrics m on m.id = l.metric_id where l.annual_goal_id = g.id limit 1), g.due_date, g.status::text, 1, g.sort_order from annual_goals g
        union all select p.id, p.key, 'priority', p.annual_goal_id, p.title, p.owner_id, (select m.key from metric_links l join metrics m on m.id = l.metric_id where l.quarterly_priority_id = p.id limit 1), p.due_date, p.status::text, 2, p.sort_order
          from quarterly_priorities p join quarters q on q.id = p.quarter_id where q.status = 'active'
      ) x order by lvl, sort_order`),
    q<MilestoneRow>(db, "select id, key, priority_id as item_id, title, owner_id, due_date, status, progress_pct, blocker, last_update_at, done_at::date::text as completed_at, original_due_date from priority_milestones where due_date is not null"),
    q<DependencyRow>(db, "select milestone_id, depends_on from milestone_dependencies"),
    q<Business["acquisitions"][number]>(db, "select id, name, completion_date, status, integration_lead_id from acquisitions"),
    q<IntegrationItemRow>(db, "select id, acquisition_id, key, workstream, title, owner_id, due_date, status, criteria_verified, human_only, depends_on from integration_items"),
    q<Business["synergies"][number]>(db, "select id, acquisition_id, title, kind, target_pence, verified_actual_pence, due_date from synergies"),
    q<Business["maTargets"][number]>(db, "select id, name, sector, stage, revenue_pence, source, owner_id, last_activity_at, created_at from ma_targets"),
    q<NonNullable<Business["maStrategy"]>>(db, "select thesis, criteria from ma_strategy"),
  ]);
  for (const t of tickets) { t.opened_at = ts(t.opened_at)!; t.closed_at = ts(t.closed_at); }
  for (const d of deals) d.last_activity_at = ts(d.last_activity_at);
  for (const m of milestones) m.last_update_at = ts(m.last_update_at);
  for (const t of maTargets) { t.last_activity_at = ts(t.last_activity_at); t.created_at = ts(t.created_at)!; }
  const months = arr.map((r) => r.month).filter((m) => m < today.slice(0, 7) + "-01");
  const lastMonth = months.length ? months[months.length - 1] : today.slice(0, 7) + "-01";
  return {
    today, lastMonth, company, thresholds: company.reporting.thresholds,
    customers, products, people,
    arr: arr.filter((r) => r.month <= lastMonth),
    usage: usage.filter((u) => u.month <= lastMonth),
    tickets: tickets.filter((t) => t.opened_at.slice(0, 10) <= today),
    ledger: ledger.filter((l) => l.month <= lastMonth),
    budgets, finance: finance.filter((f) => f.scenario === "budget" || f.month <= lastMonth), headcount: headcount.filter((h) => h.month <= lastMonth), deals, plan, milestones, deps, acquisitions,
    integrationItems: items, synergies, maTargets, maStrategy: maStrategy[0] ?? null,
    synthetic: customers.some((c) => c.synthetic),
  };
}

export const personName = (b: Business, id: string | null | undefined) => b.people.find((p) => p.id === id)?.name ?? "Unassigned";
export const customerName = (b: Business, id: string) => b.customers.find((c) => c.id === id)?.name ?? id;
export const segmentOf = (b: Business) => { const m = new Map(b.customers.map((c) => [c.id, c.segment])); return (id: string) => m.get(id) ?? "unknown"; };
