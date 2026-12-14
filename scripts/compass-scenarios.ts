// The Compass CHC (claims services) acceptance scenarios, run against the real runtime on the
// simulated Compass data. Uses its own database (COMPASS_TEST_DATABASE_URL, default
// omni_os_compass_test) so it never touches the Infoshare+ test database or the Compass dev DB.
//
//   10 Dec 2026  the agents detect and investigate: the redesigned paid-search landing page, first-call
//                script drift, advocacy attach, DST delays in two ICBs, complaints, and unbudgeted
//                regional TV; interventions are created with owners and measures.
//                Management then does the work — except the TV review, which is left undone.
//   Jan–Apr 2027 time passes; the simulated world responds only to what was done. Verify judges each
//                intervention from the governed data: the work that was done recovers, the TV
//                overspend continues and its case is reopened rather than declared a success.
import pg from "pg";
import { closePools, pool, q } from "../src/lib/db";

export const COMPASS_TEST_DB = process.env.COMPASS_TEST_DATABASE_URL ?? "postgres://postgres@127.0.0.1:54329/omni_os_compass_test";
export const SUBJECTS = {
  page: "leads:page:/free-chc-assessment", script: "sales:script:first_call", attach: "sales:attach:stage1_report:advocacy",
  overdue: "delivery:overdue:advocacy", complaints: "clients:complaints", tv: "cost:category:marketing_regional_tv",
} as const;
export const DONE_TASKS: [string, string][] = [
  ["marketing.director@compass.example", "A/B test /free-chc-assessment%"],
  ["sales.director@compass.example", "Refresher training on DST domain walk-through%"],
  ["coo@compass.example", "Escalate DST bookings with%"],
  ["coo@compass.example", "Plan updates for families waiting%"],
  ["sales.director@compass.example", "Review how advocacy is recommended%"],
  ["coo@compass.example", "Review delay-linked complaints%"],
];

/** Point this process at the Compass test database (creating it if needed). Call before any pool is used. */
export async function switchToCompassDb() {
  await closePools();
  const u = new URL(COMPASS_TEST_DB);
  const name = u.pathname.slice(1);
  const admin = new pg.Client({ connectionString: Object.assign(new URL(COMPASS_TEST_DB), { pathname: "/postgres" }).toString() });
  await admin.connect();
  try { if (!(await admin.query("select 1 from pg_database where datname = $1", [name])).rowCount) await admin.query(`create database "${name}"`); }
  finally { await admin.end(); }
  process.env.DATABASE_URL = COMPASS_TEST_DB;
  process.env.OS_COMPANY_CONFIG = "config/compass-chc.json";
  for (const k of ["APP_DATABASE_URL", "AGENT_DATABASE_URL", "SYNC_DATABASE_URL"]) delete process.env[k];
}

export async function snapshot() {
  const app = pool("app");
  const invs = await q<{ id: string; subject: string; status: string; reopen_count: number; title: string }>(app, "select id, subject, status, reopen_count, title from investigations order by opened_at");
  const out: Record<string, { status: string; reopen: number; title: string; outcomes: { title: string; status: string; verdict: string | null; actual: number | null; target: number | null }[] }> = {};
  for (const i of invs) {
    const oc = await q<{ title: string; status: string; verdict: string | null; actual: number | null; target: number | null }>(app,
      `select v.title, v.status, o.verdict, o.actual, o.target from interventions v left join lateral (select * from outcomes o where o.intervention_id = v.id order by measured_at desc limit 1) o on true
        where v.investigation_id = $1 order by v.created_at`, [i.id]);
    out[i.subject] = { status: i.status, reopen: i.reopen_count, title: i.title, outcomes: oc };
  }
  return out;
}

export async function runCompassScenarios(verbose = true, hooks: { afterDetection?: () => Promise<void> } = {}) {
  await switchToCompassDb();
  const { migrate } = await import("./migrate");
  const { seed } = await import("./seed");
  const { CompassScenario } = await import("../simulation/compass/scenario");
  const log = (...a: unknown[]) => { if (verbose) console.log(...a); };
  await migrate({ reset: true, quiet: true });
  await seed({ today: "2026-12-10" });
  const s = new CompassScenario("2026-12-10T08:00:00Z");
  await s.run();
  log("10 Dec 2026 — investigations:", Object.entries(await snapshot()).map(([k, v]) => `${k} (${v.status})`).join(", "));
  await hooks.afterDetection?.();
  for (const [who, title] of DONE_TASKS) log(`  ${who} completes "${title.replace("%", "…")}":`, await s.completeTasks(who, title));
  for (const d of ["2027-01-10", "2027-02-10", "2027-04-10"]) {
    await s.advanceTo(`${d}T08:00:00Z`);
    await s.run();
    log(`${d}:`, Object.entries(await snapshot()).filter(([k]) => Object.values(SUBJECTS).includes(k as never))
      .map(([k, v]) => `${k} ${v.status}${v.reopen ? ` (reopened ${v.reopen})` : ""} [${v.outcomes.map((o) => `${o.status}/${o.verdict ?? "-"}`).join(", ")}]`).join("; "));
  }
  return snapshot();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runCompassScenarios(!process.argv.includes("--quiet")).then(closePools).catch(async (e) => { console.error(e); await closePools(); process.exit(1); });
}
