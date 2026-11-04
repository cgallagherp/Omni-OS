// Grounding checks applied to every finding, whichever reasoner produced it:
//  • cited evidence must exist in this investigation;
//  • figures must resolve to a value inside the cited evidence (the UI renders that value, not the model's);
//  • any money, percentage or large number in a statement must appear in the cited evidence
//    (within rounding), so a model cannot introduce its own calculations or estimates.
// Small counts (≤ 50) and years are exempt: they are usually counts of listed records.
import type { FindingOut } from "./types";

export function getPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const part of path.replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean)) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function collectNumbers(v: unknown, out: number[] = []): number[] {
  if (typeof v === "number" && Number.isFinite(v)) out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => collectNumbers(x, out));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => collectNumbers(x, out));
  return out;
}

export function numbersInText(text: string): { raw: string; value: number; kind: "money" | "pct" | "plain" }[] {
  const out: { raw: string; value: number; kind: "money" | "pct" | "plain" }[] = [];
  const re = /(£)?\s?(-?\d[\d,]*(?:\.\d+)?)\s?(m|k|bn|%)?/gi;
  for (const m of text.matchAll(re)) {
    const [raw, cur, num, suffix] = m;
    let value = Number(num.replace(/,/g, ""));
    if (!Number.isFinite(value)) continue;
    const s = (suffix ?? "").toLowerCase();
    if (s === "m") value *= 1_000_000;
    else if (s === "k") value *= 1_000;
    else if (s === "bn") value *= 1_000_000_000;
    const kind = s === "%" ? "pct" : cur ? "money" : "plain";
    if (kind === "plain" && (Math.abs(value) <= 50 || (value >= 1900 && value <= 2100 && Number.isInteger(value)))) continue;
    // durations ("120 days", "6 months") are windows, not figures
    if (kind === "plain" && value <= 366 && /^\s*(days?|weeks?|months?|years?)\b/i.test(text.slice((m.index ?? 0) + raw.length))) continue;
    // ISO dates and similar are not quantities
    if (/^\d{4}-\d{2}/.test(text.slice(m.index ?? 0, (m.index ?? 0) + 7))) continue;
    out.push({ raw: raw.trim(), value, kind });
  }
  return out;
}

export function checkFinding(f: FindingOut, evidence: Map<string, unknown>): { ok: boolean; notes: string[]; finding: FindingOut } {
  const notes: string[] = [];
  const cited = f.evidenceIds.filter((id) => evidence.has(id));
  if (cited.length !== f.evidenceIds.length) notes.push(`cites ${f.evidenceIds.length - cited.length} unknown evidence record(s)`);
  const figures = f.figures.filter((fig) => evidence.has(fig.evidenceId) && getPath(evidence.get(fig.evidenceId), fig.path) !== undefined);
  if (figures.length !== f.figures.length) notes.push(`${f.figures.length - figures.length} figure(s) do not resolve in the cited evidence`);
  const pool = cited.flatMap((id) => collectNumbers(evidence.get(id)));
  const ungrounded = numbersInText(f.statement).filter((n) => {
    const tol = (e: number) => Math.max(0.051, Math.abs(e) * (n.raw.match(/[mk]$/i) ? 0.05 : 0.005));
    return !pool.some((e) => Math.abs(Math.abs(e) - Math.abs(n.value)) <= tol(e));
  });
  if (ungrounded.length) notes.push(`numbers not found in cited evidence: ${ungrounded.map((u) => u.raw).join(", ")}`);
  let kind = f.kind;
  if (kind === "confirmed" && (cited.length === 0 || ungrounded.length > 0)) {
    kind = "hypothesis";
    notes.push("downgraded from confirmed to hypothesis");
  }
  return { ok: notes.length === 0, notes, finding: { ...f, kind, evidenceIds: cited, figures } };
}
