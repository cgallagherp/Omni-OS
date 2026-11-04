import { migrate } from "../../scripts/migrate";
import { seed } from "../../scripts/seed";
import { pool, one, q } from "../../src/lib/db";

export async function freshDb() {
  await migrate({ reset: true, quiet: true });
  await seed({ today: "2026-11-03" });
}
export const agentDb = () => pool("agent");
export const appDb = () => pool("app");
export const ownerDb = () => pool("owner");
export async function userId(email: string) { return (await one<{ id: string }>(appDb(), "select id from users where email = $1", [email]))!.id; }
export async function personId(title: string) { return (await one<{ id: string }>(appDb(), "select id from crew_members where title = $1", [title]))!.id; }
export async function requestAction(chain: string[], category: string, payload: unknown, agent = chain[chain.length - 1]) {
  return (await one<{ id: string; status: string; mode_applied: string; payload_hash: string }>(agentDb(),
    "select id, status, mode_applied, payload_hash from request_action($1,$2,$3,$4,$5,$6)", [agent, chain, category, `test ${category}`, payload, "Rationale for the test action."]))!;
}
export { q, one };
