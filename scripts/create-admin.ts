// Bootstrap the company's first administrator on its own infrastructure. There is no vendor or
// Omni account: the company creates its own users from here, then in Settings → Users.
//   npm run setup:admin -- --email it@company.example --name "IT Administrator"
// The password is read from OS_ADMIN_PASSWORD or prompted for.
import "./env";
import readline from "node:readline/promises";
import { closePools, one, pool } from "../src/lib/db";
import { hashPassword } from "../src/lib/auth/password";

const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };

async function main() {
  const email = arg("email"), name = arg("name") ?? "Company Administrator", role = arg("role") ?? "owner_admin";
  if (!email) throw new Error("--email is required");
  let password = process.env.OS_ADMIN_PASSWORD;
  if (!password) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    password = await rl.question("Password (12+ characters): ");
    rl.close();
  }
  const r = await one<{ id: string }>(pool("owner"),
    `insert into os.users(email, name, role, password_hash) values ($1,$2,$3,$4)
     on conflict (email) do update set password_hash = excluded.password_hash, role = excluded.role, active = true returning id`,
    [email, name, role, hashPassword(password)]);
  console.log(`Administrator ${email} ready (${r!.id}).`);
}
main().then(closePools).catch(async (e) => { console.error(e.message); await closePools(); process.exit(1); });
