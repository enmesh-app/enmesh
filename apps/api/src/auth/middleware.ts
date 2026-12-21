import { CAPTURE_PROJECTS_SCOPE, CAPTURE_SCOPE, NAS_SYNC_PATH, NAS_SYNC_SCOPE, eventKind, workshopEventPath } from "@enmesh/shared";
import crypto from "node:crypto";
import type { Context, Next } from "hono";
import { and, eq, isNull } from "drizzle-orm";
import { config } from "../config.js";
import {
  apiKeys,
  db,
  memberships,
  organizations,
  storageSources,
  users,
} from "../db/index.js";
import { auth, hashApiKey } from "./better-auth.js";

export interface AuthPrincipal {
  userId: string;
  email: string;
  name: string;
  isInstanceAdmin: boolean;
  authMethod: "session" | "proxy_header" | "api_key";
  orgId: string;
  orgRole: "owner" | "admin" | "member" | "viewer";
  apiKeyScopes?: string[];
  nasLibrary?: string;
}

export function hasRequiredScopes(
  principal: AuthPrincipal,
  required: string[],
  mode: "all" | "any" = "all",
): boolean {
  if (principal.authMethod !== "api_key") {
    return principal.orgRole !== "viewer";
  }
  const scopes = principal.apiKeyScopes ?? [];
  if (scopes.includes("*")) {
    return true;
  }
  if (mode === "any") {
    return required.some((scope) => scopes.includes(scope));
  }
  return required.every((scope) => scopes.includes(scope));
}

export interface AppVariables {
  principal: AuthPrincipal;
}

function extractApiKey(c: Context): string | null {
  const xKey = c.req.header("x-api-key");
  if (xKey?.startsWith("enm_")) return xKey.trim();
  const authHeader = c.req.header("authorization");
  if (authHeader?.toLowerCase().startsWith("bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token.startsWith("enm_")) return token;
  }
  return null;
}

async function resolveOrProvisionProxyUser(email: string, name: string) {
  const normalizedEmail = email.trim().toLowerCase();
  const existing = await db.select().from(users).where(eq(users.email, normalizedEmail)).limit(1);
  if (existing[0]) return existing[0];

  const userId = crypto.randomUUID();
  const existingCount = await db.select({ id: users.id }).from(users).limit(1);
  const isFirstUser = existingCount.length === 0;

  const [createdUser] = await db
    .insert(users)
    .values({
      id: userId,
      email: normalizedEmail,
      name: name.trim() || normalizedEmail.split("@")[0] || "Maker",
      emailVerified: true,
      isInstanceAdmin: isFirstUser,
    })
    .returning();

  const slugBase = normalizedEmail.split("@")[0]?.replace(/[^a-z0-9]+/gi, "-").toLowerCase() || "workshop";
  const slug = `${slugBase}-${userId.slice(0, 6)}`;
  const [org] = await db
    .insert(organizations)
    .values({
      name: `${createdUser!.name}'s Workshop`,
      slug,
      isPersonal: true,
    })
    .returning();

  await db.insert(memberships).values({
    orgId: org!.id,
    userId: createdUser!.id,
    role: "owner",
  });

  await db.insert(storageSources).values({
    orgId: org!.id,
    name: "Managed Inbox",
    kind: "local_rw",
    isManagedInbox: true,
    configJson: { rootPath: config.dataDir },
  });

  return createdUser!;
}

async function resolveUserOrg(
  userId: string,
  requestedOrgId?: string | null,
): Promise<{ orgId: string; role: "owner" | "admin" | "member" | "viewer" } | null> {
  const userMemberships = await db
    .select()
    .from(memberships)
    .where(eq(memberships.userId, userId));

  if (userMemberships.length === 0) return null;

  if (requestedOrgId) {
    const matched = userMemberships.find((m) => m.orgId === requestedOrgId);
    if (matched) return { orgId: matched.orgId, role: matched.role };
    return null;
  }

  return { orgId: userMemberships[0]!.orgId, role: userMemberships[0]!.role };
}

export async function requireApiKey(c: Context<{ Variables: AppVariables }>, next: Next) {
  if (!extractApiKey(c)) return c.json({ error: "An Enmesh API key is required." }, 401);
  return requireAuth(c, next);
}

export async function requireAuth(c: Context<{ Variables: AppVariables }>, next: Next) {
  const requestedOrgId = c.req.header("x-enmesh-org-id") ?? c.req.query("org_id") ?? null;

  // 1. Revocable API key (enm_...)
  const rawKey = extractApiKey(c);
  if (rawKey) {
    const keyHash = hashApiKey(rawKey);
    const [keyRow] = await db
      .select()
      .from(apiKeys)
      .where(and(eq(apiKeys.keyHash, keyHash), isNull(apiKeys.revokedAt)))
      .limit(1);

    if (!keyRow || (keyRow.expiresAt && keyRow.expiresAt < new Date())) {
      return c.json({ error: "Invalid or expired API key" }, 401);
    }

    const scopes = Array.isArray(keyRow.scopes) ? keyRow.scopes : [];
    if (scopes.some(scope => typeof scope === "string" && scope.startsWith("workshop-events:"))) {
      if (!eventKind(scopes) || c.req.method !== "GET" || c.req.path !== workshopEventPath ||
          (requestedOrgId && requestedOrgId !== keyRow.orgId)) {
        return c.json({ error: "This key can only read its workshop event feed." }, 403);
      }
      const member = await resolveUserOrg(keyRow.userId, keyRow.orgId);
      if (member?.role !== "owner" && member?.role !== "admin") {
        return c.json({ error: "The event key owner needs workspace administrator access." }, 403);
      }
    }
    if (scopes.includes(NAS_SYNC_SCOPE)) {
      if (scopes.length !== 1 || c.req.method !== "POST" || c.req.path !== NAS_SYNC_PATH ||
          (requestedOrgId && requestedOrgId !== keyRow.orgId)) {
        return c.json({ error: "This key only permits NAS sync in its workspace." }, 403);
      }
      const membership = await resolveUserOrg(keyRow.userId, keyRow.orgId);
      if (membership?.role !== "owner" && membership?.role !== "admin") {
        return c.json({ error: "The NAS key owner needs workspace administrator access." }, 403);
      }
    }
    if (scopes.includes(CAPTURE_SCOPE)) {
      const path = c.req.path;
      const isCaptureRequest =
        (path === "/api/v1/auth/me" && c.req.method === "GET") ||
        ((path === "/api/v1/storage/captures/projects" ||
          path === "/api/v1/storage/captures/patreon/status" ||
          path === "/api/v1/storage/captures/patreon/link") && c.req.method === "POST" &&
          scopes.includes(CAPTURE_PROJECTS_SCOPE)) ||
        (path === "/api/v1/storage/upload" && c.req.method === "POST") ||
        (/^\/api\/v1\/storage\/upload\/[A-Za-z0-9_-]{24}$/.test(path) &&
          ["GET", "HEAD", "PATCH"].includes(c.req.method)) ||
        ((path === "/api/v1/storage/captures" || path === "/api/v1/storage/captures/suggestions" ||
          path === "/api/v1/storage/captures/source") &&
          c.req.method === "POST");
      if (!isCaptureRequest || (requestedOrgId && requestedOrgId !== keyRow.orgId)) {
        return c.json({ error: "This API key only permits Capture in its paired workspace." }, 403);
      }
    }

    const [user] = await db.select().from(users).where(eq(users.id, keyRow.userId)).limit(1);
    if (!user) return c.json({ error: "API key owner no longer exists" }, 401);

    await db
      .update(apiKeys)
      .set({ lastUsedAt: new Date() })
      .where(eq(apiKeys.id, keyRow.id))
      .catch(() => undefined);

    c.set("principal", {
      userId: user.id,
      email: user.email,
      name: user.name,
      isInstanceAdmin: user.isInstanceAdmin,
      authMethod: "api_key",
      orgId: keyRow.orgId,
      orgRole: "admin",
      apiKeyScopes: scopes,
      nasLibrary: scopes.includes(NAS_SYNC_SCOPE) ? keyRow.name : undefined,
    });
    return next();
  }

  // 2. Trusted reverse-proxy SSO headers (Authentik, Authelia, Cloudflare Access)
  if (config.trustedProxyHeaders) {
    const proxySecretOk =
      !config.trustedProxySecret ||
      c.req.header("x-enmesh-proxy-secret") === config.trustedProxySecret;

    const proxyEmail =
      c.req.header(config.trustedProxyUserHeader) ??
      c.req.header("cf-access-authenticated-user-email");

    if (proxySecretOk && proxyEmail) {
      const proxyName =
        c.req.header(config.trustedProxyNameHeader) ?? proxyEmail.split("@")[0] ?? "Maker";
      const user = await resolveOrProvisionProxyUser(proxyEmail, proxyName);
      const org = await resolveUserOrg(user.id, requestedOrgId);
      if (!org) return c.json({ error: "Organization access denied" }, 403);

      c.set("principal", {
        userId: user.id,
        email: user.email,
        name: user.name,
        isInstanceAdmin: user.isInstanceAdmin,
        authMethod: "proxy_header",
        orgId: org.orgId,
        orgRole: org.role,
      });
      return next();
    }
  }

  // 3. Better Auth browser session
  const sessionResult = await auth.api
    .getSession({ headers: c.req.raw.headers })
    .catch(() => null);

  if (!sessionResult?.user) {
    return c.json({ error: "Authentication required" }, 401);
  }

  const [dbUser] = await db
    .select()
    .from(users)
    .where(eq(users.id, sessionResult.user.id))
    .limit(1);

  if (!dbUser) {
    return c.json({ error: "User not found" }, 401);
  }

  const org = await resolveUserOrg(dbUser.id, requestedOrgId);
  if (!org) {
    return c.json({ error: "No organization membership found for user" }, 403);
  }

  c.set("principal", {
    userId: dbUser.id,
    email: dbUser.email,
    name: dbUser.name,
    isInstanceAdmin: dbUser.isInstanceAdmin,
    authMethod: "session",
    orgId: org.orgId,
    orgRole: org.role,
  });

  return next();
}
