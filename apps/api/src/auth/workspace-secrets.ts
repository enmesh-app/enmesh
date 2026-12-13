import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

const defaults = new Set([
  "enmesh-dev-secret-change-in-production-32bytes",
  "change-me-to-a-random-32-byte-secret-in-production",
]);

export function workspaceEncryptionKey(authSecret: string, context: string): Buffer | undefined {
  const trimmed = authSecret.trim();
  if (Buffer.byteLength(trimmed) < 32 || defaults.has(trimmed)) return undefined;
  return Buffer.from(hkdfSync("sha256", authSecret, "", context, 32));
}

export function sealSecret(key: Buffer, scope: string, secret: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(scope));
  const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return ["v1", nonce.toString("base64url"), cipher.getAuthTag().toString("base64url"), ciphertext.toString("base64url")].join(":");
}

export function unsealSecret(key: Buffer, scope: string, stored: string) {
  const [version, nonce, tag, ciphertext, extra] = stored.split(":");
  if (version !== "v1" || !nonce || !tag || !ciphertext || extra !== undefined) return undefined;
  try {
    const iv = Buffer.from(nonce, "base64url");
    if (iv.length !== 12) return undefined;
    const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
    decipher.setAAD(Buffer.from(scope));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return undefined;
  }
}
