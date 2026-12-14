// The company-owned autonomous runtime. Runs as its own process (container, VM or service)
// next to the database, independently of any open Claude session or the web app.
//   npm run runtime        long-running worker (tick every OS_TICK_SECONDS, default 30)
//   npm run runtime:tick   one pass and exit (cron-friendly)
import "./env";
import { pool, closePools, one } from "../src/lib/db";
import { Runtime } from "../src/lib/runtime/engine";
import { makeReasoner } from "../src/lib/agents/reasoners";
import { anyLiveConnector, runConnectors } from "../src/lib/connectors";

// Read-only connectors run from the worker every OS_SYNC_MINUTES (default 360; 0 switches it off),
// as the os_sync role. Nothing runs, and the sync pool is not even opened, while every source is
// simulated or disabled: only sources management approved for live read-only access are read.
const SYNC_EVERY_MIN = Number(process.env.OS_SYNC_MINUTES ?? 360);
let lastSync = 0;
async function maybeSync() {
  if (!(SYNC_EVERY_MIN > 0) || Date.now() - lastSync < SYNC_EVERY_MIN * 60_000) return;
  lastSync = Date.now();
  try {
    const live = await one<{ n: number }>(pool("agent"), "select count(*)::int n from data_sources where mode = 'read_only' and read_approved_at is not null");
    if (!live?.n || !(await anyLiveConnector(pool("sync")))) return;
    for (const { key, result } of await runConnectors(pool("sync"))) {
      console.log(`[runtime] sync ${key}: ${result.status}${result.status === "failed" ? ` ${result.error}` : result.status === "done" ? ` ${result.rows} rows` : ` (${result.reason})`}`);
    }
  } catch (e) {
    console.error(`[runtime] sync failed: ${(e as Error).message}`);
  }
}

async function main() {
  const db = pool("agent");
  const settings = await one<{ reasoner: string; default_model: string }>(db, "select reasoner, default_model from runtime_settings");
  const reasoner = makeReasoner(process.env.OS_REASONER ?? settings?.reasoner ?? "rules", { model: settings?.default_model });
  const rt = new Runtime({ db, reasoner, clock: process.env.OS_CLOCK ? { now: () => new Date(process.env.OS_CLOCK!) } : undefined });
  console.log(`[runtime] ${rt.workerId} reasoner=${reasoner.kind}`);
  if (process.argv.includes("--once")) {
    const ran = await rt.drain();
    for (const r of ran) console.log(`[runtime] ${r.kind}/${r.agent} ${r.status}${r.error ? ": " + r.error : ""}`);
    await closePools();
    return;
  }
  const every = Number(process.env.OS_TICK_SECONDS ?? 30) * 1000;
  let stopping = false;
  for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => { stopping = true; });
  while (!stopping) {
    await maybeSync();
    try {
      const r = await rt.tick();
      if (r.ran.length) console.log(`[runtime] ${new Date().toISOString()} ran ${r.ran.map((x) => `${x.kind}:${x.status}`).join(", ")}`);
    } catch (e) {
      console.error("[runtime] tick failed", e);
      await one(db, "update worker_heartbeats set last_error = $2 where worker_id = $1", [rt.workerId, String(e)]).catch(() => {});
    }
    await new Promise((res) => setTimeout(res, every));
  }
  await closePools();
}
main().catch(async (e) => { console.error(e); await closePools(); process.exit(1); });
