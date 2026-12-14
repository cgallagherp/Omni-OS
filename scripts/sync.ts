// Runs the read-only connectors for every data source management has approved for live
// read-only access (Settings → Data sources). Simulated and disabled sources are skipped.
//   npm run sync               all approved connectors
//   npm run sync -- ga4        only GA4
// Runs as the os_sync role (SYNC_DATABASE_URL, or DATABASE_URL with OS_SYNC_PASSWORD).
import "./env";
import { closePools, pool } from "../src/lib/db";
import { runConnectors } from "../src/lib/connectors";

async function main() {
  const only = process.argv.slice(2).filter((a) => !a.startsWith("-"));
  const results = await runConnectors(pool("sync"), { only });
  if (!results.length) console.log("[sync] no data source with a connector is approved for live read-only access; nothing to do");
  let failed = false;
  for (const { key, result: r } of results) {
    if (r.status === "done") console.log(`[sync] ${key}: ${r.rows} rows ${r.range.startDate}..${r.range.endDate}${r.backfill ? " (first-connect backfill)" : ""} via ${r.eventMetric}${r.quota.tokensPerDayRemaining !== undefined ? `; ${r.quota.tokensPerDayRemaining} daily quota tokens left` : ""}`);
    else if (r.status === "skipped") console.log(`[sync] ${key}: skipped (${r.reason})`);
    else { failed = true; console.error(`[sync] ${key}: failed: ${r.error}`); }
  }
  await closePools();
  if (failed) process.exit(1);
}
main().catch(async (e) => { console.error(`[sync] ${(e as Error).message}`); await closePools(); process.exit(1); });
