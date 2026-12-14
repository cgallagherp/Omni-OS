// The HTTP layer connectors use. Injectable, so tests run against mocks and never call out.
export type HttpFetch = (url: string, init: { method: "GET" | "POST"; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null };
  text(): Promise<string>;
}>;

export interface HttpDeps {
  fetch: HttpFetch;
  /** waits between retries (tests pass a no-op) */
  sleep: (ms: number) => Promise<void>;
  now: () => Date;
}

export const defaultHttp: HttpDeps = {
  fetch: (url, init) => fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(60_000) }),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => new Date(),
};

/** An error from a remote API, safe to store in data_sources.last_error (never contains credentials). */
export class ConnectorError extends Error {
  constructor(message: string, readonly status?: number, readonly retryable = false) {
    super(message);
  }
}

/** A short, credential-free summary of an error body from a Google API. */
export function apiErrorMessage(status: number, body: string): string {
  let detail = "";
  try {
    const j = JSON.parse(body) as { error?: { message?: string; status?: string } | string; error_description?: string };
    if (typeof j.error === "string") detail = `${j.error}${j.error_description ? `: ${j.error_description}` : ""}`;
    else if (j.error) detail = `${j.error.status ?? ""}${j.error.message ? `: ${j.error.message}` : ""}`;
  } catch {
    detail = body.slice(0, 200);
  }
  return `HTTP ${status}${detail ? ` ${detail}` : ""}`.slice(0, 500);
}
