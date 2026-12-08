import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import type { WorkspaceKeyProvider, WorkspaceProviderKeyTest } from "@enmesh/shared";
import { and, eq } from "drizzle-orm";
import { config } from "../config.js";
import { withOrgTx, workspaceProviderKeys } from "../db/index.js";

const context = "enmesh.workspace-provider-keys.v1";
const defaults = new Set([
  "enmesh-dev-secret-change-in-production-32bytes",
  "change-me-to-a-random-32-byte-secret-in-production",
]);

export function providerKeyEncryptionKey(authSecret: string): Buffer | undefined {
  const trimmed = authSecret.trim();
  if (Buffer.byteLength(trimmed) < 32 || defaults.has(trimmed)) return undefined;
  return Buffer.from(hkdfSync("sha256", authSecret, "", context, 32));
}

function keyScope(orgId: string, provider: WorkspaceKeyProvider) {
  return Buffer.from(`${context}:${orgId}:${provider}`);
}

export function sealProviderKey(key: Buffer, orgId: string, provider: WorkspaceKeyProvider, secret: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(keyScope(orgId, provider));
  const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return ["v1", nonce.toString("base64url"), cipher.getAuthTag().toString("base64url"), ciphertext.toString("base64url")].join(":");
}

export function unsealProviderKey(key: Buffer, orgId: string, provider: WorkspaceKeyProvider, stored: string) {
  const [version, nonce, tag, ciphertext, extra] = stored.split(":");
  if (version !== "v1" || !nonce || !tag || !ciphertext || extra !== undefined) return undefined;
  try {
    const iv = Buffer.from(nonce, "base64url");
    if (iv.length !== 12) return undefined;
    const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
    decipher.setAAD(keyScope(orgId, provider));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return undefined;
  }
}

type OrgTx = Parameters<Parameters<typeof withOrgTx>[1]>[0];

export async function readWorkspaceProviderKey(tx: OrgTx, orgId: string, provider: WorkspaceKeyProvider, lock = false) {
  const statement = tx.select({ encryptedKey: workspaceProviderKeys.encryptedKey }).from(workspaceProviderKeys)
    .where(and(eq(workspaceProviderKeys.orgId, orgId), eq(workspaceProviderKeys.provider, provider)));
  const [row] = await (lock ? statement.for("share") : statement);
  if (!row) return { status: "missing" } as const;
  const key = providerKeyEncryptionKey(config.betterAuthSecret);
  const apiKey = key && unsealProviderKey(key, orgId, provider, row.encryptedKey);
  return apiKey ? { status: "available", apiKey } as const : { status: "unreadable" } as const;
}

const providerTests: Record<WorkspaceKeyProvider, { url: string; headers: (key: string) => Record<string, string> }> = {
  anthropic: {
    url: "https://api.anthropic.com/v1/models?limit=1",
    headers: key => ({ "x-api-key": key, "anthropic-version": "2026-10-21" }),
  },
  gemini: {
    url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1",
    headers: key => ({ "x-goog-api-key": key }),
  },
  openai: {
    url: "https://api.openai.com/v1/models",
    headers: key => ({ Authorization: `Bearer ${key}` }),
  },
  openrouter: {
    url: "https://openrouter.ai/api/v1/key",
    headers: key => ({ Authorization: `Bearer ${key}` }),
  },
};

export async function testWorkspaceProviderKey(provider: WorkspaceKeyProvider, apiKey: string): Promise<WorkspaceProviderKeyTest> {
  const spec = providerTests[provider];
  try {
    const res = await fetch(spec.url, {
      method: "GET",
      headers: spec.headers(apiKey),
      redirect: "error",
      signal: AbortSignal.timeout(8_000),
    });
    await res.body?.cancel().catch(() => undefined);
    if (res.ok) return { status: "valid" };
    if (res.status === 401 || res.status === 403 || (provider === "gemini" && res.status === 400)) {
      return { status: "rejected" };
    }
  } catch {
    // Use a generic result. Vendor errors can contain credential information.
  }
  return { status: "unavailable" };
}
