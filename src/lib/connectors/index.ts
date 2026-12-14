// Connector registry and runner. A connector runs only for a data source management has approved
// for live read-only access; simulated and disabled sources are skipped without touching anything.
// File imports (calls-import.ts) are run by hand or by the telephony system's export job, not here.
import type pg from "pg";
import { q } from "../db";
import type { HttpDeps } from "./http";
import { syncGa4, type SyncResult } from "./ga4";

export type Connector = (db: pg.Pool, deps: { http?: HttpDeps; today?: Date }) => Promise<SyncResult>;

/** Data sources with a pull connector, by key. */
export const CONNECTORS: Record<string, Connector> = {
  ga4: syncGa4,
};

/** Runs every connector whose data source is read_only. `db` must be the os_sync pool. */
export async function runConnectors(db: pg.Pool, opts: { only?: string[]; http?: HttpDeps; today?: Date } = {}): Promise<{ key: string; result: SyncResult }[]> {
  const live = await q<{ key: string }>(db, "select key from data_sources where mode = 'read_only' order by key");
  const out: { key: string; result: SyncResult }[] = [];
  for (const { key } of live) {
    if (opts.only?.length && !opts.only.includes(key)) continue;
    const c = CONNECTORS[key];
    if (!c) continue;
    try {
      out.push({ key, result: await c(db, { http: opts.http, today: opts.today }) });
    } catch (e) {
      out.push({ key, result: { status: "failed", error: (e as Error).message } });
    }
  }
  return out;
}

/** True when at least one data source with a connector is approved for read-only access (cheap guard for the runtime). */
export async function anyLiveConnector(db: pg.Pool): Promise<boolean> {
  const r = await q<{ key: string }>(db, "select key from data_sources where mode = 'read_only' and read_approved_at is not null and key = any($1::text[])", [Object.keys(CONNECTORS)]);
  return r.length > 0;
}
