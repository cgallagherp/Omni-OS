// Applies db/migrations in order. Creates the os_app / os_agent / os_sync roles if missing
// (passwords from OS_APP_PASSWORD / OS_AGENT_PASSWORD / OS_SYNC_PASSWORD).
// --reset drops the os schema first (refused unless the database is local or OS_ALLOW_RESET=true).
import "./env";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { connectionString } from "../src/lib/db";

export async function migrate({ reset = false, quiet = false } = {}) {
  const url = connectionString("owner");
  const host = new URL(url).hostname;
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    for (const r of ["app", "agent", "sync"]) {
      const name = `os_${r}`;
      const pw = process.env[`OS_${r.toUpperCase()}_PASSWORD`];
      const exists = await client.query("select 1 from pg_roles where rolname = $1", [name]);
      if (!exists.rowCount) {
        try {
          await client.query(`create role ${name} login ${pw ? `password '${pw.replace(/'/g, "''")}'` : ""}`);
        } catch (e) {
          throw new Error(`cannot create database role ${name} (${(e as Error).message}). The DATABASE_URL user needs the CREATEROLE privilege, or create os_app, os_agent and os_sync yourself and set APP_/AGENT_/SYNC_DATABASE_URL.`);
        }
      }
      else if (pw) await client.query(`alter role ${name} password '${pw.replace(/'/g, "''")}'`);
    }
    if (reset) {
      if (!["127.0.0.1", "localhost"].includes(host) && process.env.OS_ALLOW_RESET !== "true") {
        throw new Error(`refusing to reset non-local database ${host} (set OS_ALLOW_RESET=true)`);
      }
      await client.query("drop schema if exists os cascade");
    }
    await client.query("create schema if not exists os");
    await client.query("create table if not exists os.schema_migrations (name text primary key, applied_at timestamptz not null default now())");
    const dir = path.join(process.cwd(), "db/migrations");
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
    const done = new Set((await client.query("select name from os.schema_migrations")).rows.map((r) => r.name));
    for (const f of files) {
      if (done.has(f)) continue;
      const sql = fs.readFileSync(path.join(dir, f), "utf8");
      await client.query("begin");
      try {
        await client.query(sql);
        await client.query("insert into os.schema_migrations(name) values ($1)", [f]);
        await client.query("commit");
        if (!quiet) console.log(`applied ${f}`);
      } catch (e) {
        await client.query("rollback");
        throw new Error(`${f}: ${(e as Error).message}`);
      }
    }
  } finally {
    await client.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  migrate({ reset: process.argv.includes("--reset") }).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
