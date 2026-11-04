// Postgres-backed query builder with the same interface as the Supabase client Omni OS v1's
// pages and actions were written against, so the original screens run on this single-company
// database almost unchanged.
//  • Runs as the os_app role (never the agent or owner role) and records the signed-in user as
//    the audit actor on every write.
//  • There is one company: `company_id` filters are ignored and `company_id` keys are dropped
//    from writes. Authorisation is checked by the calling page or action against the user's
//    permissions (requireCompanyPermission); the agent authority boundary is in the database.
//  • Supports the subset v1 uses: select (column lists, count/head), eq/neq/gt/gte/lt/lte/like/
//    ilike/is/in/not/or/match, order, limit, range, single, maybeSingle, insert, update, upsert,
//    delete, and rpc. Embedded relation selects are not supported and raise a clear error.
import "server-only";
import { pool } from "../db";
import type { Database } from "./database.types";
import { getViewer } from "../auth/session";

type Tables = Database["public"]["Tables"];
type RowOf<T extends string> = T extends keyof Tables ? Tables[T]["Row"] : Record<string, unknown>;
type InsertOf<T extends string> = T extends keyof Tables ? Partial<Tables[T]["Insert"]> & Record<string, unknown> : Record<string, unknown>;

export interface PgError { message: string; code?: string; details?: string; hint?: string }
export interface Result<D> { data: D; error: PgError | null; count: number | null; status: number }

const ident = (s: string) => {
  if (!/^[a-z_][a-z0-9_]*$/i.test(s)) throw new Error(`invalid identifier: ${s}`);
  return `"${s}"`;
};

function parseValue(v: string): unknown {
  if (v === "null") return null;
  if (v === "true") return true;
  if (v === "false") return false;
  return v.replace(/^"|"$/g, "");
}

type Cond = (param: (v: unknown) => string) => string;

class Builder<T extends string, R> implements PromiseLike<Result<R>> {
  private op: "select" | "insert" | "update" | "upsert" | "delete" = "select";
  private cols = "*";
  private countMode: "exact" | null = null;
  private head = false;
  private conds: Cond[] = [];
  private orders: string[] = [];
  private lim: number | null = null;
  private off: number | null = null;
  private rows: Record<string, unknown>[] = [];
  private patch: Record<string, unknown> = {};
  private conflict: string | null = null;
  private ignoreDup = false;
  private returning = false;
  private mode: "many" | "single" | "maybe" = "many";

  constructor(private table: T, private actor: string | null) {}

  select(cols = "*", opts: { count?: "exact" | "planned" | "estimated"; head?: boolean } = {}) {
    if (this.op === "select") {
      if (/[()!]/.test(cols)) throw new Error(`Embedded selects are not supported (${this.table}: ${cols}); query the related table separately.`);
      this.cols = cols.split(",").map((c) => c.trim()).filter((c) => c && c !== "company_id").map((c) => {
        if (c === "*") return "*";
        const [alias, col] = c.includes(":") ? c.split(":").map((x) => x.trim()) : [null, c];
        return alias ? `${ident(col)} as ${ident(alias)}` : ident(col);
      }).join(", ") || "*";
      this.countMode = opts.count ? "exact" : null;
      this.head = !!opts.head;
    } else this.returning = true;
    return this as unknown as Builder<T, R>;
  }

  private where(col: string, sqlOp: string, value: unknown) {
    if (col === "company_id") return this;
    this.conds.push((p) => `${ident(col)} ${sqlOp} ${p(value)}`);
    return this;
  }
  eq(col: string, v: unknown) { return v === null ? this.is(col, null) : this.where(col, "=", v); }
  neq(col: string, v: unknown) { return this.where(col, "is distinct from", v); }
  gt(col: string, v: unknown) { return this.where(col, ">", v); }
  gte(col: string, v: unknown) { return this.where(col, ">=", v); }
  lt(col: string, v: unknown) { return this.where(col, "<", v); }
  lte(col: string, v: unknown) { return this.where(col, "<=", v); }
  like(col: string, v: string) { return this.where(col, "like", v); }
  ilike(col: string, v: string) { return this.where(col, "ilike", v); }
  is(col: string, v: null | boolean) {
    if (col === "company_id") return this;
    this.conds.push(() => `${ident(col)} is ${v === null ? "null" : v ? "true" : "false"}`);
    return this;
  }
  in(col: string, vs: readonly unknown[]) {
    if (col === "company_id") return this;
    this.conds.push((p) => `${ident(col)} = any(${p(vs)})`);
    return this;
  }
  match(obj: Record<string, unknown>) { for (const [k, v] of Object.entries(obj)) this.eq(k, v); return this; }
  not(col: string, op: string, v: unknown) {
    if (col === "company_id") return this;
    if (op === "is") { this.conds.push(() => `${ident(col)} is not ${v === null || v === "null" ? "null" : v ? "true" : "false"}`); return this; }
    if (op === "in") {
      const list = typeof v === "string" ? v.replace(/^\(|\)$/g, "").split(",").map((x) => parseValue(x.trim())) : (v as unknown[]);
      this.conds.push((p) => `not (${ident(col)} = any(${p(list)}))`);
      return this;
    }
    const map: Record<string, string> = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=", like: "like", ilike: "ilike" };
    this.conds.push((p) => `not (${ident(col)} ${map[op]} ${p(v)})`);
    return this;
  }
  /** PostgREST `or` syntax: "a.eq.1,b.is.null,c.in.(x,y)" */
  or(expr: string) {
    const parts = expr.match(/([a-z_]+)\.(eq|neq|gt|gte|lt|lte|is|in|like|ilike)\.(\([^)]*\)|[^,]*)/gi) ?? [];
    this.conds.push((param) => {
      const sql = parts.map((p) => {
        const [, col, op, raw] = p.match(/([a-z_]+)\.([a-z]+)\.(.*)/i)!;
        if (op === "is") return `${ident(col)} is ${raw === "null" ? "null" : raw === "true" ? "true" : "false"}`;
        if (op === "in") return `${ident(col)} = any(${param(raw.replace(/^\(|\)$/g, "").split(",").map((x) => parseValue(x.trim())))})`;
        const map: Record<string, string> = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=", like: "like", ilike: "ilike" };
        return `${ident(col)} ${map[op]} ${param(parseValue(raw))}`;
      }).join(" or ");
      return `(${sql || "false"})`;
    });
    return this;
  }
  filter(col: string, op: string, v: unknown) {
    const map: Record<string, string> = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=", like: "like", ilike: "ilike" };
    if (op === "is") return this.is(col, v === "null" ? null : (v as boolean | null));
    if (op === "in") return this.in(col, typeof v === "string" ? v.replace(/^\(|\)$/g, "").split(",").map((x) => parseValue(x.trim())) : (v as unknown[]));
    if (!map[op]) throw new Error(`unsupported filter operator ${op}`);
    return this.where(col, map[op], v);
  }
  order(col: string, opts: { ascending?: boolean; nullsFirst?: boolean } = {}) {
    this.orders.push(`${ident(col)} ${opts.ascending === false ? "desc" : "asc"}${opts.nullsFirst === undefined ? "" : opts.nullsFirst ? " nulls first" : " nulls last"}`);
    return this;
  }
  limit(n: number) { this.lim = n; return this; }
  range(from: number, to: number) { this.off = from; this.lim = to - from + 1; return this; }
  single() { this.mode = "single"; return this as unknown as Builder<T, R extends (infer E)[] ? E : R>; }
  maybeSingle() { this.mode = "maybe"; return this as unknown as Builder<T, (R extends (infer E)[] ? E : R) | null>; }

  insert(values: InsertOf<T> | InsertOf<T>[]) { this.op = "insert"; this.rows = (Array.isArray(values) ? values : [values]) as Record<string, unknown>[]; return this; }
  upsert(values: InsertOf<T> | InsertOf<T>[], opts: { onConflict?: string; ignoreDuplicates?: boolean } = {}) {
    this.op = "upsert"; this.rows = (Array.isArray(values) ? values : [values]) as Record<string, unknown>[];
    this.conflict = opts.onConflict ?? "id"; this.ignoreDup = !!opts.ignoreDuplicates; return this;
  }
  update(values: Partial<InsertOf<T>>) { this.op = "update"; this.patch = values as Record<string, unknown>; return this; }
  delete() { this.op = "delete"; return this; }

  private build(): { sql: string; params: unknown[] } {
    const params: unknown[] = [];
    const param = (v: unknown) => { params.push(v); return `$${params.length}`; };
    const whereSql = () => (this.conds.length ? ` where ${this.conds.map((c) => c(param)).join(" and ")}` : "");
    const t = ident(this.table);
    const clean = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([k, v]) => k !== "company_id" && v !== undefined));
    const lit = (v: unknown) => (v !== null && typeof v === "object" && !(v instanceof Date) && !Array.isArray(v) ? JSON.stringify(v) : Array.isArray(v) && v.some((x) => x && typeof x === "object") ? JSON.stringify(v) : v);
    if (this.op === "select") {
      const w = whereSql();
      if (this.head) return { sql: `select count(*)::int as count from ${t}${w}`, params };
      const cnt = this.countMode ? ", count(*) over ()::int as __count" : "";
      let sql = `select ${this.cols}${cnt} from ${t}${w}`;
      if (this.orders.length) sql += ` order by ${this.orders.join(", ")}`;
      if (this.lim !== null) sql += ` limit ${Math.max(0, Math.floor(this.lim))}`;
      if (this.off !== null) sql += ` offset ${Math.max(0, Math.floor(this.off))}`;
      return { sql, params };
    }
    if (this.op === "insert" || this.op === "upsert") {
      const rows = this.rows.map(clean);
      const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
      if (!cols.length) return { sql: `insert into ${t} default values returning *`, params };
      const values = rows.map((r) => `(${cols.map((c) => (c in r ? (params.push(lit(r[c])), `$${params.length}`) : "default")).join(", ")})`).join(", ");
      let sql = `insert into ${t} (${cols.map(ident).join(", ")}) values ${values}`;
      if (this.op === "upsert") {
        const keys = this.conflict!.split(",").map((s) => s.trim()).filter((k) => k !== "company_id");
        const upd = cols.filter((c) => !keys.includes(c));
        sql += ` on conflict (${keys.map(ident).join(", ")}) ` + (this.ignoreDup || !upd.length ? "do nothing" : `do update set ${upd.map((c) => `${ident(c)} = excluded.${ident(c)}`).join(", ")}`);
      }
      return { sql: sql + " returning *", params };
    }
    if (this.op === "update") {
      const patch = clean(this.patch);
      const sets = Object.entries(patch).map(([k, v]) => { params.push(lit(v)); return `${ident(k)} = $${params.length}`; });
      if (!sets.length) return { sql: `select * from ${t} where false`, params };
      return { sql: `update ${t} set ${sets.join(", ")}${whereSql()} returning *`, params };
    }
    return { sql: `delete from ${t}${whereSql()} returning *`, params };
  }

  async execute(): Promise<Result<R>> {
    let built: { sql: string; params: unknown[] };
    try { built = this.build(); } catch (e) { return { data: null as R, error: { message: (e as Error).message }, count: null, status: 400 }; }
    const client = await pool("app").connect();
    try {
      await client.query("begin");
      if (this.actor) await client.query("select set_config('os.actor', $1, true)", [this.actor]);
      const res = await client.query(built.sql, built.params);
      await client.query("commit");
      if (this.op === "select" && this.head) return { data: null as R, error: null, count: res.rows[0]?.count ?? 0, status: 200 };
      let rows = res.rows.map((r) => normalise(r));
      let count: number | null = null;
      if (this.countMode) { count = rows[0]?.__count ?? 0; rows = rows.map(({ __count, ...r }) => { void __count; return r; }); }
      if (this.op !== "select" && !this.returning) return { data: null as R, error: null, count, status: 201 };
      if (this.mode === "single") {
        if (rows.length !== 1) return { data: null as R, error: { message: rows.length ? "multiple rows returned" : "no rows returned", code: "PGRST116" }, count, status: 406 };
        return { data: rows[0] as R, error: null, count, status: 200 };
      }
      if (this.mode === "maybe") return { data: (rows[0] ?? null) as R, error: rows.length > 1 ? { message: "multiple rows returned", code: "PGRST116" } : null, count, status: 200 };
      return { data: rows as R, error: null, count, status: 200 };
    } catch (e) {
      await client.query("rollback").catch(() => {});
      const err = e as { message: string; code?: string; detail?: string; hint?: string };
      return { data: null as R, error: { message: err.message, code: err.code, details: err.detail, hint: err.hint }, count: null, status: 400 };
    } finally {
      client.release();
    }
  }

  then<A = Result<R>, B = never>(ok?: ((v: Result<R>) => A | PromiseLike<A>) | null, fail?: ((e: unknown) => B | PromiseLike<B>) | null): PromiseLike<A | B> {
    return this.execute().then(ok, fail);
  }
}

/** Dates/timestamps as ISO strings, as PostgREST returns them. */
function normalise(r: Record<string, unknown>) {
  for (const [k, v] of Object.entries(r)) if (v instanceof Date) r[k] = v.toISOString();
  return r as Record<string, unknown> & { __count?: number };
}

export interface Client {
  from<T extends string>(table: T): Builder<T, RowOf<T>[]>;
  rpc<D = unknown>(fn: string, args?: Record<string, unknown>): PromiseLike<Result<D>>;
  auth: { getUser(): Promise<{ data: { user: { id: string; email: string } | null }; error: null }> };
}

export function clientFor(actor: string | null): Client {
  return {
    from: <T extends string>(table: T) => new Builder<T, RowOf<T>[]>(table, actor),
    rpc: async <D,>(fn: string, args: Record<string, unknown> = {}) => {
      const entries = Object.entries(args).filter(([k]) => k !== "p_company_id");
      const sql = `select * from ${ident(fn)}(${entries.map(([k], i) => `${ident(k)} => $${i + 1}`).join(", ")})`;
      const client = await pool("app").connect();
      try {
        await client.query("begin");
        if (actor) await client.query("select set_config('os.actor', $1, true)", [actor]);
        const res = await client.query(sql, entries.map(([, v]) => (v !== null && typeof v === "object" ? JSON.stringify(v) : v)));
        await client.query("commit");
        const row = res.rows[0];
        const single = res.fields.length === 1 && res.rows.length <= 1;
        return { data: (single ? (row ? row[res.fields[0].name] : null) : res.rows) as D, error: null, count: null, status: 200 };
      } catch (e) {
        await client.query("rollback").catch(() => {});
        return { data: null as D, error: { message: (e as Error).message, code: (e as { code?: string }).code }, count: null, status: 400 };
      } finally { client.release(); }
    },
    auth: {
      getUser: async () => {
        const v = await getViewer();
        return { data: { user: v ? { id: v.id, email: v.email } : null }, error: null };
      },
    },
  };
}

/** The signed-in user's client (writes are audited as them). */
export async function createClient(): Promise<Client> {
  const v = await getViewer();
  return clientFor(v ? `user:${v.id}` : null);
}
export type Supabase = Client;
