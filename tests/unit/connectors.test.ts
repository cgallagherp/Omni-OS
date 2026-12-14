// GA4 connector, Google service-account auth and credential encryption. No network: every HTTP
// call goes to a mock, and the database is a recording fake.
import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { decryptSecret, deriveKey, encryptSecret, SecretError } from "@/lib/connectors/crypto";
import { createServiceAccountJwt, GA4_READONLY_SCOPE, getAccessToken, GOOGLE_TOKEN_URL, parseServiceAccountKey } from "@/lib/connectors/google-auth";
import type { HttpDeps, HttpFetch } from "@/lib/connectors/http";
import {
  buildReportRequest, fetchWebAnalytics, ga4Date, mapChannel, normaliseLandingPage, propertyPath, runReportAll, syncGa4, syncWindow, toWebAnalyticsRows,
  writeWebAnalytics, type Ga4Options,
} from "@/lib/connectors/ga4";
import { assertLiveReadOnly, type DataSourceRow } from "@/lib/connectors/sources";

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const KEY_JSON = JSON.stringify({
  type: "service_account", project_id: "demo-project", private_key_id: "kid123", private_key: PEM,
  client_email: "omni-os-reader@demo-project.iam.gserviceaccount.com", client_id: "1", token_uri: "https://evil.example/token",
});
const NOW = new Date("2026-12-14T10:00:00Z");

const CHANNELS = [
  { key: "google_ppc", ga4Channels: ["Paid Search"] },
  { key: "organic_search", ga4Channels: ["Organic Search"] },
  { key: "direct_brand", ga4Channels: ["Direct"] },
  { key: "reviews_referral", ga4Channels: ["Referral"] },
];
const OPTS: Ga4Options = { propertyId: "312345678", enquiryEvent: "generate_lead", callEvent: "click_to_call", channels: CHANNELS };

type Call = { url: string; body?: string; headers: Record<string, string> };
function mockHttp(handler: (url: string, body: unknown, n: number) => { status: number; body: unknown; headers?: Record<string, string> }) {
  const calls: Call[] = [];
  const fetch: HttpFetch = async (url, init) => {
    calls.push({ url, body: init.body, headers: init.headers });
    let parsed: unknown = init.body;
    try { parsed = JSON.parse(init.body ?? ""); } catch { /* form body */ }
    const r = handler(url, parsed, calls.length);
    return { ok: r.status < 400, status: r.status, headers: { get: (h: string) => r.headers?.[h.toLowerCase()] ?? null }, text: async () => JSON.stringify(r.body) };
  };
  const sleeps: number[] = [];
  const http: HttpDeps = { fetch, sleep: async (ms) => { sleeps.push(ms); }, now: () => NOW };
  return { http, calls, sleeps };
}
const tokenOk = { status: 200, body: { access_token: "ya29.test", expires_in: 3599, token_type: "Bearer" } };

const row = (date: string, ch: string, sm: string, camp: string, lp: string, m: number[]) => ({
  dimensionValues: [date, ch, sm, camp, lp].map((value) => ({ value })), metricValues: m.map((v) => ({ value: String(v) })),
});
const KEY_HEADERS = {
  dimensionHeaders: ["date", "sessionDefaultChannelGroup", "sessionSourceMedium", "sessionCampaignName", "landingPage"].map((name) => ({ name })),
  metricHeaders: ["sessions", "engagedSessions", "keyEvents:generate_lead", "keyEvents:click_to_call"].map((name) => ({ name, type: "TYPE_INTEGER" })),
};

describe("credential encryption (AES-256-GCM)", () => {
  const key = deriveKey("0123456789abcdef0123456789abcdef-test-only");
  it("round-trips and never contains the plaintext", () => {
    const ct = encryptSecret(KEY_JSON, "ga4", key);
    expect(ct.startsWith("v1:")).toBe(true);
    expect(ct).not.toContain("PRIVATE KEY");
    expect(decryptSecret(ct, "ga4", key)).toBe(KEY_JSON);
  });
  it("uses a fresh IV each time", () => {
    expect(encryptSecret("x", "ga4", key)).not.toBe(encryptSecret("x", "ga4", key));
  });
  it("is bound to its data source and its key", () => {
    const ct = encryptSecret("secret", "ga4", key);
    expect(() => decryptSecret(ct, "telephony", key)).toThrow(SecretError);
    expect(() => decryptSecret(ct, "ga4", deriveKey("another-key-another-key-another-key!"))).toThrow(SecretError);
  });
  it("detects tampering", () => {
    const ct = encryptSecret("secret", "ga4", key);
    const raw = Buffer.from(ct.slice(3), "base64");
    raw[raw.length - 1] ^= 1;
    expect(() => decryptSecret(`v1:${raw.toString("base64")}`, "ga4", key)).toThrow(SecretError);
  });
  it("refuses a missing or short OS_ENCRYPTION_KEY", () => {
    expect(() => deriveKey("")).toThrow(/OS_ENCRYPTION_KEY/);
    expect(() => deriveKey("short")).toThrow(/OS_ENCRYPTION_KEY/);
  });
});

describe("Google service-account JWT", () => {
  const key = parseServiceAccountKey(KEY_JSON);
  it("keeps only what authentication needs", () => {
    expect(Object.keys(key).sort()).toEqual(["client_email", "private_key", "private_key_id", "project_id", "type"]);
  });
  it("rejects files that are not service-account keys, without echoing key material", () => {
    expect(() => parseServiceAccountKey("not json")).toThrow(/not valid JSON/);
    expect(() => parseServiceAccountKey(JSON.stringify({ type: "authorized_user" }))).toThrow(/service-account/);
    const broken = JSON.stringify({ ...JSON.parse(KEY_JSON), private_key: "-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n" });
    try { parseServiceAccountKey(broken); expect.unreachable(); } catch (e) { expect((e as Error).message).not.toContain("AAAA"); }
  });
  it("is RS256-signed, read-only scoped, aimed at Google's token endpoint, and verifies with the public key", () => {
    const jwt = createServiceAccountJwt(key, GA4_READONLY_SCOPE, NOW);
    const [h, c, s] = jwt.split(".");
    const header = JSON.parse(Buffer.from(h, "base64url").toString());
    const claims = JSON.parse(Buffer.from(c, "base64url").toString());
    expect(header).toEqual({ alg: "RS256", typ: "JWT", kid: "kid123" });
    expect(claims).toEqual({ iss: key.client_email, scope: "https://www.googleapis.com/auth/analytics.readonly", aud: GOOGLE_TOKEN_URL, iat: NOW.getTime() / 1000, exp: NOW.getTime() / 1000 + 3600 });
    expect(crypto.verify("RSA-SHA256", Buffer.from(`${h}.${c}`), publicKey, Buffer.from(s, "base64url"))).toBe(true);
    // and not with another key
    const other = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey;
    expect(crypto.verify("RSA-SHA256", Buffer.from(`${h}.${c}`), other, Buffer.from(s, "base64url"))).toBe(false);
  });
  it("refuses any scope that is not read-only", () => {
    expect(() => createServiceAccountJwt(key, "https://www.googleapis.com/auth/analytics.edit", NOW)).toThrow(/read-only/);
  });
  it("exchanges the assertion at oauth2.googleapis.com (never the key file's token_uri)", async () => {
    const { http, calls } = mockHttp(() => tokenOk);
    const t = await getAccessToken(key, http);
    expect(t.token).toBe("ya29.test");
    expect(calls[0].url).toBe("https://oauth2.googleapis.com/token");
    const form = new URLSearchParams(calls[0].body);
    expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    expect(form.get("assertion")!.split(".")).toHaveLength(3);
  });
  it("reports a failed sign-in without the assertion", async () => {
    const { http } = mockHttp(() => ({ status: 400, body: { error: "invalid_grant", error_description: "Invalid JWT Signature." } }));
    const err = (await getAccessToken(key, http).catch((e) => e)) as Error;
    expect(err.message).toMatch(/invalid_grant: Invalid JWT Signature/);
    expect(err.message).not.toMatch(/eyJ/);
  });
});

describe("GA4 mapping helpers", () => {
  it("maps GA4 channel groups to the company's channels; unmapped is other", () => {
    expect(mapChannel("Paid Search", CHANNELS)).toBe("google_ppc");
    expect(mapChannel("organic search", CHANNELS)).toBe("organic_search");
    expect(mapChannel("Paid Social", CHANNELS)).toBe("other");
    expect(mapChannel("Unassigned", CHANNELS)).toBe("other");
    expect(mapChannel(undefined, CHANNELS)).toBe("other");
  });
  it("strips query strings, fragments and hosts from landing pages", () => {
    expect(normaliseLandingPage("/chc-funding?gclid=abc&email=a@b.com")).toBe("/chc-funding");
    expect(normaliseLandingPage("/guide#section")).toBe("/guide");
    expect(normaliseLandingPage("https://www.example.co.uk/x?y=1")).toBe("/x");
    expect(normaliseLandingPage("?utm=1")).toBe("/");
    expect(normaliseLandingPage("(not set)")).toBe("(not set)");
    expect(normaliseLandingPage("")).toBe("(not set)");
  });
  it("parses dates and property ids", () => {
    expect(ga4Date("20261201")).toBe("2026-12-01");
    expect(propertyPath("312345678")).toBe("properties/312345678");
    expect(propertyPath("properties/312345678")).toBe("properties/312345678");
    expect(() => propertyPath("G-ABC123")).toThrow(/numeric/);
  });
  it("syncs the last 35 days, or backfills on first connect", () => {
    expect(syncWindow(NOW, false)).toEqual({ startDate: "2026-11-10", endDate: "2026-12-14" });
    expect(syncWindow(NOW, true, { backfillDays: 400 }).startDate).toBe("2025-11-10");
  });
  it("builds the documented runReport bodies", () => {
    const b = buildReportRequest({ ...OPTS, includeRegion: true }, { startDate: "2026-11-10", endDate: "2026-12-14" }, "keyEvents", 0, 1000);
    expect(b.dimensions.map((d) => d.name)).toEqual(["date", "sessionDefaultChannelGroup", "sessionSourceMedium", "sessionCampaignName", "landingPage", "region"]);
    expect(b.metrics.map((m) => m.name)).toEqual(["sessions", "engagedSessions", "keyEvents:generate_lead", "keyEvents:click_to_call"]);
    expect(b).toMatchObject({ limit: "1000", offset: "0", returnPropertyQuota: true });
    const e = buildReportRequest(OPTS, { startDate: "2026-11-10", endDate: "2026-12-14" }, "events", 0, 1000);
    expect(e.metrics).toEqual([{ name: "eventCount" }]);
    expect(e.dimensions.at(-1)).toEqual({ name: "eventName" });
    expect(e).toMatchObject({ dimensionFilter: { filter: { fieldName: "eventName", inListFilter: { values: ["generate_lead", "click_to_call"] } } } });
  });
});

describe("GA4 runReport paging, errors and quota", () => {
  const token = { token: "ya29.test", expiresAt: new Date(NOW.getTime() + 3600_000) };
  const range = { startDate: "2026-12-01", endDate: "2026-12-02" };

  it("pages with limit/offset until rowCount", async () => {
    const rows = Array.from({ length: 5 }, (_, i) => row("20261201", "Direct", "(direct) / (none)", "(not set)", `/p${i}`, [i + 1, i, 0, 0]));
    const { http, calls } = mockHttp((url, body) => {
      const b = body as { offset: string; limit: string };
      const off = Number(b.offset), lim = Number(b.limit);
      return { status: 200, body: { ...KEY_HEADERS, rows: rows.slice(off, off + lim), rowCount: 5, propertyQuota: { tokensPerDay: { consumed: 10, remaining: 199_000 } } } };
    });
    const r = await runReportAll(token, { ...OPTS, pageSize: 2 }, range, "keyEvents", http);
    expect(calls).toHaveLength(3);
    expect(calls.map((c) => JSON.parse(c.body!).offset)).toEqual(["0", "2", "4"]);
    expect(calls[0].url).toBe("https://analyticsdata.googleapis.com/v1beta/properties/312345678:runReport");
    expect(calls[0].headers.authorization).toBe("Bearer ya29.test");
    expect(r.response.rows).toHaveLength(5);
    expect(r.quota.tokensPerDayRemaining).toBe(199_000);
  });

  it("retries 429 and 5xx with back-off, honouring Retry-After", async () => {
    const { http, sleeps } = mockHttp((_u, _b, n) =>
      n === 1 ? { status: 429, body: { error: { status: "RESOURCE_EXHAUSTED" } }, headers: { "retry-after": "7" } }
        : n === 2 ? { status: 503, body: { error: { status: "UNAVAILABLE" } } }
          : { status: 200, body: { ...KEY_HEADERS, rows: [], rowCount: 0 } });
    await runReportAll(token, OPTS, range, "keyEvents", http);
    expect(sleeps).toEqual([7000, 2000]);
  });

  it("fails clearly on 403 without retrying", async () => {
    const { http, calls } = mockHttp(() => ({ status: 403, body: { error: { status: "PERMISSION_DENIED", message: "User does not have sufficient permissions for this property." } } }));
    await expect(runReportAll(token, OPTS, range, "keyEvents", http)).rejects.toThrow(/add it as a Viewer/);
    expect(calls).toHaveLength(1);
  });

  it("stops before the daily quota is spent", async () => {
    const rows = Array.from({ length: 4 }, (_, i) => row("20261201", "Direct", "x", "y", `/p${i}`, [1, 1, 0, 0]));
    const { http } = mockHttp((_u, body) => {
      const off = Number((body as { offset: string }).offset);
      return { status: 200, body: { ...KEY_HEADERS, rows: rows.slice(off, off + 2), rowCount: 4, propertyQuota: { tokensPerDay: { remaining: 50 } } } };
    });
    await expect(runReportAll(token, { ...OPTS, pageSize: 2 }, range, "keyEvents", http)).rejects.toThrow(/quota nearly spent/);
  });
});

describe("GA4 rows → web_analytics_daily", () => {
  it("maps, strips and aggregates rows that collapse onto one key", () => {
    const rows = toWebAnalyticsRows(OPTS, [{ mode: "keyEvents", response: { ...KEY_HEADERS, rows: [
      row("20261201", "Paid Search", "google / cpc", "chc_brand", "/funding?gclid=1", [10, 7, 2, 1]),
      row("20261201", "Paid Search", "google / cpc", "chc_brand", "/funding?gclid=2", [5, 3, 1, 0]),
      row("20261201", "Paid Social", "facebook / paid", "awareness", "/", [4, 1, 0, 0]),
      row("20261201", "Email", "newsletter / email", "dec", "/", [6, 2, 0, 1]),
      row("20261202", "Organic Search", "google / organic", "(organic)", "/guide", [20, 15, 1, 2]),
    ] } }]);
    expect(rows).toEqual([
      { day: "2026-12-01", channel: "google_ppc", source_medium: "google / cpc", campaign: "chc_brand", landing_page: "/funding", region: "(not set)", sessions: 15, engaged_sessions: 10, enquiry_forms: 3, call_clicks: 1 },
      { day: "2026-12-01", channel: "other", source_medium: "facebook / paid", campaign: "awareness", landing_page: "/", region: "(not set)", sessions: 4, engaged_sessions: 1, enquiry_forms: 0, call_clicks: 0 },
      { day: "2026-12-01", channel: "other", source_medium: "newsletter / email", campaign: "dec", landing_page: "/", region: "(not set)", sessions: 6, engaged_sessions: 2, enquiry_forms: 0, call_clicks: 1 },
      { day: "2026-12-02", channel: "organic_search", source_medium: "google / organic", campaign: "(organic)", landing_page: "/guide", region: "(not set)", sessions: 20, engaged_sessions: 15, enquiry_forms: 1, call_clicks: 2 },
    ]);
  });

  it("falls back to eventCount filtered by eventName when keyEvents is rejected", async () => {
    const { http, calls } = mockHttp((url, body) => {
      if (url === GOOGLE_TOKEN_URL) return tokenOk;
      const b = body as { metrics: { name: string }[]; dimensions: { name: string }[] };
      if (b.metrics.some((m) => m.name.startsWith("keyEvents:"))) return { status: 400, body: { error: { status: "INVALID_ARGUMENT", message: "Field keyEvents:generate_lead is not a valid metric." } } };
      if (b.metrics[0].name === "eventCount") {
        return { status: 200, body: {
          dimensionHeaders: [...KEY_HEADERS.dimensionHeaders, { name: "eventName" }], metricHeaders: [{ name: "eventCount" }], rowCount: 2,
          rows: [
            { dimensionValues: ["20261201", "Direct", "(direct) / (none)", "(not set)", "/", "generate_lead"].map((value) => ({ value })), metricValues: [{ value: "3" }] },
            { dimensionValues: ["20261201", "Direct", "(direct) / (none)", "(not set)", "/", "click_to_call"].map((value) => ({ value })), metricValues: [{ value: "2" }] },
          ] } };
      }
      return { status: 200, body: { dimensionHeaders: KEY_HEADERS.dimensionHeaders, metricHeaders: [{ name: "sessions" }, { name: "engagedSessions" }], rowCount: 1,
        rows: [row("20261201", "Direct", "(direct) / (none)", "(not set)", "/", [40, 30])] } };
    });
    const r = await fetchWebAnalytics(KEY_JSON, OPTS, { startDate: "2026-12-01", endDate: "2026-12-01" }, http);
    expect(r.eventMetric).toBe("eventCount");
    expect(r.rows).toEqual([{ day: "2026-12-01", channel: "direct_brand", source_medium: "(direct) / (none)", campaign: "(not set)", landing_page: "/", region: "(not set)", sessions: 40, engaged_sessions: 30, enquiry_forms: 3, call_clicks: 2 }]);
    expect(calls).toHaveLength(4); // token, keyEvents (400), sessions, events
  });

  it("replaces the window, removes simulated rows on first connect, and inserts live rows", async () => {
    const sql: { text: string; params?: unknown[] }[] = [];
    const db = { query: async (text: string, params?: unknown[]) => { sql.push({ text, params }); return { rows: [] }; } };
    const rows = toWebAnalyticsRows(OPTS, [{ mode: "keyEvents", response: { ...KEY_HEADERS, rows: [row("20261201", "Direct", "(direct) / (none)", "(not set)", "/", [5, 4, 1, 0])] } }]);
    await writeWebAnalytics(db as never, { startDate: "2026-11-10", endDate: "2026-12-14" }, rows, { removeSynthetic: true });
    expect(sql[0].text).toMatch(/delete from web_analytics_daily where synthetic/);
    expect(sql[1]).toEqual({ text: expect.stringMatching(/delete from web_analytics_daily where day between/), params: ["2026-11-10", "2026-12-14"] });
    expect(sql[2].text).toMatch(/insert into web_analytics_daily\(day,channel,source_medium,campaign,landing_page,region,sessions,engaged_sessions,enquiry_forms,call_clicks, synthetic\)/);
    expect(sql[2].text).toMatch(/on conflict \(day, channel, source_medium, campaign, landing_page, region\) do update/);
    expect(sql[2].params).toEqual(["2026-12-01", "direct_brand", "(direct) / (none)", "(not set)", "/", "(not set)", 5, 4, 1, 0]);
  });
});

describe("GA4 sync refuses unless live read-only access is approved", () => {
  const src = (over: Partial<DataSourceRow>): DataSourceRow => ({ key: "ga4", name: "Google Analytics 4", provider: "google_analytics", mode: "read_only", status: "approved", config: {}, read_approved_by: "Jo", read_approved_at: NOW, last_sync_at: null, ...over });

  it("assertLiveReadOnly", () => {
    expect(() => assertLiveReadOnly(src({ mode: "simulated" }), "ga4")).toThrow(/has not been approved/);
    expect(() => assertLiveReadOnly(src({ mode: "live_write" }), "ga4")).toThrow(/has not been approved/);
    expect(() => assertLiveReadOnly(src({ read_approved_at: null, read_approved_by: null }), "ga4")).toThrow(/no approval is recorded/);
    expect(() => assertLiveReadOnly(null, "ga4")).toThrow(/not configured/);
    expect(() => assertLiveReadOnly(src({}), "ga4")).not.toThrow();
  });

  /** A fake os_sync pool answering the connector's queries. */
  function fakePool(state: { source: DataSourceRow; secret: string | null; liveRuns: boolean }) {
    const log: string[] = [];
    const query = async (text: string, params?: unknown[]) => {
      log.push(text);
      if (/from data_sources where key/.test(text)) return { rows: [state.source] };
      if (/select 1 from source_secrets/.test(text)) return { rows: state.secret ? [{}] : [] };
      if (/select ciphertext from source_secrets/.test(text)) return { rows: state.secret ? [{ ciphertext: state.secret }] : [] };
      if (/insert into sync_runs/.test(text)) return { rows: [{ id: 7 }] };
      if (/from sync_runs where source_key/.test(text)) return { rows: state.liveRuns ? [{}] : [] };
      if (/select business_model from companies/.test(text)) return { rows: [{ business_model: { revenueEngine: { channels: CHANNELS.map((c) => ({ ...c, name: c.key })), ga4: { propertyId: "312345678", enquiryEvent: "generate_lead", callEvent: "click_to_call" } } } }] };
      void params;
      return { rows: [] };
    };
    return { pool: { query, connect: async () => ({ query, release: () => {} }) } as never, log };
  }

  it("does nothing in simulated mode (no run, no request)", async () => {
    const { pool, log } = fakePool({ source: src({ mode: "simulated" }), secret: null, liveRuns: false });
    const { http, calls } = mockHttp(() => tokenOk);
    expect(await syncGa4(pool, { http })).toEqual({ status: "skipped", reason: "GA4 is simulated" });
    expect(calls).toHaveLength(0);
    expect(log.some((t) => /insert|update|delete/.test(t))).toBe(false);
  });

  it("refuses a read-only source with no recorded approval, and skips without a credential", async () => {
    const a = fakePool({ source: src({ read_approved_at: null, read_approved_by: null }), secret: "x", liveRuns: false });
    await expect(syncGa4(a.pool, { http: mockHttp(() => tokenOk).http })).rejects.toThrow(/no approval is recorded/);
    const b = fakePool({ source: src({}), secret: null, liveRuns: false });
    expect(await syncGa4(b.pool, { http: mockHttp(() => tokenOk).http })).toMatchObject({ status: "skipped", reason: expect.stringMatching(/no credential/) });
  });

  it("backfills on first connect and records the run", async () => {
    process.env.OS_ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef-test-only";
    const { pool, log } = fakePool({ source: src({}), secret: encryptSecret(KEY_JSON, "ga4"), liveRuns: false });
    const { http, calls } = mockHttp((url) => url === GOOGLE_TOKEN_URL ? tokenOk
      : { status: 200, body: { ...KEY_HEADERS, rowCount: 1, rows: [row("20261201", "Referral", "trustpilot.com / referral", "(referral)", "/reviews?x=1", [9, 6, 1, 1])] } });
    const r = await syncGa4(pool, { http });
    expect(r).toMatchObject({ status: "done", rows: 1, backfill: true, eventMetric: "keyEvents", range: { startDate: "2025-10-16", endDate: "2026-12-14" } });
    expect(calls).toHaveLength(2);
    expect(log.some((t) => /delete from web_analytics_daily where synthetic/.test(t))).toBe(true);
    expect(log.some((t) => /update sync_runs set status='done'/.test(t))).toBe(true);
    expect(log.some((t) => /update data_sources set status='connected'/.test(t))).toBe(true);
  });

  it("records a failure on the run and the source", async () => {
    process.env.OS_ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef-test-only";
    const { pool, log } = fakePool({ source: src({}), secret: encryptSecret(KEY_JSON, "ga4"), liveRuns: true });
    const { http } = mockHttp((url) => url === GOOGLE_TOKEN_URL ? tokenOk : { status: 403, body: { error: { status: "PERMISSION_DENIED" } } });
    const r = await syncGa4(pool, { http });
    expect(r).toMatchObject({ status: "failed", error: expect.stringMatching(/no access to properties\/312345678/) });
    expect(log.some((t) => /update sync_runs set status='failed'/.test(t))).toBe(true);
    expect(log.some((t) => /update data_sources set status='error'/.test(t))).toBe(true);
    expect(log.some((t) => /web_analytics_daily/.test(t))).toBe(false);
  });
});
