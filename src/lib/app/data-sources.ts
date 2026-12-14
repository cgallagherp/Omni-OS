// Data sources: credentials and live read-only approval (Settings → Data sources).
//
// * Saving a credential never changes a source's mode. Credentials are encrypted here
//   (AES-256-GCM) and written to source_secrets, which the web role can write but not read back;
//   it can read only the non-secret label (e.g. the service-account email) and dates.
// * Live read-only access takes two explicit steps: a request, then a confirmation by a person
//   with manage_integrations. The database stamps who approved it and when (008_connectors.sql),
//   and refuses the switch from anyone else.
// * "Test connection" runs one small read as the connector role (os_sync), only once approved.
import "server-only";
import { z } from "zod";
import type pg from "pg";
import { one, pool, q, tx } from "../db";
import { encryptSecret } from "../connectors/crypto";
import { parseServiceAccountKey } from "../connectors/google-auth";
import { GA4_SOURCE_KEY, propertyPath, testGa4Connection } from "../connectors/ga4";
import { ConnectorError } from "../connectors/http";
import { CONNECTORS } from "../connectors";
import { permissionsOf, PermissionError } from "./operations";

/** Providers whose connector needs a stored credential before live read-only access can be approved. */
export const CREDENTIAL_PROVIDERS = new Set(["google_analytics"]);

export interface DataSourceView {
  key: string; name: string; provider: string; domains: string[]; mode: string; status: string;
  last_sync_at: Date | null; last_error: string | null; config: Record<string, unknown>;
  read_requested_by: string | null; read_requested_at: Date | null; read_approved_by: string | null; read_approved_at: Date | null;
  write_approved_by: string | null; write_approved_at: Date | null;
  credential_label: string | null; credential_added_by: string | null; credential_added_at: Date | null; credential_updated_at: Date | null;
  last_run_status: string | null; last_run_at: Date | null; last_run_rows: number | null; last_run_synthetic: boolean | null;
  has_connector: boolean; needs_credential: boolean;
}

/** Everything the settings page shows. Never selects ciphertext (the web role cannot). */
export async function dataSourceViews(): Promise<DataSourceView[]> {
  const rows = await q<Omit<DataSourceView, "has_connector" | "needs_credential">>(pool("app"),
    `select d.key, d.name, d.provider, d.domains, d.mode, d.status, d.last_sync_at, d.last_error, d.config,
       d.read_requested_by, d.read_requested_at, d.read_approved_by, d.read_approved_at, d.write_approved_by, d.write_approved_at,
       s.label credential_label, s.created_by credential_added_by, s.created_at credential_added_at, s.updated_at credential_updated_at,
       r.status last_run_status, coalesce(r.finished_at, r.started_at) last_run_at, r.rows_loaded last_run_rows, r.synthetic last_run_synthetic
     from data_sources d
     left join source_secrets s on s.source_key = d.key
     left join lateral (select status, started_at, finished_at, rows_loaded, synthetic from sync_runs where source_key = d.key order by id desc limit 1) r on true
     order by d.name`);
  return rows.map((r) => ({ ...r, has_connector: !!CONNECTORS[r.key] || r.key === "telephony", needs_credential: CREDENTIAL_PROVIDERS.has(r.provider) }));
}

async function as<T>(userId: string, permission: string | null, fn: (c: pg.PoolClient, user: { name: string }) => Promise<T>): Promise<T> {
  return tx("app", async (c) => {
    const u = await one<{ name: string }>(c, "select name from users where id = $1 and active", [userId]);
    if (!u) throw new PermissionError("Your account is not active");
    if (permission && !(await permissionsOf(c, userId)).has(permission)) throw new PermissionError("Only a person who can manage integrations can do this");
    return fn(c, u);
  }, `user:${userId}`);
}

async function sourceFor(c: pg.ClientBase, key: string) {
  const s = await one<{ key: string; name: string; provider: string; mode: string; read_requested_at: Date | null }>(c, "select key, name, provider, mode, read_requested_at from data_sources where key = $1 for update", [key]);
  if (!s) throw new PermissionError("Unknown data source");
  return s;
}

const hasCredential = async (c: pg.ClientBase, key: string) => !!(await one(c, "select 1 from source_secrets where source_key = $1", [key]));

const Ga4Input = z.object({
  propertyId: z.string().trim().max(40).optional(),
  keyJson: z.string().max(20_000, "The key file is too large to be a service-account key").optional(),
});

/** Saves the GA4 property id and/or the service-account key. Does not change the mode. */
export async function saveGa4Settings(userId: string, input: { propertyId?: string; keyJson?: string }) {
  const i = Ga4Input.parse(input);
  const property = i.propertyId ? propertyPath(i.propertyId).replace("properties/", "") : undefined;
  const key = i.keyJson?.trim() ? parseServiceAccountKey(i.keyJson) : undefined;
  if (!property && !key) throw new ConnectorError("Enter a property id or a service-account key");
  // encrypt before opening the transaction so a missing OS_ENCRYPTION_KEY fails cleanly
  const ciphertext = key ? encryptSecret(JSON.stringify(key), GA4_SOURCE_KEY) : undefined;
  return as(userId, "manage_integrations", async (c, u) => {
    await sourceFor(c, GA4_SOURCE_KEY);
    if (property) await c.query("update data_sources set config = jsonb_set(config, '{propertyId}', to_jsonb($2::text)) where key = $1", [GA4_SOURCE_KEY, property]);
    if (key && ciphertext) {
      // update-then-insert: the web role may write secrets but not read them, so no ON CONFLICT (which needs SELECT)
      const upd = await c.query("update source_secrets set ciphertext = $2, label = $3, created_by = $4, created_at = now(), updated_at = now() where source_key = $1",
        [GA4_SOURCE_KEY, ciphertext, key.client_email, u.name]);
      if (!upd.rowCount) await c.query("insert into source_secrets(source_key, ciphertext, label, created_by) values ($1,$2,$3,$4)", [GA4_SOURCE_KEY, ciphertext, key.client_email, u.name]);
      // the audit trigger does not cover source_secrets (it would copy the ciphertext); record the fact only
      await c.query("insert into audit_log(actor, actor_id, entity_type, action, changes) values ($1,$2,'source_secrets','update',$3)",
        [`user:${userId}`, userId, { source_key: GA4_SOURCE_KEY, credential: { to: `service account ${key.client_email}` } }]);
    }
    return { propertyId: property ?? null, serviceAccount: key?.client_email ?? null };
  });
}

/** Asks for the source to be switched to live read-only access. Has no effect until confirmed. */
export async function requestReadOnly(userId: string, input: { key: string }) {
  const i = z.object({ key: z.string().min(1).max(60) }).parse(input);
  return as(userId, null, async (c, u) => {
    const s = await sourceFor(c, i.key);
    if (s.mode === "read_only" || s.mode === "live_write") throw new PermissionError(`${s.name} is already live`);
    if (CREDENTIAL_PROVIDERS.has(s.provider) && !(await hasCredential(c, i.key))) throw new PermissionError("Store a credential before requesting live access");
    await c.query("update data_sources set read_requested_by = $2, read_requested_at = now() where key = $1", [i.key, u.name]);
    return { key: i.key };
  });
}

export async function cancelReadOnlyRequest(userId: string, input: { key: string }) {
  const i = z.object({ key: z.string().min(1).max(60) }).parse(input);
  return as(userId, "manage_integrations", (c) => one(c, "update data_sources set read_requested_by = null, read_requested_at = null where key = $1 returning key", [i.key]));
}

/** Confirms a pending request: switches the source to read_only. The database records who approved it. */
export async function approveReadOnly(userId: string, input: { key: string }) {
  const i = z.object({ key: z.string().min(1).max(60) }).parse(input);
  return as(userId, "manage_integrations", async (c) => {
    const s = await sourceFor(c, i.key);
    if (s.mode !== "simulated" && s.mode !== "disabled") throw new PermissionError(`${s.name} is ${s.mode.replace("_", " ")}; only a simulated or disabled source can be switched to read only here`);
    if (!s.read_requested_at) throw new PermissionError("Request live read-only access first");
    if (CREDENTIAL_PROVIDERS.has(s.provider) && !(await hasCredential(c, i.key))) throw new PermissionError("No credential is stored for this source");
    return one(c, "update data_sources set mode = 'read_only', status = 'approved' where key = $1 returning key, read_approved_by", [i.key]);
  });
}

/** Withdraws live access: back to simulated data (the approval is cleared by the database). */
export async function returnToSimulated(userId: string, input: { key: string }) {
  const i = z.object({ key: z.string().min(1).max(60) }).parse(input);
  return as(userId, "manage_integrations", (c) => one(c, "update data_sources set mode = 'simulated', status = 'simulated' where key = $1 and mode = 'read_only' returning key", [i.key]));
}

/** One small read with the stored credential, as the connector role. Only for an approved read-only source. */
export async function testConnection(userId: string, input: { key: string }) {
  z.object({ key: z.literal(GA4_SOURCE_KEY, { message: "Connection tests are available for Google Analytics 4" }) }).parse(input);
  await as(userId, "manage_integrations", async () => null);
  return testGa4Connection(pool("sync"));
}
