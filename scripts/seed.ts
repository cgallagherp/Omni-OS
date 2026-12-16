// Seeds the company's configuration and — only for simulated data sources — the simulated
// Infoshare+ dataset and demonstration users. Refuses non-local databases unless OS_SEED_ALLOW_REMOTE=true.
import "./env";
import { pool, connectionString, closePools } from "../src/lib/db";
import { loadConfig, seedCompany } from "../src/lib/config/seed";
import * as infoshareSim from "../simulation/infoshare/generate";
import * as compassSim from "../simulation/compass/generate";
import { loadDemoActivity } from "../simulation/compass/activity";
import type { CompanyConfig } from "../src/lib/config/schema";
import { hashPassword } from "../src/lib/auth/password";
import { backfillKpiHistory, refreshKpis } from "../src/lib/metrics/kpis";
import { loadBusiness } from "../src/lib/data/business";

export const DEMO_PASSWORD = "omni-os-demo-2026";
export const DEMO_USERS = [
  ["ceo@infoshare.example", "ceo", "ceo"],
  ["cfo@infoshare.example", "executive", "cfo"],
  ["cro@infoshare.example", "executive", "cro"],
  ["coo@infoshare.example", "executive", "coo"],
  ["admin@infoshare.example", "owner_admin", null],
  ["platform@infoshare.example", "manager", "eng_manager"],
] as const;

/** The simulation that matches the configured business model. */
export function simulationFor(config: CompanyConfig) {
  return config.businessModel.kind === "claims_services" ? compassSim : infoshareSim;
}
export function demoUsers(config: CompanyConfig): (readonly [string, string, string | null])[] {
  return config.demo?.users.map((u) => [u.email, u.role, u.person] as const) ?? DEMO_USERS.map(([e, r, p]) => [e, r, p] as const);
}

export async function seed({ simulate = true, today }: { simulate?: boolean; today?: string } = {}) {
  const host = new URL(connectionString("owner")).hostname;
  if (!["127.0.0.1", "localhost"].includes(host) && process.env.OS_SEED_ALLOW_REMOTE !== "true") {
    throw new Error(`refusing to seed non-local database ${host}`);
  }
  const config = loadConfig();
  const owner = await pool("owner").connect();
  let personId = new Map<string, string>();
  try {
    await owner.query("begin");
    ({ personId } = await seedCompany(owner, config));
    if (simulate) {
      for (const [email, role, person] of demoUsers(config)) {
        const name = person
          ? (await owner.query("select full_name as name from crew_members where id=$1", [personId.get(person)])).rows[0].name
          : "Company Administrator";
        await owner.query(
          `insert into users(email, name, role, person_id, password_hash) values ($1,$2,$3,$4,$5) on conflict (email) do nothing`,
          [email, name, role, person ? personId.get(person) : null, hashPassword(DEMO_PASSWORD)]);
      }
    }
    await owner.query("commit");
  } catch (e) {
    await owner.query("rollback").catch(() => {});
    throw e;
  } finally {
    owner.release();
  }
  if (simulate) await loadDemoData(config, personId, today);
  else {
    const day = today ?? new Date().toISOString().slice(0, 10);
    const b = await loadBusiness(pool("agent"), day);
    await refreshKpis(pool("agent"), day, b);
  }
}

/** Config person key → crew member id, for an existing database (email first, then title). */
export async function personIdsFromDb(config: CompanyConfig) {
  const rows = (await pool("owner").query("select id, lower(email) email, title from crew_members order by sort_order")).rows as { id: string; email: string | null; title: string | null }[];
  const personId = new Map<string, string>();
  for (const p of config.people) {
    const hit = rows.find((r) => r.email === p.email.toLowerCase()) ?? rows.find((r) => r.title === p.title);
    if (hit) personId.set(p.key, hit.id);
  }
  return personId;
}

/**
 * Loads the simulated demonstration data, step by step, skipping any step whose data is already
 * there. Safe to re-run: a setup interrupted part-way (e.g. a host restart) completes on the next run.
 */
export async function loadDemoData(config: CompanyConfig, personId: Map<string, string>, today?: string) {
  const log = (m: string) => console.log(`[seed] ${m}`);
  const owner = pool("owner");
  const has = async (sql: string) => ((await owner.query(sql)).rowCount ?? 0) > 0;
  const claims = config.businessModel.kind === "claims_services";
  if (!(await has(claims ? "select 1 from os.enquiries limit 1" : "select 1 from os.arr_monthly limit 1"))) {
    log("loading simulated governed data…");
    const sync = await pool("sync").connect();
    try {
      await sync.query("begin");
      await simulationFor(config).loadSimulation(sync, personId, { today });
      await sync.query("commit");
    } catch (e) { await sync.query("rollback").catch(() => {}); throw e; } finally { sync.release(); }
    log("governed data loaded");
  }
  if (!(await has("select 1 from os.ma_targets limit 1"))) {
    const c = await owner.connect();
    try {
      await c.query("begin");
      await c.query("select set_config('os.actor', 'setup', true)");
      await simulationFor(config).loadSimulationRecords(c, personId);
      await c.query("commit");
    } catch (e) { await c.query("rollback").catch(() => {}); throw e; } finally { c.release(); }
    log("management records loaded");
  }
  if (config.revenueEngine) { await compassSim.labelSimulatedCalls(pool("agent"), config.revenueEngine.objections); log("calls labelled"); }
  const day = today ?? new Date().toISOString().slice(0, 10);
  const b = await loadBusiness(pool("agent"), day);
  await refreshKpis(pool("agent"), day, b);
  await backfillKpiHistory(pool("agent"), b, 13);
  log("KPIs calculated");
  if (claims) {
    const c = await owner.connect();
    try {
      await c.query("begin");
      await loadDemoActivity(c, personId, { today });
      await c.query("commit");
    } catch (e) { await c.query("rollback").catch(() => {}); throw e; } finally { c.release(); }
    log("management activity loaded");
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const simulate = !process.argv.includes("--no-simulation");
  seed({ simulate })
    .then(() => { console.log(simulate ? `seeded with simulated data. Demo sign-in: ${demoUsers(loadConfig())[0][0]} / ${DEMO_PASSWORD}` : "seeded company configuration (no simulated data, no demo users). Next: npm run setup:admin"); return closePools(); })
    .catch(async (e) => { console.error(e); await closePools(); process.exit(1); });
}
