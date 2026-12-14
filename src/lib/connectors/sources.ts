// Shared plumbing for connectors. Everything here runs as the os_sync role, which can read
// data_sources and source_secrets, write governed tables and sync_runs, and update only a data
// source's status, last_sync_at and last_error.
import { one, type Queryable } from "../db";
import { decryptSecret } from "./crypto";

export interface DataSourceRow {
  key: string;
  name: string;
  provider: string;
  mode: "disabled" | "simulated" | "read_only" | "live_write";
  status: string;
  config: Record<string, unknown>;
  read_approved_by: string | null;
  read_approved_at: Date | null;
  last_sync_at: Date | null;
}

export class NotApprovedError extends Error {}

export async function loadSource(db: Queryable, key: string): Promise<DataSourceRow | null> {
  return one<DataSourceRow>(db, "select key, name, provider, mode, status, config, read_approved_by, read_approved_at, last_sync_at from data_sources where key = $1", [key]);
}

/**
 * Live data is read only from a source management has approved for live read-only access.
 * Simulated, disabled and unapproved sources are refused; so is live_write (a connector never
 * needs write access to read, and must not be run with it).
 */
export function assertLiveReadOnly(s: DataSourceRow | null, key: string): asserts s is DataSourceRow {
  if (!s) throw new NotApprovedError(`Data source ${key} is not configured`);
  if (s.mode !== "read_only") throw new NotApprovedError(`${s.name} is ${s.mode.replace("_", " ")}; live read-only access has not been approved`);
  if (!s.read_approved_at || !s.read_approved_by) throw new NotApprovedError(`${s.name} is marked read only but no approval is recorded; approve it in Settings → Data sources`);
}

export async function loadSecret(db: Queryable, key: string): Promise<string | null> {
  const r = await one<{ ciphertext: string }>(db, "select ciphertext from source_secrets where source_key = $1", [key]);
  return r ? decryptSecret(r.ciphertext, key) : null;
}

export async function hasSecret(db: Queryable, key: string): Promise<boolean> {
  return !!(await one(db, "select 1 from source_secrets where source_key = $1", [key]));
}

export async function startRun(db: Queryable, key: string, synthetic = false): Promise<number> {
  const r = await one<{ id: number }>(db, "insert into sync_runs(source_key, status, synthetic) values ($1,'running',$2) returning id", [key, synthetic]);
  return r!.id;
}

export async function finishRun(db: Queryable, runId: number, key: string, result: { ok: true; rows: number } | { ok: false; error: string }) {
  if (result.ok) {
    await db.query("update sync_runs set status='done', finished_at=now(), rows_loaded=$2 where id=$1", [runId, result.rows]);
    await db.query("update data_sources set status='connected', last_sync_at=now(), last_error=null where key=$1", [key]);
  } else {
    await db.query("update sync_runs set status='failed', finished_at=now(), error=$2 where id=$1", [runId, result.error.slice(0, 2000)]);
    await db.query("update data_sources set status='error', last_error=$2 where key=$1", [key, result.error.slice(0, 1000)]);
  }
}

/** Whether a live (non-synthetic) sync of this source has ever completed. */
export async function hasCompletedLiveRun(db: Queryable, key: string): Promise<boolean> {
  return !!(await one(db, "select 1 from sync_runs where source_key = $1 and status = 'done' and not synthetic limit 1", [key]));
}
