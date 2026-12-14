// Google service-account authentication without an SDK: a JWT signed with RS256 (node:crypto),
// exchanged for an access token (OAuth 2.0 JWT bearer grant). Only read-only scopes are allowed.
import crypto from "node:crypto";
import { z } from "zod";
import { apiErrorMessage, ConnectorError, type HttpDeps } from "./http";

export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GA4_READONLY_SCOPE = "https://www.googleapis.com/auth/analytics.readonly";
const READ_ONLY_SCOPES = new Set([GA4_READONLY_SCOPE]);

/** The JSON key file Google issues for a service account. Unknown fields are ignored (and not stored). */
export const ServiceAccountKey = z.object({
  type: z.literal("service_account", { message: "This is not a service-account key (type must be service_account)" }),
  project_id: z.string().optional(),
  private_key_id: z.string().min(1, "private_key_id is missing"),
  private_key: z.string().includes("PRIVATE KEY", { message: "private_key is missing or not a PEM key" }),
  client_email: z.string().email("client_email is missing"),
  client_id: z.string().optional(),
  token_uri: z.string().optional(),
});
export type ServiceAccountKey = z.infer<typeof ServiceAccountKey>;

/** Parses a pasted or uploaded key file. Checks the private key loads; never echoes key material in errors. */
export function parseServiceAccountKey(json: string): ServiceAccountKey {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new ConnectorError("The service-account key is not valid JSON");
  }
  const k = ServiceAccountKey.safeParse(raw);
  if (!k.success) throw new ConnectorError(k.error.issues[0]?.message ?? "The service-account key is incomplete");
  try {
    crypto.createPrivateKey(k.data.private_key);
  } catch {
    throw new ConnectorError("The service-account private key could not be read");
  }
  // keep only what authentication needs
  return { type: "service_account", project_id: k.data.project_id, private_key_id: k.data.private_key_id, private_key: k.data.private_key, client_email: k.data.client_email };
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");

/** Creates the signed assertion. The audience is always Google's token endpoint (never the key file's token_uri). */
export function createServiceAccountJwt(key: ServiceAccountKey, scope: string, now: Date): string {
  if (!READ_ONLY_SCOPES.has(scope)) throw new ConnectorError(`Refusing to request scope ${scope}: connectors use read-only scopes only`);
  const iat = Math.floor(now.getTime() / 1000);
  const header = { alg: "RS256", typ: "JWT", kid: key.private_key_id };
  const claims = { iss: key.client_email, scope, aud: GOOGLE_TOKEN_URL, iat, exp: iat + 3600 };
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const sig = crypto.sign("RSA-SHA256", Buffer.from(input), key.private_key);
  return `${input}.${b64url(sig)}`;
}

export interface AccessToken { token: string; expiresAt: Date }

export async function getAccessToken(key: ServiceAccountKey, http: HttpDeps, scope = GA4_READONLY_SCOPE): Promise<AccessToken> {
  const assertion = createServiceAccountJwt(key, scope, http.now());
  const body = new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString();
  const res = await http.fetch(GOOGLE_TOKEN_URL, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
  const text = await res.text();
  if (!res.ok) throw new ConnectorError(`Google sign-in failed for ${key.client_email}: ${apiErrorMessage(res.status, text)}`, res.status, res.status >= 500);
  const j = JSON.parse(text) as { access_token?: string; expires_in?: number; scope?: string };
  if (!j.access_token) throw new ConnectorError("Google sign-in returned no access token");
  // Google echoes granted scopes on some flows; refuse anything broader than read-only.
  if (j.scope && j.scope.split(" ").some((s) => s && !READ_ONLY_SCOPES.has(s))) throw new ConnectorError(`Google granted unexpected scopes (${j.scope}); refusing to continue`);
  return { token: j.access_token, expiresAt: new Date(http.now().getTime() + (j.expires_in ?? 3600) * 1000) };
}
