// Health endpoint for the company's own infrastructure monitoring: database reachable, worker
// heartbeat fresh, failed runs. Returns 503 when the runtime is not healthy. No business data.
import { one, pool } from "@/lib/db";

export async function GET() {
  try {
    const h = await one<{ beat: Date | null; failed: number; paused: boolean }>(pool("app"),
      "select (select max(beat_at) from worker_heartbeats) beat, (select count(*)::int from runs where status = 'failed') failed, (select paused from runtime_settings) paused");
    const ageMin = h?.beat ? (Date.now() - new Date(h.beat).getTime()) / 60000 : null;
    const ok = ageMin !== null && ageMin < 10 && (h?.failed ?? 0) === 0;
    return Response.json({ ok, database: "ok", workerHeartbeatMinutesAgo: ageMin === null ? null : Math.round(ageMin), failedRuns: h?.failed ?? 0, paused: h?.paused ?? false }, { status: ok ? 200 : 503 });
  } catch {
    return Response.json({ ok: false, database: "unreachable" }, { status: 503 });
  }
}
