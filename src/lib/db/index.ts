// Database access. Three roles, three pools — the runtime never holds the web app's
// privileges and the web app never holds the agents'. All connections use search_path=os.
import pg from "pg";

export type Role = "owner" | "app" | "agent" | "sync";

// Return numeric/bigint as numbers. Money is held in pence (bigint) and stays well within 2^53.
pg.types.setTypeParser(20, (v) => Number(v)); // int8
pg.types.setTypeParser(1700, (v) => Number(v)); // numeric
pg.types.setTypeParser(1082, (v) => v); // date stays 'YYYY-MM-DD'

const ENV: Record<Role, string> = {
  owner: "DATABASE_URL",
  app: "APP_DATABASE_URL",
  agent: "AGENT_DATABASE_URL",
  sync: "SYNC_DATABASE_URL",
};

export function connectionString(role: Role): string {
  const url = process.env[ENV[role]];
  if (url) return url;
  const base = process.env.DATABASE_URL;
  if (!base) throw new Error(`${ENV[role]} (or DATABASE_URL) is not set`);
  if (role === "owner") return base;
  // Local development convenience: same server, role user. Production must set each URL.
  const u = new URL(base);
  u.username = `os_${role}`;
  u.password = process.env[`OS_${role.toUpperCase()}_PASSWORD`] ?? "";
  return u.toString();
}

const g = globalThis as unknown as { __osPools?: Partial<Record<Role, pg.Pool>> };
g.__osPools ??= {};

export function pool(role: Role): pg.Pool {
  const pools = g.__osPools!;
  if (!pools[role]) {
    pools[role] = new pg.Pool({
      connectionString: connectionString(role),
      max: role === "app" ? 10 : 5,
      options: "-c search_path=os,public",
    });
  }
  return pools[role]!;
}

export type Queryable = Pick<pg.Pool, "query"> | pg.PoolClient;

export async function q<T extends pg.QueryResultRow = Record<string, unknown>>(
  db: Queryable, text: string, params: unknown[] = [],
): Promise<T[]> {
  const r = await db.query<T>(text, params);
  return r.rows;
}

export async function one<T extends pg.QueryResultRow = Record<string, unknown>>(
  db: Queryable, text: string, params: unknown[] = [],
): Promise<T | null> {
  const r = await db.query<T>(text, params);
  return r.rows[0] ?? null;
}

export async function tx<T>(role: Role, fn: (c: pg.PoolClient) => Promise<T>, actor?: string): Promise<T> {
  const c = await pool(role).connect();
  try {
    await c.query("begin");
    if (actor) await c.query("select set_config('os.actor', $1, true)", [actor]);
    const out = await fn(c);
    await c.query("commit");
    return out;
  } catch (e) {
    await c.query("rollback").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

export async function closePools() {
  const pools = g.__osPools!;
  await Promise.all(Object.values(pools).map((p) => p?.end()));
  g.__osPools = {};
}
