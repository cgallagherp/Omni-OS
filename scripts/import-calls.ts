// Imports calls and transcripts exported by the telephony / transcription system.
//   npm run import:calls -- <file.csv|file.json> [--dry-run] [--synthetic] [--source telephony] [--speaker "Agent 1=advisor"]
// * --dry-run   validate and redact only; prints a summary and writes nothing
// * --synthetic load the file as simulated data (only while the source is simulated); rows are flagged synthetic
// Without --synthetic the telephony source must be approved for live read-only access.
// Advisor identities are never stored: advisor / agent / user columns are dropped on read.
import "./env";
import fs from "node:fs";
import { closePools, pool } from "../src/lib/db";
import { loadCalls, parseCalls, type Speaker } from "../src/lib/connectors/calls-import";

function arg(name: string): string[] {
  const out: string[] = [];
  process.argv.forEach((a, i) => { if (a === name && process.argv[i + 1]) out.push(process.argv[i + 1]); });
  return out;
}

async function main() {
  const valueFlags = new Set(["--source", "--speaker", "--format"]);
  const file = process.argv.slice(2).find((a, i, all) => !a.startsWith("--") && !valueFlags.has(all[i - 1]));
  if (!file) throw new Error("usage: npm run import:calls -- <file.csv|file.json> [--dry-run] [--synthetic] [--source telephony] [--speaker \"label=advisor|client\"]");
  const speakers: Record<string, Speaker> = {};
  for (const s of arg("--speaker")) {
    const [label, role] = s.split("=");
    if (!label || (role !== "advisor" && role !== "client")) throw new Error(`--speaker expects "label=advisor" or "label=client"`);
    speakers[label] = role;
  }
  const format = arg("--format")[0] as "csv" | "json" | undefined;
  const report = parseCalls(fs.readFileSync(file, "utf8"), { format, speakers });
  console.log(`[import] ${report.calls.length} valid calls, ${report.rejected.length} rejected`);
  if (report.droppedAdvisorFields.length) console.log(`[import] dropped advisor identity fields (not stored): ${report.droppedAdvisorFields.join(", ")}`);
  const red = Object.entries(report.redactions).map(([k, v]) => `${k} ${v}`).join(", ");
  console.log(`[import] redacted: ${red || "nothing"}`);
  for (const r of report.rejected.slice(0, 20)) console.log(`[import]   row ${r.row}${r.id ? ` (${r.id})` : ""}: ${r.error}`);
  if (report.rejected.length > 20) console.log(`[import]   … and ${report.rejected.length - 20} more`);
  if (process.argv.includes("--dry-run")) { console.log("[import] dry run: nothing written"); return; }
  if (!report.calls.length) throw new Error("nothing to load");
  const res = await loadCalls(pool("sync"), report.calls, { sourceKey: arg("--source")[0], synthetic: process.argv.includes("--synthetic") });
  console.log(`[import] loaded ${res.loaded} calls and ${res.transcripts} transcripts${res.synthetic ? " as synthetic data" : ""} (sync run ${res.runId})${res.unmatchedEnquiries ? `; ${res.unmatchedEnquiries} enquiry ids not found in the CRM data were left unlinked` : ""}`);
}
main().then(() => closePools()).catch(async (e) => { console.error(`[import] ${(e as Error).message}`); await closePools(); process.exit(1); });
