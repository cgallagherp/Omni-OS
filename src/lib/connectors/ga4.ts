// Google Analytics 4 connector (read-only). Reads aggregated sessions and key events by day,
// channel, source / medium, campaign, landing page and (optionally) region from the GA4 Data API
// and replaces the matching window of web_analytics_daily, as the os_sync role.
//
// It runs only when management has approved live read-only access to the `ga4` data source and a
// service-account credential is stored. In simulated or disabled mode it does nothing. It holds
// only the analytics.readonly scope, and reads aggregates: no user-level or client-id data.
import type pg from "pg";
import { one, type Queryable } from "../db";
import { getAccessToken, parseServiceAccountKey, type AccessToken } from "./google-auth";
import { apiErrorMessage, ConnectorError, defaultHttp, type HttpDeps } from "./http";
import { SecretError } from "./crypto";
import { assertLiveReadOnly, finishRun, hasCompletedLiveRun, hasSecret, loadSecret, loadSource, startRun } from "./sources";

export const GA4_SOURCE_KEY = "ga4";
export const GA4_API = "https://analyticsdata.googleapis.com/v1beta";
export const OTHER_CHANNEL = "other";
const NOT_SET = "(not set)";

export interface Ga4ChannelMap { key: string; ga4Channels: string[] }

export interface Ga4Options {
  propertyId: string;
  enquiryEvent: string;
  callEvent: string;
  channels: Ga4ChannelMap[];
  includeRegion?: boolean;
  /** landingPage (path, no query string) is the default; landingPagePlusQueryString is stripped of its query string */
  landingDimension?: "landingPage" | "landingPagePlusQueryString";
  /**
   * How enquiry and call events are counted. keyEvents uses the `keyEvents:<eventName>` metric (the
   * events must be marked as key events in GA4); eventCount counts the raw events with a filter on
   * eventName; auto tries keyEvents and falls back to eventCount if the API rejects it.
   */
  eventMetric?: "auto" | "keyEvents" | "eventCount";
  pageSize?: number;
  maxPages?: number;
  maxRetries?: number;
  /** stop before the property's daily quota runs this low */
  minDailyTokens?: number;
}

export interface DateRange { startDate: string; endDate: string }

export interface WebAnalyticsRow {
  day: string;
  channel: string;
  source_medium: string;
  campaign: string;
  landing_page: string;
  region: string;
  sessions: number;
  engaged_sessions: number;
  enquiry_forms: number;
  call_clicks: number;
}

interface ReportResponse {
  dimensionHeaders?: { name: string }[];
  metricHeaders?: { name: string; type?: string }[];
  rows?: { dimensionValues?: { value?: string }[]; metricValues?: { value?: string }[] }[];
  rowCount?: number;
  propertyQuota?: Record<string, { consumed?: number; remaining?: number } | undefined>;
}

// ---- pure helpers -------------------------------------------------------------------------------

/** Accepts "123456789" or "properties/123456789". */
export function propertyPath(id: string): string {
  const m = String(id ?? "").trim().match(/^(?:properties\/)?(\d{4,20})$/);
  if (!m) throw new ConnectorError("The GA4 property id must be the numeric id (e.g. 123456789), not the measurement id (G-…)");
  return `properties/${m[1]}`;
}

/** GA4 default channel group → the company's channel key; anything unmapped is "other". */
export function mapChannel(group: string | undefined, channels: Ga4ChannelMap[]): string {
  const g = (group ?? "").trim().toLowerCase();
  if (!g) return OTHER_CHANNEL;
  for (const c of channels) if (c.ga4Channels.some((x) => x.trim().toLowerCase() === g)) return c.key;
  return OTHER_CHANNEL;
}

/** Landing page path without query string or fragment (which can carry personal data or click ids). */
export function normaliseLandingPage(p: string | undefined): string {
  let v = (p ?? "").trim();
  if (!v) return NOT_SET;
  if (v.startsWith("(")) return v; // (not set), (other)
  v = v.replace(/^https?:\/\/[^/]+/i, "");
  v = v.split(/[?#]/, 1)[0];
  return v || "/";
}

const text = (v: string | undefined) => (v && v.trim() ? v.trim() : NOT_SET);

/** GA4 returns dates as YYYYMMDD. */
export function ga4Date(v: string | undefined): string {
  const m = (v ?? "").match(/^(\d{4})(\d{2})(\d{2})$/);
  if (!m) throw new ConnectorError(`Unexpected GA4 date ${v}`);
  return `${m[1]}-${m[2]}-${m[3]}`;
}

export function dimensionsFor(o: Ga4Options): string[] {
  return ["date", "sessionDefaultChannelGroup", "sessionSourceMedium", "sessionCampaignName", o.landingDimension ?? "landingPage", ...(o.includeRegion ? ["region"] : [])];
}

const keyEventMetric = (event: string) => `keyEvents:${event}`;

/** The runReport body for one page. */
export function buildReportRequest(o: Ga4Options, range: DateRange, mode: "keyEvents" | "eventCount" | "events", offset: number, limit: number) {
  const dims = dimensionsFor(o);
  if (mode === "events") {
    return {
      dateRanges: [range],
      dimensions: [...dims, "eventName"].map((name) => ({ name })),
      metrics: [{ name: "eventCount" }],
      dimensionFilter: { filter: { fieldName: "eventName", inListFilter: { values: [...new Set([o.enquiryEvent, o.callEvent])], caseSensitive: true } } },
      limit: String(limit), offset: String(offset), keepEmptyRows: false, returnPropertyQuota: true,
    };
  }
  const metrics = ["sessions", "engagedSessions", ...(mode === "keyEvents" ? [keyEventMetric(o.enquiryEvent), keyEventMetric(o.callEvent)] : [])];
  return {
    dateRanges: [range],
    dimensions: dims.map((name) => ({ name })),
    metrics: [...new Set(metrics)].map((name) => ({ name })),
    limit: String(limit), offset: String(offset), keepEmptyRows: false, returnPropertyQuota: true,
  };
}

const rowKey = (r: Omit<WebAnalyticsRow, "sessions" | "engaged_sessions" | "enquiry_forms" | "call_clicks">) =>
  [r.day, r.channel, r.source_medium, r.campaign, r.landing_page, r.region].join("\u0001");

const int = (v: string | undefined) => {
  const n = Math.round(Number(v ?? 0));
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/**
 * Maps report rows to web_analytics_daily rows, aggregating rows that collapse onto the same key
 * (several GA4 channel groups mapped to one company channel; landing pages that differ only by query string).
 */
export function toWebAnalyticsRows(o: Ga4Options, reports: { mode: "keyEvents" | "eventCount" | "events"; response: ReportResponse }[]): WebAnalyticsRow[] {
  const out = new Map<string, WebAnalyticsRow>();
  for (const { mode, response } of reports) {
    const dh = (response.dimensionHeaders ?? []).map((h) => h.name);
    const mh = (response.metricHeaders ?? []).map((h) => h.name);
    const di = (n: string) => dh.indexOf(n);
    const mi = (n: string) => mh.indexOf(n);
    const landing = o.landingDimension ?? "landingPage";
    for (const r of response.rows ?? []) {
      const d = (n: string) => (di(n) >= 0 ? r.dimensionValues?.[di(n)]?.value : undefined);
      const m = (n: string) => (mi(n) >= 0 ? int(r.metricValues?.[mi(n)]?.value) : 0);
      const base = {
        day: ga4Date(d("date")),
        channel: mapChannel(d("sessionDefaultChannelGroup"), o.channels),
        source_medium: text(d("sessionSourceMedium")),
        campaign: text(d("sessionCampaignName")),
        landing_page: normaliseLandingPage(d(landing)),
        region: o.includeRegion ? text(d("region")) : NOT_SET,
      };
      const k = rowKey(base);
      const row = out.get(k) ?? { ...base, sessions: 0, engaged_sessions: 0, enquiry_forms: 0, call_clicks: 0 };
      if (mode === "events") {
        const ev = d("eventName");
        const n = m("eventCount");
        if (ev === o.enquiryEvent) row.enquiry_forms += n;
        if (ev === o.callEvent && o.callEvent !== o.enquiryEvent) row.call_clicks += n;
      } else {
        row.sessions += m("sessions");
        row.engaged_sessions += m("engagedSessions");
        if (mode === "keyEvents") {
          row.enquiry_forms += m(keyEventMetric(o.enquiryEvent));
          if (o.callEvent !== o.enquiryEvent) row.call_clicks += m(keyEventMetric(o.callEvent));
        }
      }
      out.set(k, row);
    }
  }
  return [...out.values()].sort((a, b) => (rowKey(a) < rowKey(b) ? -1 : 1));
}

// ---- API calls ---------------------------------------------------------------------------------

export interface QuotaNote { tokensPerDayRemaining?: number; tokensPerHourRemaining?: number }

/** One runReport call, with retries on 429 / 5xx and exponential back-off. */
export async function runReport(token: AccessToken, property: string, body: unknown, http: HttpDeps, maxRetries = 4): Promise<ReportResponse> {
  const url = `${GA4_API}/${property}:runReport`;
  for (let attempt = 0; ; attempt++) {
    const res = await http.fetch(url, { method: "POST", headers: { authorization: `Bearer ${token.token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    const t = await res.text();
    if (res.ok) return JSON.parse(t) as ReportResponse;
    const retryable = res.status === 429 || res.status >= 500;
    if (retryable && attempt < maxRetries) {
      const after = Number(res.headers?.get("retry-after"));
      await http.sleep(Number.isFinite(after) && after > 0 ? Math.min(after, 120) * 1000 : Math.min(60_000, 1000 * 2 ** attempt));
      continue;
    }
    const msg = res.status === 403 ? `the service account has no access to ${property} (add it as a Viewer on the property): ${apiErrorMessage(res.status, t)}`
      : res.status === 429 ? `GA4 quota exhausted for ${property}: ${apiErrorMessage(res.status, t)}`
      : apiErrorMessage(res.status, t);
    throw new ConnectorError(`GA4 runReport failed: ${msg}`, res.status, retryable);
  }
}

/** Pages through a report (limit / offset until rowCount), stopping early if the daily quota runs low. */
export async function runReportAll(token: AccessToken, o: Ga4Options, range: DateRange, mode: "keyEvents" | "eventCount" | "events", http: HttpDeps): Promise<{ response: ReportResponse; quota: QuotaNote; pages: number }> {
  const property = propertyPath(o.propertyId);
  const limit = Math.min(Math.max(o.pageSize ?? 100_000, 1), 250_000);
  const maxPages = o.maxPages ?? 50;
  const all: NonNullable<ReportResponse["rows"]> = [];
  let first: ReportResponse | null = null;
  let quota: QuotaNote = {};
  let offset = 0, pages = 0;
  for (;;) {
    const r = await runReport(token, property, buildReportRequest(o, range, mode, offset, limit), http, o.maxRetries);
    pages++;
    first ??= r;
    all.push(...(r.rows ?? []));
    quota = { tokensPerDayRemaining: r.propertyQuota?.tokensPerDay?.remaining, tokensPerHourRemaining: r.propertyQuota?.tokensPerHour?.remaining };
    const total = r.rowCount ?? all.length;
    offset += r.rows?.length ?? 0;
    if (!r.rows?.length || offset >= total) break;
    if (pages >= maxPages) throw new ConnectorError(`GA4 report has ${total} rows, more than ${pages} pages of ${limit}; narrow the date range or the dimensions`);
    if (quota.tokensPerDayRemaining !== undefined && quota.tokensPerDayRemaining < (o.minDailyTokens ?? 1000)) {
      throw new ConnectorError(`GA4 daily quota nearly spent (${quota.tokensPerDayRemaining} tokens left); the sync stopped before finishing and will retry`, 429, true);
    }
  }
  return { response: { ...first!, rows: all, rowCount: all.length }, quota, pages };
}

/** Reads the window and returns table rows. With eventMetric=auto, falls back to eventCount if keyEvents is rejected. */
export async function fetchWebAnalytics(key: string | AccessToken, o: Ga4Options, range: DateRange, http: HttpDeps = defaultHttp) {
  const token = typeof key === "string" ? await getAccessToken(parseServiceAccountKey(key), http) : key;
  const want = o.eventMetric ?? "auto";
  if (want !== "eventCount") {
    try {
      const r = await runReportAll(token, o, range, "keyEvents", http);
      return { rows: toWebAnalyticsRows(o, [{ mode: "keyEvents", response: r.response }]), eventMetric: "keyEvents" as const, quota: r.quota, pages: r.pages };
    } catch (e) {
      if (!(want === "auto" && e instanceof ConnectorError && e.status === 400)) throw e;
    }
  }
  const sessions = await runReportAll(token, o, range, "eventCount", http);
  const events = await runReportAll(token, o, range, "events", http);
  return {
    rows: toWebAnalyticsRows(o, [{ mode: "eventCount", response: sessions.response }, { mode: "events", response: events.response }]),
    eventMetric: "eventCount" as const, quota: events.quota, pages: sessions.pages + events.pages,
  };
}

// ---- sync (os_sync) ----------------------------------------------------------------------------

export const COLUMNS = ["day", "channel", "source_medium", "campaign", "landing_page", "region", "sessions", "engaged_sessions", "enquiry_forms", "call_clicks"] as const;

/** Replaces web_analytics_daily for the window (and, on first connect, removes simulated rows). Runs in the caller's transaction. */
export async function writeWebAnalytics(c: Queryable, range: DateRange, rows: WebAnalyticsRow[], opts: { removeSynthetic: boolean }) {
  if (opts.removeSynthetic) await c.query("delete from web_analytics_daily where synthetic");
  await c.query("delete from web_analytics_daily where day between $1 and $2", [range.startDate, range.endDate]);
  for (let i = 0; i < rows.length; i += 1000) {
    const chunk = rows.slice(i, i + 1000);
    const params: unknown[] = [];
    const values = chunk.map((r) => `(${COLUMNS.map((col) => { params.push(r[col]); return `$${params.length}`; }).join(",")},false)`);
    await c.query(
      `insert into web_analytics_daily(${COLUMNS.join(",")}, synthetic) values ${values.join(",")}
       on conflict (day, channel, source_medium, campaign, landing_page, region) do update set sessions = excluded.sessions,
         engaged_sessions = excluded.engaged_sessions, enquiry_forms = excluded.enquiry_forms, call_clicks = excluded.call_clicks, synthetic = false`, params);
  }
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);

/** The window to read: the last 35 days on each sync; a backfill (default ~14 months) on first connect. */
export function syncWindow(today: Date, firstSync: boolean, cfg: { windowDays?: number; backfillDays?: number } = {}): DateRange {
  const days = firstSync ? (cfg.backfillDays ?? 425) : (cfg.windowDays ?? 35);
  return { startDate: iso(addDays(today, -(days - 1))), endDate: iso(today) };
}

interface RevenueEngineGa4 { channels?: Ga4ChannelMap[]; ga4?: { propertyId?: string | null; enquiryEvent?: string; callEvent?: string } }

/** Connector options from the data source's config and the company's revenue-engine configuration. */
export async function loadGa4Options(db: Queryable, sourceConfig: Record<string, unknown>): Promise<Ga4Options & { windowDays?: number; backfillDays?: number }> {
  const co = await one<{ business_model: { revenueEngine?: RevenueEngineGa4 } }>(db, "select business_model from companies limit 1");
  const re = co?.business_model?.revenueEngine ?? {};
  const cfg = sourceConfig as { propertyId?: string | null; includeRegion?: boolean; landingDimension?: Ga4Options["landingDimension"]; eventMetric?: Ga4Options["eventMetric"]; windowDays?: number; backfillDays?: number };
  const propertyId = cfg.propertyId ?? re.ga4?.propertyId;
  if (!propertyId) throw new ConnectorError("No GA4 property id is configured");
  if (!re.ga4?.enquiryEvent || !re.ga4?.callEvent) throw new ConnectorError("The revenue engine has no GA4 enquiry / call events configured");
  return {
    propertyId, enquiryEvent: re.ga4.enquiryEvent, callEvent: re.ga4.callEvent, channels: (re.channels ?? []).map((c) => ({ key: c.key, ga4Channels: c.ga4Channels ?? [] })),
    includeRegion: cfg.includeRegion ?? false, landingDimension: cfg.landingDimension, eventMetric: cfg.eventMetric,
    windowDays: cfg.windowDays, backfillDays: cfg.backfillDays,
  };
}

export type SyncResult =
  | { status: "skipped"; reason: string }
  | { status: "done"; rows: number; range: DateRange; backfill: boolean; eventMetric: string; quota: QuotaNote }
  | { status: "failed"; error: string };

/**
 * One sync of GA4 into web_analytics_daily. `db` must be the os_sync pool. The API is read
 * before any write; the window is replaced in one transaction, so a failed sync changes nothing.
 */
export async function syncGa4(db: pg.Pool, deps: { http?: HttpDeps; today?: Date } = {}): Promise<SyncResult> {
  const http = deps.http ?? defaultHttp;
  const src = await loadSource(db, GA4_SOURCE_KEY);
  if (!src || src.mode === "simulated" || src.mode === "disabled") return { status: "skipped", reason: src ? `GA4 is ${src.mode}` : "GA4 is not configured" };
  assertLiveReadOnly(src, GA4_SOURCE_KEY);
  if (!(await hasSecret(db, GA4_SOURCE_KEY))) return { status: "skipped", reason: "GA4 is approved for read-only access but no credential is stored" };

  const runId = await startRun(db, GA4_SOURCE_KEY);
  try {
    const secret = (await loadSecret(db, GA4_SOURCE_KEY))!;
    const opts = await loadGa4Options(db, src.config);
    const first = !(await hasCompletedLiveRun(db, GA4_SOURCE_KEY));
    const range = syncWindow(deps.today ?? http.now(), first, opts);
    const r = await fetchWebAnalytics(secret, opts, range, http);
    const c = await db.connect();
    try {
      await c.query("begin");
      await c.query("select set_config('os.actor', 'connector:ga4', true)");
      await writeWebAnalytics(c, range, r.rows, { removeSynthetic: first });
      await c.query("commit");
    } catch (e) {
      await c.query("rollback").catch(() => {});
      throw e;
    } finally {
      c.release();
    }
    await finishRun(db, runId, GA4_SOURCE_KEY, { ok: true, rows: r.rows.length });
    return { status: "done", rows: r.rows.length, range, backfill: first, eventMetric: r.eventMetric, quota: r.quota };
  } catch (e) {
    const error = e instanceof ConnectorError || e instanceof SecretError ? e.message : `GA4 sync failed: ${(e as Error).message}`;
    await finishRun(db, runId, GA4_SOURCE_KEY, { ok: false, error });
    return { status: "failed", error };
  }
}

/** A single small report to prove the credential and property access. Only when GA4 is approved for read-only access. */
export async function testGa4Connection(db: Queryable, deps: { http?: HttpDeps } = {}): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  const http = deps.http ?? defaultHttp;
  const src = await loadSource(db, GA4_SOURCE_KEY);
  try {
    assertLiveReadOnly(src, GA4_SOURCE_KEY);
  } catch (e) {
    return { ok: false, error: `${(e as Error).message}. The connection can be tested once live read-only access is approved.` };
  }
  try {
    const secret = await loadSecret(db, GA4_SOURCE_KEY);
    if (!secret) return { ok: false, error: "No credential is stored for GA4" };
    const key = parseServiceAccountKey(secret);
    const opts = await loadGa4Options(db, src.config);
    const token = await getAccessToken(key, http);
    const today = http.now();
    const r = await runReport(token, propertyPath(opts.propertyId), {
      dateRanges: [{ startDate: iso(addDays(today, -6)), endDate: iso(today) }], dimensions: [{ name: "date" }], metrics: [{ name: "sessions" }], limit: "7", returnPropertyQuota: true,
    }, http, 1);
    const sessions = (r.rows ?? []).reduce((s, x) => s + int(x.metricValues?.[0]?.value), 0);
    return { ok: true, message: `Connected as ${key.client_email}: ${sessions.toLocaleString("en-GB")} sessions in the last 7 days on ${propertyPath(opts.propertyId)}` };
  } catch (e) {
    return { ok: false, error: e instanceof ConnectorError || e instanceof SecretError ? e.message : `Connection test failed: ${(e as Error).message}` };
  }
}
