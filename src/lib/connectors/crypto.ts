// Credential encryption for source_secrets. AES-256-GCM with a 256-bit key derived (HKDF-SHA256)
// from OS_ENCRYPTION_KEY. The source key is bound in as additional authenticated data, so a
// ciphertext copied onto another data source fails to decrypt. Plaintext never leaves this module
// except to the connector that needs it; it is never logged or sent to the browser.
import crypto from "node:crypto";

const VERSION = "v1";
const INFO = "omni-os source_secrets v1";

export class SecretError extends Error {}

/** Derives the data-encryption key. OS_ENCRYPTION_KEY must hold at least 32 characters (e.g. `openssl rand -hex 32`). */
export function deriveKey(secret = process.env.OS_ENCRYPTION_KEY): Buffer {
  if (!secret || secret.trim().length < 32) throw new SecretError("OS_ENCRYPTION_KEY is not set (or shorter than 32 characters); credentials cannot be stored or read");
  return Buffer.from(crypto.hkdfSync("sha256", Buffer.from(secret.trim(), "utf8"), Buffer.alloc(0), Buffer.from(INFO, "utf8"), 32));
}

/** Encrypts `plaintext` for the data source `sourceKey`. Output: `v1:<base64(iv | tag | ciphertext)>`. */
export function encryptSecret(plaintext: string, sourceKey: string, key: Buffer = deriveKey()): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(sourceKey, "utf8"));
  const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  return `${VERSION}:${Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64")}`;
}

export function decryptSecret(ciphertext: string, sourceKey: string, key: Buffer = deriveKey()): string {
  const [v, body] = ciphertext.split(":", 2);
  if (v !== VERSION || !body) throw new SecretError("unrecognised credential format");
  const raw = Buffer.from(body, "base64");
  if (raw.length < 29) throw new SecretError("credential is truncated");
  try {
    const d = crypto.createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
    d.setAAD(Buffer.from(sourceKey, "utf8"));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
  } catch {
    // never echo the cipher error (or any part of the secret)
    throw new SecretError("credential could not be decrypted (wrong OS_ENCRYPTION_KEY, or it belongs to another source)");
  }
}
