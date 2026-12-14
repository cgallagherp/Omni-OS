// Import of sales calls and transcripts exported by a telephony / transcription system (CSV or
// JSON) into the governed `calls` and `call_transcripts` tables, as the os_sync role.
//
// * Every record is validated (zod) and every transcript turn is redacted (./redact.ts) before
//   it is stored.
// * Advisor identities are not stored. Any field naming or identifying the advisor / agent / user
//   who handled the call is dropped on read and counted; it is never mapped to a column. Calls are
//   attributed to a team only. Speakers are stored as the role "advisor" or "client".
// * Real data loads only when management has approved live read-only access to the telephony
//   source. While the source is simulated, an import is accepted only as synthetic data (flagged
//   and labelled as simulated in the interface).
import Papa from "papaparse";
import { z } from "zod";
import type pg from "pg";
import { q } from "../db";
import { addCounts, redact, type RedactionKind } from "./redact";
import { assertLiveReadOnly, loadSource, NotApprovedError } from "./sources";

export const TELEPHONY_SOURCE_KEY = "telephony";

export type Speaker = "advisor" | "client";
export interface Turn { speaker: Speaker; text: string }

export interface ImportedCall {
  id: string;
  enquiry_id: string | null;
  started_at: string;
  direction: "inbound" | "outbound";
  call_type: string;
  team: string | null;
  duration_s: number;
  outcome: string | null;
  transcript: Turn[] | null;
}

/** Fields that would identify the person who handled the call. Dropped, never stored. */
export const ADVISOR_FIELDS = new Set([
  "advisor", "advisor_name", "advisor_id", "advisor_email", "adviser", "adviser_name", "adviser_id",
  "agent", "agent_name", "agent_id", "agent_email", "user", "user_name", "user_id", "user_email", "username",
  "owner", "owner_name", "owner_id", "rep", "rep_name", "sales_rep", "salesperson", "handled_by", "handler",
  "employee", "employee_name", "employee_id", "staff", "staff_name", "staff_id", "caseworker", "advocate",
  "extension", "extension_name", "operator", "consultant", "consultant_name",
]);

const DEFAULT_SPEAKERS: Record<string, Speaker> = {
  advisor: "advisor", adviser: "advisor", agent: "advisor", rep: "advisor", staff: "advisor", specialist: "advisor", "specialist advisor": "advisor", consultant: "advisor", company: "advisor",
  client: "client", customer: "client", caller: "client", prospect: "client", family: "client", contact: "client", lead: "client",
};

const norm = (k: string) => k.trim().toLowerCase().replace(/[\s-]+/g, "_").replace(/[^a-z0-9_]/g, "");

const ALIASES: Record<string, keyof ImportedCall> = {
  id: "id", call_id: "id", callid: "id", call_sid: "id", uuid: "id",
  enquiry_id: "enquiry_id", enquiryid: "enquiry_id", lead_id: "enquiry_id", leadid: "enquiry_id", crm_lead_id: "enquiry_id",
  started_at: "started_at", start_time: "started_at", startedat: "started_at", start: "started_at", call_start: "started_at", date_time: "started_at", timestamp: "started_at",
  direction: "direction",
  call_type: "call_type", calltype: "call_type", type: "call_type",
  team: "team", queue: "team", department: "team",
  duration_s: "duration_s", duration: "duration_s", duration_seconds: "duration_s", talk_time: "duration_s", seconds: "duration_s",
  outcome: "outcome", disposition: "outcome", result: "outcome",
  transcript: "transcript", turns: "transcript", transcription: "transcript", text: "transcript",
};

/** "mm:ss", "hh:mm:ss" or seconds. */
export function parseDuration(v: unknown): number | undefined {
  if (v === null || v === undefined || v === "") return undefined;
  if (typeof v === "number") return Math.round(v);
  const s = String(v).trim();
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s));
  const m = s.match(/^(?:(\d+):)?(\d{1,2}):(\d{2})$/);
  if (m) return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  return NaN;
}

export function speakerOf(label: string, map: Record<string, Speaker> = {}): Speaker | null {
  const l = label.trim().toLowerCase();
  return map[l] ?? DEFAULT_SPEAKERS[l] ?? null;
}

/** Parses "Advisor: … / Client: …" text into turns. Timestamps like "[00:01:02]" are dropped; unlabelled lines continue the previous turn. */
export function parseTranscriptText(text: string, map: Record<string, Speaker> = {}): Turn[] {
  const turns: Turn[] = [];
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.replace(/^\s*\[?\(?\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?\]?\)?\s*[-–]?\s*/, "").trim();
    if (!line) continue;
    const m = line.match(/^([A-Za-z][A-Za-z0-9 .'-]{0,40}?)\s*:\s*(.*)$/);
    const sp = m ? speakerOf(m[1], map) : null;
    if (m && sp) {
      turns.push({ speaker: sp, text: m[2].trim() });
    } else if (m && /^(?:[A-Z][A-Za-z'-]*(?: [A-Z][A-Za-z'-]*){0,2}|Speaker \d+)$/.test(m[1].trim())) {
      // a label we don't recognise (often a person's name): never guess, and never store it
      throw new Error(`unknown speaker label: label speakers as Advisor / Client, or map the label with --speaker "<label>=advisor"`);
    } else if (turns.length) {
      turns[turns.length - 1].text += ` ${line}`;
    } else {
      throw new Error("transcript does not start with a speaker label (Advisor: / Client:)");
    }
  }
  return turns.filter((t) => t.text.trim());
}

function parseTranscript(v: unknown, map: Record<string, Speaker>): Turn[] | null {
  if (v === null || v === undefined || v === "") return null;
  let val = v;
  if (typeof val === "string" && /^\s*[[{]/.test(val)) {
    try { val = JSON.parse(val); } catch { /* treat as text */ }
  }
  if (typeof val === "string") return parseTranscriptText(val, map);
  if (Array.isArray(val)) {
    return val.map((t, i) => {
      const o = t as { speaker?: unknown; role?: unknown; text?: unknown; content?: unknown; utterance?: unknown };
      const label = String(o.speaker ?? o.role ?? "");
      const sp = speakerOf(label, map);
      if (!sp) throw new Error(`turn ${i + 1}: unknown speaker label (use advisor / client, or map it with --speaker)`);
      return { speaker: sp, text: String(o.text ?? o.content ?? o.utterance ?? "").trim() };
    }).filter((t) => t.text);
  }
  throw new Error("transcript must be speaker turns or Advisor:/Client: text");
}

const slug = z.string().trim().min(1).max(60).transform((v) => v.toLowerCase().replace(/[\s-]+/g, "_")).pipe(z.string().regex(/^[a-z0-9_]+$/, "must be letters, numbers and underscores"));

export const ImportedCallSchema = z.object({
  id: z.string().trim().min(1, "call id is required").max(200),
  enquiry_id: z.string().trim().max(200).nullable().transform((v) => v || null),
  started_at: z.string().trim().min(1, "started_at is required").refine((v) => !Number.isNaN(Date.parse(v)), "started_at is not a date").transform((v) => new Date(v).toISOString()),
  direction: z.string().trim().toLowerCase().transform((v) => (v === "in" ? "inbound" : v === "out" ? "outbound" : v)).pipe(z.enum(["inbound", "outbound"])),
  call_type: slug,
  team: slug.nullable(),
  duration_s: z.number({ message: "duration is required (seconds or mm:ss)" }).int().min(0).max(24 * 3600),
  outcome: z.string().trim().max(100).nullable().transform((v) => v || null),
  transcript: z.array(z.object({ speaker: z.enum(["advisor", "client"]), text: z.string().min(1).max(20_000) })).max(2000).nullable(),
});

export interface ParseReport {
  calls: ImportedCall[];
  rejected: { row: number; id?: string; error: string }[];
  droppedAdvisorFields: string[];
  droppedAdvisorValues: number;
  redactions: Partial<Record<RedactionKind, number>>;
}

/** Reads CSV (header row) or JSON (array, or {calls: [...]}) into raw records. */
export function readRecords(content: string, format?: "csv" | "json"): Record<string, unknown>[] {
  const f = format ?? (/^\s*[[{]/.test(content) ? "json" : "csv");
  if (f === "json") {
    const j = JSON.parse(content) as unknown;
    const arr = Array.isArray(j) ? j : (j as { calls?: unknown[] })?.calls;
    if (!Array.isArray(arr)) throw new Error("JSON must be an array of calls or {\"calls\": [...]}");
    return arr as Record<string, unknown>[];
  }
  const p = Papa.parse<Record<string, string>>(content, { header: true, skipEmptyLines: "greedy" });
  if (p.errors.length) throw new Error(`CSV: ${p.errors[0].message} (row ${(p.errors[0].row ?? 0) + 2})`);
  return p.data;
}

/** Validates, strips advisor identities and redacts every record. Pure: no database access. */
export function parseCalls(content: string, opts: { format?: "csv" | "json"; speakers?: Record<string, Speaker> } = {}): ParseReport {
  const records = readRecords(content, opts.format);
  const map = Object.fromEntries(Object.entries(opts.speakers ?? {}).map(([k, v]) => [k.trim().toLowerCase(), v]));
  const report: ParseReport = { calls: [], rejected: [], droppedAdvisorFields: [], droppedAdvisorValues: 0, redactions: {} };
  const dropped = new Set<string>();
  const seen = new Set<string>();
  records.forEach((rec, i) => {
    const row = i + 1;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec ?? {})) {
      const nk = norm(k);
      if (ADVISOR_FIELDS.has(nk)) {
        dropped.add(k);
        if (v !== null && v !== undefined && v !== "") report.droppedAdvisorValues++;
        continue;
      }
      const target = ALIASES[nk];
      if (target && out[target] === undefined) out[target] = v;
    }
    try {
      const transcript = parseTranscript(out.transcript, map);
      const red = transcript?.map((t) => {
        const r = redact(t.text);
        addCounts(report.redactions, r.counts);
        return { speaker: t.speaker, text: r.text };
      }) ?? null;
      const s = (v: unknown) => (v === undefined || v === null ? null : String(v));
      const parsed = ImportedCallSchema.safeParse({
        id: s(out.id) ?? "", enquiry_id: s(out.enquiry_id), started_at: s(out.started_at) ?? "", direction: s(out.direction) ?? "",
        call_type: s(out.call_type) ?? "", team: s(out.team) || null, duration_s: parseDuration(out.duration_s), outcome: s(out.outcome), transcript: red?.length ? red : null,
      });
      if (!parsed.success) {
        const iss = parsed.error.issues[0];
        throw new Error(`${iss.path.join(".") || "record"}: ${iss.message}`);
      }
      if (seen.has(parsed.data.id)) throw new Error(`duplicate call id ${parsed.data.id}`);
      seen.add(parsed.data.id);
      report.calls.push(parsed.data as ImportedCall);
    } catch (e) {
      report.rejected.push({ row, id: out.id ? String(out.id).slice(0, 60) : undefined, error: (e as Error).message });
    }
  });
  report.droppedAdvisorFields = [...dropped];
  return report;
}

export interface LoadResult { runId: number; loaded: number; transcripts: number; unmatchedEnquiries: number; synthetic: boolean }

/**
 * Loads parsed calls as os_sync. `db` must be the os_sync pool. Real data requires the source to
 * be approved for live read-only access; while it is simulated the import must be `synthetic`.
 */
export async function loadCalls(db: pg.Pool, calls: ImportedCall[], opts: { sourceKey?: string; synthetic?: boolean } = {}): Promise<LoadResult> {
  const key = opts.sourceKey ?? TELEPHONY_SOURCE_KEY;
  const src = await loadSource(db, key);
  const synthetic = !!opts.synthetic;
  if (synthetic) {
    if (!src || src.mode !== "simulated") throw new NotApprovedError(`A synthetic import is only accepted while ${key} is simulated`);
  } else {
    assertLiveReadOnly(src, key);
  }
  const c = await db.connect();
  try {
    await c.query("begin");
    await c.query("select set_config('os.actor', $1, true)", [`connector:${key}`]);
    const run = await c.query<{ id: number }>("insert into sync_runs(source_key, status, synthetic) values ($1,'running',$2) returning id", [key, synthetic]);
    const runId = run.rows[0].id;
    const wanted = [...new Set(calls.map((x) => x.enquiry_id).filter((x): x is string => !!x))];
    const known = new Set((await q<{ id: string }>(c, "select id from enquiries where id = any($1::text[])", [wanted])).map((r) => r.id));
    let unmatched = 0, transcripts = 0;
    for (let i = 0; i < calls.length; i += 500) {
      const chunk = calls.slice(i, i + 500);
      const cp: unknown[] = [];
      const cv = chunk.map((x) => {
        const enq = x.enquiry_id && known.has(x.enquiry_id) ? x.enquiry_id : null;
        if (x.enquiry_id && !enq) unmatched++;
        cp.push(x.id, enq, x.started_at, x.direction, x.call_type, x.team, x.duration_s, x.outcome, synthetic);
        const b = cp.length - 9;
        return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9})`;
      });
      await c.query(`insert into calls(id, enquiry_id, started_at, direction, call_type, team, duration_s, outcome, synthetic) values ${cv.join(",")}
        on conflict (id) do update set enquiry_id = excluded.enquiry_id, started_at = excluded.started_at, direction = excluded.direction, call_type = excluded.call_type,
          team = excluded.team, duration_s = excluded.duration_s, outcome = excluded.outcome, synthetic = excluded.synthetic`, cp);
      const withT = chunk.filter((x) => x.transcript?.length);
      if (withT.length) {
        const tp: unknown[] = [];
        const tv = withT.map((x) => { tp.push(x.id, JSON.stringify(x.transcript), synthetic); const b = tp.length - 3; return `($${b + 1},$${b + 2}::jsonb,true,$${b + 3})`; });
        await c.query(`insert into call_transcripts(call_id, transcript, redacted, synthetic) values ${tv.join(",")}
          on conflict (call_id) do update set transcript = excluded.transcript, redacted = true, synthetic = excluded.synthetic`, tp);
        transcripts += withT.length;
      }
    }
    await c.query("update sync_runs set status='done', finished_at=now(), rows_loaded=$2 where id=$1", [runId, calls.length]);
    if (!synthetic) await c.query("update data_sources set status='connected', last_sync_at=now(), last_error=null where key=$1", [key]);
    await c.query("commit");
    return { runId, loaded: calls.length, transcripts, unmatchedEnquiries: unmatched, synthetic };
  } catch (e) {
    await c.query("rollback").catch(() => {});
    if (!synthetic) await db.query("update data_sources set status='error', last_error=$2 where key=$1", [key, `Call import failed: ${(e as Error).message}`.slice(0, 1000)]).catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
