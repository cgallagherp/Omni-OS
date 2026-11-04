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

export async function seedCompany(db: pg.ClientBase, c: CompanyConfig) {
  await db.query("select set_config('os.actor', 'setup', true)");
  await db.query(
    `insert into company(name, legal_name, sector, description, currency, fiscal_year_start_month, timezone, branding, business_model, reporting, config_version)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     on conflict (id) do update set name=excluded.name, legal_name=excluded.legal_name, sector=excluded.sector, description=excluded.description,
       currency=excluded.currency, fiscal_year_start_month=excluded.fiscal_year_start_month, timezone=excluded.timezone, branding=excluded.branding,
       business_model=excluded.business_model, reporting=excluded.reporting, config_version=excluded.config_version, updated_at=now()`,
    [c.company.name, c.company.legalName ?? null, c.company.sector, c.company.description, c.company.currency, c.company.fiscalYearStartMonth,
     c.company.timezone, c.branding, c.businessModel, { ...c.reporting, thresholds: c.thresholds, provenance: c.provenance }, new Date().toISOString()],
  );

  const personId = new Map<string, string>();
  for (const p of c.people) {
    const r = await db.query(
      `insert into people(name, title, email, department, is_management) values ($1,$2,$3,$4,$5)
       on conflict (email) do update set name=excluded.name, title=excluded.title, department=excluded.department, is_management=excluded.is_management
       returning id`, [p.name, p.title, p.email, p.department, p.management]);
    personId.set(p.key, r.rows[0].id);
  }
  const pid = (k: string) => personId.get(k) ?? null;

  for (const r of c.roles) {
    await db.query(`insert into roles(key, name, description) values ($1,$2,$3) on conflict (key) do update set name=excluded.name, description=excluded.description`, [r.key, r.name, r.description]);
    await db.query(`delete from role_permissions where role = $1`, [r.key]);
    for (const p of r.permissions) await db.query(`insert into role_permissions(role, permission) values ($1,$2)`, [r.key, p]);
  }

  const ns = c.northStar;
  await db.query(
    `insert into north_star(vision, mission, core_values, destination, horizon, financial_objectives, operating_model) values ($1,$2,$3,$4,$5,$6,$7)
     on conflict (id) do nothing`,
    [ns.vision, ns.mission, JSON.stringify(ns.values), ns.destination, ns.horizon, JSON.stringify(ns.financialObjectives), ns.operatingModel]);

  for (const k of c.kpis) {
    const scale = k.unit === "gbp" ? 100 : 1; // gbp KPIs are stored in pence
    await db.query(
      `insert into kpis(key, name, domain, unit, direction, calc, frequency, target, tolerance_pct, owner_id, on_scorecard, definition, sort)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       on conflict (key) do update set name=excluded.name, domain=excluded.domain, unit=excluded.unit, direction=excluded.direction, calc=excluded.calc,
         frequency=excluded.frequency, target=excluded.target, tolerance_pct=excluded.tolerance_pct, owner_id=excluded.owner_id,
         on_scorecard=excluded.on_scorecard, definition=excluded.definition, sort=excluded.sort`,
      [k.key, k.name, k.domain, k.unit, k.direction, k.calc, k.frequency, k.target === null ? null : k.target * scale, k.tolerancePct,
       pid(k.owner), k.onScorecard, k.definition, c.kpis.indexOf(k)]);
  }

  const itemId = new Map<string, string>();
  const msId = new Map<string, string>();
  for (const [idx, i] of c.flightPlan.entries()) {
    const r = await db.query(
      `insert into flight_plan_items(key, kind, parent_id, title, description, owner_id, measure, kpi_key, start_date, due_date, status, sort)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       on conflict (key) do update set title=excluded.title returning id`,
      [i.key, i.kind, i.parent ? itemId.get(i.parent) : null, i.title, i.description ?? null, pid(i.owner), i.measure ?? null, i.kpi ?? null,
       i.start ?? null, i.due ?? null, i.status, idx]);
    itemId.set(i.key, r.rows[0].id);
    for (const m of i.milestones) {
      const mr = await db.query(
        `insert into milestones(key, item_id, title, owner_id, due_date, status, progress_pct, blocker, last_update_at, completed_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         on conflict (key) do update set title=excluded.title returning id`,
        [m.key, r.rows[0].id, m.title, pid(m.owner), m.due, m.status, m.progress, m.blocker ?? null, m.lastUpdate ?? null,
         m.status === "done" ? (m.lastUpdate ?? m.due) : null]);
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
    await db.query(
      `insert into authority_policies(agent_key, category, mode, limits) values ($1,$2,$3,$4)
       on conflict (agent_key, category) do nothing`, [p.agent, p.category, p.mode, p.limits]);
  }
  for (const s of c.dataSources) {
    await db.query(
      `insert into data_sources(key, name, provider, domains, mode, status, config) values ($1,$2,$3,$4,$5,$6,$7)
       on conflict (key) do nothing`, [s.key, s.name, s.provider, s.domains, s.mode, s.mode === "simulated" ? "simulated" : "not_connected", s.config]);
  }
  await db.query(`insert into ma_strategy(thesis, criteria) values ($1,$2) on conflict (id) do nothing`, [c.maStrategy.thesis, c.maStrategy.criteria]);
  await db.query(
    `insert into runtime_settings(reasoner, default_model, daily_budget_pence, monthly_budget_pence, monitor_interval_minutes) values ($1,$2,$3,$4,$5)
     on conflict (id) do nothing`,
    [c.runtime.reasoner, c.runtime.defaultModel, c.runtime.dailyBudgetPence, c.runtime.monthlyBudgetPence, c.reporting.monitorIntervalMinutes]);
  return { personId, itemId, msId };
}
