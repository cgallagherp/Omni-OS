// Runs before every web deploy (Railway "pre-deploy command", or by hand on any host):
//   1. applies pending migrations (idempotent);
//   2. on an EMPTY database with OS_DEMO_SETUP=true, loads the simulated dataset for the configured
//      company (OS_COMPANY_CONFIG: Infoshare+ by default, or Compass CHC) for a demonstration instance, switches off the shared-password demo accounts, and creates one
//      named CEO account from OS_DEMO_CEO_EMAIL / OS_DEMO_CEO_PASSWORD (/ OS_DEMO_CEO_NAME).
// It never reseeds a database that already has a company, and never overwrites an existing
// user's password, so redeploys keep whatever people have done in the app.
import "./env";
import { loadDemoActivity } from "../simulation/compass/activity";
import crypto from "node:crypto";
import { closePools, one, pool, q } from "../src/lib/db";
import { hashPassword } from "../src/lib/auth/password";
import { migrate } from "./migrate";
import { loadConfig } from "../src/lib/config/seed";
import { buildFinance } from "../simulation/infoshare/generate";
import { demoUsers, loadDemoData, personIdsFromDb } from "./seed";
import { addMonths } from "../src/lib/metrics/revenue";
import { loadBusiness } from "../src/lib/data/business";
import { backfillKpiHistory, refreshKpis } from "../src/lib/metrics/kpis";

/**
 * Brings an existing DEMONSTRATION instance up to date with simulated data added since it was
 * created (currently: the monthly P&L behind the Revenue and EBITDA KPIs). Adds only what is
 * missing; never touches anything people have entered.
 */
async function upgradeDemo() {
  const owner = pool("owner");
  const demo = await one<{ is_demo: boolean }>(owner, "select is_demo from os.companies limit 1");
  if (!demo?.is_demo) return;
  const config = loadConfig();
  // Finish a demonstration setup that was interrupted part-way (each step skips what exists).
  const claims = config.businessModel.kind === "claims_services";
  if (!(await one(owner, claims ? "select 1 from os.enquiries limit 1" : "select 1 from os.arr_monthly limit 1"))) {
    console.log("[setup] demonstration data incomplete (an earlier setup was interrupted): loading it now");
    process.env.OS_SEED_ALLOW_REMOTE = "true";
    await loadDemoData(config, await personIdsFromDb(config));
  } else if (claims) {
    // Management activity (meetings, issues, actions, scorecards, reports) added after first deploy; idempotent.
    const c = await owner.connect();
    try {
      await c.query("begin");
      await loadDemoActivity(c, await personIdsFromDb(config));
      await c.query("commit");
    } catch (e) { await c.query("rollback").catch(() => {}); throw e; } finally { c.release(); }
    console.log("[setup] demonstration management activity checked");
  }
  if (config.businessModel.kind !== "recurring_software") return; // later additions below are Infoshare+ only
  for (const [i, k] of config.kpis.entries()) {
    if (!k.comparable || (await one(owner, "select 1 from os.metrics where key = $1", [k.key]))) continue;
    const person = config.people.find((p) => p.key === k.owner);
    const ownerId = (await one<{ id: string }>(owner, "select id from os.crew_members where title = $1 order by sort_order limit 1", [person?.title ?? ""]))?.id ?? null;
    await q(owner, `insert into os.metrics(key, name, description, category, unit, decimals, frequency, direction, target_value, tolerance_pct, owner_id, is_key,
        in_weekly_scorecard, source, calc, domain, sort_order, comparable_key, aggregation)
      values ($1,$2,$3,'financial','currency',0,'monthly',$4,null,$5,$6,true,$7,'calculated',$8,$9,$10,$11,'flow')`,
      [k.key, k.name, k.definition ?? null, k.direction === "higher" ? "higher_is_better" : "lower_is_better", k.tolerancePct, ownerId, k.onScorecard, k.calc, k.domain, i, k.comparable]);
    console.log(`[setup] added KPI ${k.name}`);
  }
  if (await one(owner, "select 1 from os.finance_monthly limit 1")) return;
  const arr = await q<{ month: string; arr_pence: number }>(owner, "select month::text as month, sum(arr_pence)::bigint as arr_pence from os.arr_monthly group by 1");
  if (!arr.length) return;
  const through = arr.map((r) => r.month).sort().at(-1)!;
  const rows = buildFinance(arr.map((r) => ({ month: r.month, arr_pence: Number(r.arr_pence) })), through, addMonths(through, 3));
  const sync = pool("sync");
  for (const f of rows) {
    await q(sync, "insert into finance_monthly(month, line, scenario, amount_pence) values ($1,$2,$3,$4) on conflict do nothing", [f.month, f.line, f.scenario, f.amount_pence]);
  }
  const today = new Date().toISOString().slice(0, 10);
  const b = await loadBusiness(pool("agent"), today);
  await refreshKpis(pool("agent"), today, b);
  await backfillKpiHistory(pool("agent"), b, 13);
  console.log(`[setup] loaded ${rows.length} simulated finance rows (revenue and EBITDA)`);
}

async function main() {
  await migrate();
  const owner = pool("owner");
  const company = await one<{ name: string }>(owner, "select name from os.companies limit 1");

  if (!company) {
    if (process.env.OS_DEMO_SETUP !== "true") {
      console.log("[setup] empty database. For a demonstration instance set OS_DEMO_SETUP=true; for a real one run `npm run db:seed -- --no-simulation` and `npm run setup:admin`.");
      return;
    }
    const email = process.env.OS_DEMO_CEO_EMAIL?.trim();
    const password = process.env.OS_DEMO_CEO_PASSWORD;
    if (!email || !password || password.length < 12) {
      throw new Error("OS_DEMO_SETUP=true needs OS_DEMO_CEO_EMAIL and OS_DEMO_CEO_PASSWORD (12+ characters)");
    }
    process.env.OS_SEED_ALLOW_REMOTE = "true"; // this script is the explicit, one-time demo setup
    const { seed } = await import("./seed");
    const config = loadConfig();
    await seed({ simulate: true });
    console.log(`[setup] loaded the simulated ${config.company.name} dataset`);
    const demo = demoUsers(config);
    const ceoEmail = demo.find(([, role]) => role === "ceo")?.[0] ?? "";

    // The CEO takes the CEO seat in the Crew, so approvals, requests and tasks addressed to the
    // CEO are theirs. The seat is renamed only if a name is given.
    const seat = await one<{ person_id: string }>(owner, "select person_id from os.users where email = $1", [ceoEmail]);
    const name = process.env.OS_DEMO_CEO_NAME?.trim();
    if (seat?.person_id && name) {
      await q(owner, "update os.crew_members set full_name = $2, email = $3 where id = $1", [seat.person_id, name, email]);
    }
    // Shared-password demonstration accounts must not work on a reachable deployment.
    const off = await q(owner, "update os.users set active = false, password_hash = $1 where email = any($2::text[]) returning email",
      [hashPassword(crypto.randomBytes(32).toString("base64url")), demo.map(([e]) => e)]);
    await q(owner, "delete from os.sessions where user_id in (select id from os.users where not active)");
    console.log(`[setup] disabled ${off.length} demonstration accounts`);
    await q(owner, `insert into os.users(email, name, role, person_id, password_hash) values ($1, $2, 'ceo', $3, $4)
      on conflict (email) do nothing`, [email, name || "Chief Executive", seat?.person_id ?? null, hashPassword(password)]);
    console.log(`[setup] CEO account ready: ${email}`);
    return;
  }

  // Existing instance: add the CEO account if it is configured and missing; never reset a password.
  const email = process.env.OS_DEMO_CEO_EMAIL?.trim();
  if (email && process.env.OS_DEMO_CEO_PASSWORD) {
    const exists = await one(owner, "select 1 from os.users where lower(email) = lower($1)", [email]);
    if (!exists) {
      const seat = await one<{ id: string }>(owner, "select id from os.crew_members where title ilike 'chief executive%' order by sort_order limit 1");
      await q(owner, "insert into os.users(email, name, role, person_id, password_hash) values ($1, $2, 'ceo', $3, $4)",
        [email, process.env.OS_DEMO_CEO_NAME?.trim() || "Chief Executive", seat?.id ?? null, hashPassword(process.env.OS_DEMO_CEO_PASSWORD)]);
      console.log(`[setup] CEO account added: ${email}`);
    }
  }
  await upgradeDemo();
  // Shared-password demonstration accounts never stay active on a deployed instance (also covers
  // an earlier setup interrupted before it switched them off).
  if ((await one<{ is_demo: boolean }>(owner, "select is_demo from os.companies limit 1"))?.is_demo) {
    const demo = demoUsers(loadConfig()).map(([e]) => e).filter((e) => e.toLowerCase() !== (email ?? "").toLowerCase());
    const off = await q(owner, "update os.users set active = false, password_hash = $1 where active and email = any($2::text[]) returning email",
      [hashPassword(crypto.randomBytes(32).toString("base64url")), demo]);
    await q(owner, "delete from os.sessions where user_id in (select id from os.users where not active)");
    if (off.length) console.log(`[setup] disabled ${off.length} demonstration accounts`);
  }
  console.log(`[setup] ${company.name}: migrations up to date`);
}

main().then(closePools).catch(async (e) => { console.error(`[setup] ${e.message}`); await closePools(); process.exit(1); });
