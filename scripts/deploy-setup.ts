// Runs before every web deploy (Railway "pre-deploy command", or by hand on any host):
//   1. applies pending migrations (idempotent);
//   2. on an EMPTY database with OS_DEMO_SETUP=true, loads the simulated Infoshare+ dataset for a
//      demonstration instance, switches off the shared-password demo accounts, and creates one
//      named CEO account from OS_DEMO_CEO_EMAIL / OS_DEMO_CEO_PASSWORD (/ OS_DEMO_CEO_NAME).
// It never reseeds a database that already has a company, and never overwrites an existing
// user's password, so redeploys keep whatever people have done in the app.
import "./env";
import crypto from "node:crypto";
import { closePools, one, pool, q } from "../src/lib/db";
import { hashPassword } from "../src/lib/auth/password";
import { migrate } from "./migrate";

async function main() {
  await migrate();
  const owner = pool("owner");
  const company = await one<{ name: string }>(owner, "select name from os.companies limit 1");

  if (!company) {
    if (process.env.OS_DEMO_SETUP !== "true") {
      console.log("[setup] empty database. For a demonstration instance set OS_DEMO_SETUP=true; for a real one run `npm run db:seed -- --no-simulation` and `npm run setup:admin`.");
      return;
    }
    const email = process.env.OS_DEMO_CEO_EMAIL?.trim();
    const password = process.env.OS_DEMO_CEO_PASSWORD;
    if (!email || !password || password.length < 12) {
      throw new Error("OS_DEMO_SETUP=true needs OS_DEMO_CEO_EMAIL and OS_DEMO_CEO_PASSWORD (12+ characters)");
    }
    process.env.OS_SEED_ALLOW_REMOTE = "true"; // this script is the explicit, one-time demo setup
    const { seed } = await import("./seed");
    await seed({ simulate: true });
    console.log("[setup] loaded the simulated Infoshare+ dataset");

    // The CEO takes the CEO seat in the Crew, so approvals, requests and tasks addressed to the
    // CEO are theirs. The seat is renamed only if a name is given.
    const seat = await one<{ person_id: string }>(owner, "select person_id from os.users where email = 'ceo@infoshare.example'");
    const name = process.env.OS_DEMO_CEO_NAME?.trim();
    if (seat?.person_id && name) {
      await q(owner, "update os.crew_members set full_name = $2, email = $3 where id = $1", [seat.person_id, name, email]);
    }
    // Shared-password demonstration accounts must not work on a reachable deployment.
    const off = await q(owner, "update os.users set active = false, password_hash = $1 where email like '%@infoshare.example' returning email",
      [hashPassword(crypto.randomBytes(32).toString("base64url"))]);
    await q(owner, "delete from os.sessions where user_id in (select id from os.users where not active)");
    console.log(`[setup] disabled ${off.length} demonstration accounts`);
    await q(owner, `insert into os.users(email, name, role, person_id, password_hash) values ($1, $2, 'ceo', $3, $4)
      on conflict (email) do nothing`, [email, name || "Chief Executive", seat?.person_id ?? null, hashPassword(password)]);
    console.log(`[setup] CEO account ready: ${email}`);
    return;
  }

  // Existing instance: add the CEO account if it is configured and missing; never reset a password.
  const email = process.env.OS_DEMO_CEO_EMAIL?.trim();
  if (email && process.env.OS_DEMO_CEO_PASSWORD) {
    const exists = await one(owner, "select 1 from os.users where lower(email) = lower($1)", [email]);
    if (!exists) {
      const seat = await one<{ id: string }>(owner, "select id from os.crew_members where title ilike 'chief executive%' order by sort_order limit 1");
      await q(owner, "insert into os.users(email, name, role, person_id, password_hash) values ($1, $2, 'ceo', $3, $4)",
        [email, process.env.OS_DEMO_CEO_NAME?.trim() || "Chief Executive", seat?.id ?? null, hashPassword(process.env.OS_DEMO_CEO_PASSWORD)]);
      console.log(`[setup] CEO account added: ${email}`);
    }
  }
  console.log(`[setup] ${company.name}: migrations up to date`);
}

main().then(closePools).catch(async (e) => { console.error(`[setup] ${e.message}`); await closePools(); process.exit(1); });
