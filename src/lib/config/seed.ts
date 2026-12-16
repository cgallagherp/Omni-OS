// Seeds a company's database from its configuration file. Idempotent for reference data;
// refuses to overwrite strategy that management has since edited unless `force` is set.
import fs from "node:fs";
import type pg from "pg";
import { CompanyConfig } from "./schema";
import { AGENTS } from "../agents/registry";

export function loadConfig(file = process.env.OS_COMPANY_CONFIG ?? "config/infoshare.json"): CompanyConfig {
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  const parsed = CompanyConfig.safeParse(raw);
  if (!parsed.success) throw new Error(`Invalid company configuration ${file}:\n${parsed.error.message}`);
  const c = parsed.data;
  // referential checks the schema cannot express
  const people = new Set(c.people.map((p) => p.key));
  const kpis = new Set(c.kpis.map((k) => k.key));
  const errs: string[] = [];
  for (const i of c.flightPlan) {
    if (!people.has(i.owner)) errs.push(`flightPlan ${i.key}: unknown owner ${i.owner}`);
    if (i.kpi && !kpis.has(i.kpi)) errs.push(`flightPlan ${i.key}: unknown kpi ${i.kpi}`);
    for (const m of i.milestones) if (!people.has(m.owner)) errs.push(`milestone ${m.key}: unknown owner ${m.owner}`);
  }
  for (const k of c.kpis) if (!people.has(k.owner)) errs.push(`kpi ${k.key}: unknown owner ${k.owner}`);
  if (errs.length) throw new Error(`Invalid company configuration ${file}:\n${errs.join("\n")}`);
  return c;
}

/** A North Star objective target in its KPI's unit (ARR and £ KPIs in £m, percentages, days). */
function objectiveTarget(o: { kpi: string; target: number }, unit: string | undefined) {
  if (o.kpi === "arr" || unit === "gbp") return o.target >= 1e6 ? `£${(o.target / 1e6).toFixed(0)}m` : `£${o.target.toLocaleString("en-GB")}`;
  if (unit === "days") return `${o.target} days`;
  if (unit === "count" || unit === "ratio") return String(o.target);
  return `${o.target}%`;
}

const UNIT: Record<string, string> = { gbp: "currency", pct: "percent", count: "number", ratio: "ratio", days: "days" };
const CATEGORY: Record<string, string> = { revenue: "financial", cost: "financial", retention: "customer", commercial: "commercial", execution: "operational", integration: "operational", ma: "commercial", strategy: "operational", people: "people" };
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "company";
const quarterOf = (d: Date) => { const q = Math.floor(d.getUTCMonth() / 3) + 1; const y = d.getUTCFullYear();
  return { year: y, quarter: q, start: new Date(Date.UTC(y, (q - 1) * 3, 1)).toISOString().slice(0, 10), end: new Date(Date.UTC(y, q * 3, 0)).toISOString().slice(0, 10) }; };
const fiscalYearOf = (d: Date, startMonth: number) => { const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1; const start = m >= startMonth ? y : y - 1; return startMonth === 1 ? start : start + 1; };

/** Seeds the operating model (crew, North Star, Flight Plan, metrics) and the agent configuration. */
export async function seedCompany(db: pg.ClientBase, c: CompanyConfig, today = new Date()) {
  await db.query("select set_config('os.actor', 'setup', true)");
  await db.query(
    `insert into companies(slug, name, legal_name, sector, description, currency, fiscal_year_start_month, timezone, business_model, reporting, config_version, is_demo, settings)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     on conflict ((true)) do update set name=excluded.name, legal_name=excluded.legal_name, sector=excluded.sector, description=excluded.description,
       currency=excluded.currency, fiscal_year_start_month=excluded.fiscal_year_start_month, timezone=excluded.timezone,
       business_model=excluded.business_model, reporting=excluded.reporting, config_version=excluded.config_version, updated_at=now()`,
    [slugify(c.company.name), c.company.name, c.company.legalName ?? null, c.company.sector, c.company.description, c.company.currency, c.company.fiscalYearStartMonth,
     c.company.timezone, { ...c.businessModel, revenueEngine: c.revenueEngine }, { ...c.reporting, thresholds: c.thresholds, provenance: c.provenance }, new Date().toISOString(),
     c.dataSources.some((d) => d.mode === "simulated"), { max_winning_moves: 5, priority_target: 3, max_priorities: 6 }]);
  await db.query(
    `insert into company_branding(primary_color, secondary_color, accent_color) values ($1,$2,$3)
     on conflict (id) do update set primary_color=excluded.primary_color, secondary_color=excluded.secondary_color, accent_color=excluded.accent_color`,
    [c.branding.primary, c.branding.secondary, c.branding.accent]);

  const personId = new Map<string, string>();
  for (const [i, p] of c.people.entries()) {
    const r = await db.query(
      `insert into crew_members(full_name, title, email, department, is_leadership, seat, responsibilities, avatar_color, sort_order) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       on conflict (lower(email)) where email is not null do update set full_name=excluded.full_name, title=excluded.title, department=excluded.department, is_leadership=excluded.is_leadership
       returning id`, [p.name, p.title, p.email, p.department, p.management, p.seat ?? p.department, p.responsibilities, p.avatarColor ?? null, i]);
    personId.set(p.key, r.rows[0].id);
  }
  for (const p of c.people) if (p.reportsTo) await db.query("update crew_members set reports_to = $2 where id = $1", [personId.get(p.key), personId.get(p.reportsTo)]);
  const pid = (k: string) => personId.get(k) ?? null;

  for (const r of c.roles) {
    await db.query(`insert into roles(key, name, description) values ($1,$2,$3) on conflict (key) do update set name=excluded.name, description=excluded.description`, [r.key, r.name, r.description]);
    await db.query(`delete from role_permissions where role = $1`, [r.key]);
    for (const p of r.permissions) await db.query(`insert into role_permissions(role, permission) values ($1,$2)`, [r.key, p]);
  }

  const ns = c.northStar;
  const exists = await db.query("select 1 from north_stars");
  if (!exists.rowCount) {
    await db.query(
      `insert into north_stars(vision, mission, values, target_end_state, financial_ambition, strategic_positioning, market_opportunity, strategic_value, assumptions, target_year, target_revenue, baseline_revenue)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [ns.vision, ns.mission, JSON.stringify(ns.values), ns.destination, ns.financialObjectives.map((o) => `${o.label}: ${objectiveTarget(o, c.kpis.find((k) => k.key === o.kpi)?.unit)} by ${o.by.slice(0, 4)}`).join(" · "),
       ns.strategicPositioning ?? ns.operatingModel, ns.marketOpportunity ?? "", ns.strategicValue ?? "", JSON.stringify(ns.assumptions),
       ns.targetYear ?? Number(ns.horizon.match(/(\d{2})\D*$/)?.[1] ? "20" + ns.horizon.match(/(\d{2})\D*$/)![1] : today.getUTCFullYear() + 3),
       ns.targetRevenue ?? ns.financialObjectives.find((o) => o.kpi === "arr")?.target ?? null, ns.baselineRevenue ?? null]);
  }

  // metrics (KPIs) — currency targets are held in pounds, as people enter them
  const metricId = new Map<string, string>();
  for (const [i, k] of c.kpis.entries()) {
    const r = await db.query(
      `insert into metrics(key, name, description, category, unit, decimals, frequency, direction, target_value, tolerance_pct, owner_id, is_key, in_weekly_scorecard, source, calc, domain, sort_order, comparable_key, aggregation)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'calculated',$14,$15,$16,$17,$18)
       on conflict (key) do update set name=excluded.name, description=excluded.description, target_value=excluded.target_value, tolerance_pct=excluded.tolerance_pct,
         owner_id=excluded.owner_id, in_weekly_scorecard=excluded.in_weekly_scorecard, calc=excluded.calc, domain=excluded.domain,
         comparable_key=excluded.comparable_key, aggregation=excluded.aggregation
       returning id`,
      [k.key, k.name, k.definition, CATEGORY[k.domain] ?? "operational", UNIT[k.unit], k.unit === "pct" ? 1 : k.unit === "ratio" ? 2 : 0, k.frequency,
       k.direction === "higher" ? "higher_is_better" : "lower_is_better", k.target, k.tolerancePct, pid(k.owner), ["arr", "nrr", "grr", "opex_vs_budget", "revenue", "ebitda"].includes(k.key), k.onScorecard, k.calc, k.domain, i,
       k.comparable ?? null, k.comparable ? "flow" : "stock"]);
    metricId.set(k.key, r.rows[0].id);
  }

  // Flight Plan: Three-Year Outcomes → 12-Month Objectives → 90-Day Priorities (+ milestones)
  const q = quarterOf(today);
  const quarter = await db.query(
    `insert into quarters(year, quarter, start_date, end_date, status, theme) values ($1,$2,$3,$4,'active',$5)
     on conflict do nothing returning id`, [q.year, q.quarter, q.start, q.end, "Execute every week"]);
  const quarterId = quarter.rows[0]?.id ?? (await db.query("select id from quarters where year = $1 and quarter = $2", [q.year, q.quarter])).rows[0].id;
  const itemId = new Map<string, string>();
  const msId = new Map<string, string>();
  for (const [idx, i] of c.flightPlan.entries()) {
    let r;
    if (i.kind === "outcome") {
      r = await db.query(`insert into winning_moves(key, title, description, measurable_outcome, owner_id, status, start_date, due_date, sort_order) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
        on conflict (key) do update set title = excluded.title returning id`, [i.key, i.title, i.description ?? null, i.measure ?? null, pid(i.owner), i.status, i.start ?? null, i.due ?? null, idx]);
    } else if (i.kind === "objective") {
      r = await db.query(`insert into annual_goals(key, winning_move_id, fiscal_year, title, description, measurable_outcome, owner_id, status, start_date, due_date, sort_order) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
        on conflict (key) do update set title = excluded.title returning id`,
        [i.key, itemId.get(i.parent!), fiscalYearOf(today, c.company.fiscalYearStartMonth), i.title, i.description ?? null, i.measure ?? null, pid(i.owner), i.status, i.start ?? null, i.due ?? null, idx]);
    } else {
      r = await db.query(`insert into quarterly_priorities(key, quarter_id, annual_goal_id, title, description, measurable_outcome, success_criteria, owner_id, status, start_date, due_date, sort_order) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
        on conflict (key) do update set title = excluded.title returning id`,
        [i.key, quarterId, itemId.get(i.parent!), i.title, i.description ?? null, i.measure ?? null, i.measure ?? null, pid(i.owner), i.status, i.start ?? q.start, i.due ?? q.end, idx]);
    }
    itemId.set(i.key, r.rows[0].id);
    if (i.kpi && metricId.has(i.kpi)) {
      const col = i.kind === "outcome" ? "winning_move_id" : i.kind === "objective" ? "annual_goal_id" : "quarterly_priority_id";
      await db.query(`insert into metric_links(metric_id, ${col}) values ($1,$2) on conflict do nothing`, [metricId.get(i.kpi), r.rows[0].id]);
    }
    for (const [mi, m] of i.milestones.entries()) {
      const mr = await db.query(
        `insert into priority_milestones(key, priority_id, title, owner_id, due_date, status, progress_pct, blocker, last_update_at, sort_order) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         on conflict (key) do update set title = excluded.title returning id`,
        [m.key, r.rows[0].id, m.title, pid(m.owner), m.due, m.status, m.progress, m.blocker ?? null, m.lastUpdate ?? null, mi]);
      msId.set(m.key, mr.rows[0].id);
    }
  }
  for (const i of c.flightPlan) for (const m of i.milestones) for (const d of m.dependsOn) {
    await db.query(`insert into milestone_dependencies(milestone_id, depends_on) values ($1,$2) on conflict do nothing`, [msId.get(m.key), msId.get(d)]);
  }

  for (const a of c.agents) {
    const def = AGENTS[a.key];
    await db.query(
      `insert into agents(key, name, kind, remit, objectives, enabled, data_domains, tools, model, effort, daily_budget_pence, max_steps)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       on conflict (key) do update set name=excluded.name, kind=excluded.kind, remit=excluded.remit, tools=excluded.tools`,
      [a.key, def.name, def.kind, def.remit, a.objectives, a.enabled, a.dataDomains, def.tools, a.model ?? null, a.effort, a.dailyBudgetPence, a.maxSteps]);
  }
  for (const p of c.authority) {
    await db.query(`insert into authority_policies(agent_key, category, mode, limits) values ($1,$2,$3,$4) on conflict (agent_key, category) do nothing`, [p.agent, p.category, p.mode, p.limits]);
  }
  for (const s of c.dataSources) {
    await db.query(`insert into data_sources(key, name, provider, domains, mode, status, config) values ($1,$2,$3,$4,$5,$6,$7) on conflict (key) do nothing`,
      [s.key, s.name, s.provider, s.domains, s.mode, s.mode === "simulated" ? "simulated" : "not_connected", s.config]);
  }
  for (const sc of c.revenueEngine?.scripts ?? []) {
    await db.query(`insert into call_scripts(key, version, name, call_type, steps) values ($1,$2,$3,$4,$5) on conflict (key, version) do nothing`,
      [sc.key, sc.version, sc.name, sc.callType, JSON.stringify(sc.steps)]);
  }
  await db.query(`insert into ma_strategy(thesis, criteria) values ($1,$2) on conflict (id) do nothing`, [c.maStrategy.thesis, c.maStrategy.criteria]);
  await db.query(
    `insert into runtime_settings(reasoner, default_model, daily_budget_pence, monthly_budget_pence, monitor_interval_minutes) values ($1,$2,$3,$4,$5) on conflict (id) do nothing`,
    [c.runtime.reasoner, c.runtime.defaultModel, c.runtime.dailyBudgetPence, c.runtime.monthlyBudgetPence, c.reporting.monitorIntervalMinutes]);
  return { personId, itemId, msId, metricId };
}
