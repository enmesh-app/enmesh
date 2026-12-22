import { Hono } from "hono";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { CAPTURE_PROJECTS_SCOPE, CAPTURE_SCOPE, CreateOrganizationSchema, NAS_SYNC_SCOPE, eventKind } from "@enmesh/shared";
import { z } from "zod";
import { generateApiKey } from "../auth/better-auth.js";
import { hasRequiredScopes, requireAuth, type AppVariables } from "../auth/middleware.js";
import { config } from "../config.js";
import { apiKeys, db, memberships, organizations, storageSources, withOrgTx } from "../db/index.js";

export const orgRoutes = new Hono<{ Variables: AppVariables }>();

orgRoutes.use("*", requireAuth);

orgRoutes.get("/auth/me", async (c) => {
  const principal = c.get("principal");
  const capture = principal.apiKeyScopes?.includes(CAPTURE_SCOPE);
  const orgRows = await db
    .select({
      id: organizations.id,
      name: organizations.name,
      slug: organizations.slug,
      isPersonal: organizations.isPersonal,
      role: memberships.role,
    })
    .from(memberships)
    .innerJoin(organizations, eq(memberships.orgId, organizations.id))
    .where(and(eq(memberships.userId, principal.userId), capture ? eq(memberships.orgId, principal.orgId) : undefined));

  return c.json({
    user: {
      id: principal.userId,
      email: principal.email,
      name: principal.name,
      isInstanceAdmin: principal.isInstanceAdmin,
      authMethod: principal.authMethod,
    },
    activeOrgId: principal.orgId,
    canCapture: capture === true,
    canFindCaptureProjects: capture === true && principal.apiKeyScopes?.includes(CAPTURE_PROJECTS_SCOPE),
    activeOrgRole: principal.orgRole,
    organizations: orgRows,
    companionUrls: config.companionUrls,
  });
});

orgRoutes.get("/orgs", async (c) => {
  const principal = c.get("principal");
  const rows = await db
    .select({
      id: organizations.id,
      name: organizations.name,
      slug: organizations.slug,
      isPersonal: organizations.isPersonal,
      role: memberships.role,
      createdAt: organizations.createdAt,
    })
    .from(memberships)
    .innerJoin(organizations, eq(memberships.orgId, organizations.id))
    .where(eq(memberships.userId, principal.userId));

  return c.json({ items: rows });
});

orgRoutes.post("/orgs", async (c) => {
  const principal = c.get("principal");
  const body = await c.req.json().catch(() => null);
  const parsed = CreateOrganizationSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid organization payload", details: parsed.error.flatten() }, 400);
  }

  const [org] = await db
    .insert(organizations)
    .values({
      name: parsed.data.name,
      slug: parsed.data.slug,
      isPersonal: false,
    })
    .returning();

  await withOrgTx(org!.id, async (tx) => {
    await tx.insert(memberships).values({
      orgId: org!.id,
      userId: principal.userId,
      role: "owner",
    });

    await tx.insert(storageSources).values({
      orgId: org!.id,
      name: "Managed Inbox",
      kind: "local_rw",
      isManagedInbox: true,
      configJson: { rootPath: `${config.dataDir}/${org!.slug}` },
    });
  });

  return c.json(org, 201);
});

const CreateApiKeySchema = z.object({
  name: z.string().min(1).max(120),
  scopes: z.array(z.string()).default(["read", "write"]),
});

orgRoutes.get("/api-keys", async (c) => {
  const { orgId } = c.get("principal");
  const rows = await withOrgTx(orgId, (tx) =>
    tx
      .select({
        id: apiKeys.id,
        name: apiKeys.name,
        keyPrefix: apiKeys.keyPrefix,
        scopes: apiKeys.scopes,
        lastUsedAt: apiKeys.lastUsedAt,
        expiresAt: apiKeys.expiresAt,
        createdAt: apiKeys.createdAt,
      })
      .from(apiKeys)
      .where(and(eq(apiKeys.orgId, orgId), isNull(apiKeys.revokedAt)))
      .orderBy(desc(apiKeys.createdAt)),
  );

  return c.json({ items: rows });
});

orgRoutes.post("/api-keys", async (c) => {
  const principal = c.get("principal");
  const { orgId, userId } = principal;
  if (!hasRequiredScopes(principal, ["write"])) {
    return c.json({ error: "You need write access to issue keys." }, 403);
  }
  const body = await c.req.json().catch(() => null);
  const parsed = CreateApiKeySchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid API key request", details: parsed.error.flatten() }, 400);
  }

  const scopes = parsed.data.scopes;
  if (scopes.some(scope => scope.startsWith("workshop-events:"))) {
    if (principal.authMethod === "api_key" || !["owner", "admin"].includes(principal.orgRole)) {
      return c.json({ error: "Sign in as a workspace administrator to subscribe." }, 403);
    }
    if (!eventKind(scopes)) return c.json({ error: "Choose one event type per key." }, 400);
    c.header("Cache-Control", "private, no-store");
  }
  if (scopes.includes(CAPTURE_SCOPE) || scopes.includes(CAPTURE_PROJECTS_SCOPE)) {
    if (!scopes.includes(CAPTURE_SCOPE) || new Set(scopes).size !== scopes.length ||
        scopes.some(scope => scope !== CAPTURE_SCOPE && scope !== CAPTURE_PROJECTS_SCOPE)) {
      return c.json({ error: "Use Capture with optional project search only." }, 400);
    }
  }
  const nas = parsed.data.scopes.includes(NAS_SYNC_SCOPE);
  if (nas) {
    if (principal.orgRole !== "admin" && principal.orgRole !== "owner") {
      return c.json({ error: "Only a workspace administrator can pair a NAS." }, 403);
    }
    if (parsed.data.scopes.length !== 1 || !parsed.data.name.trim() || /[\u0000-\u001f]/.test(parsed.data.name)) {
      return c.json({ error: "Use a library name and only the NAS sync permission." }, 400);
    }
    parsed.data.name = parsed.data.name.trim();
  }
  const { rawKey, prefix, hash } = generateApiKey();
  const created = await withOrgTx(orgId, async (tx) => {
    if (nas) {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${orgId}), hashtext(${parsed.data.name}))`);
      const [active] = await tx.select({ id: apiKeys.id }).from(apiKeys)
        .where(and(eq(apiKeys.orgId, orgId), eq(apiKeys.name, parsed.data.name), isNull(apiKeys.revokedAt),
          sql`${apiKeys.scopes} @> '["nas:sync"]'`)).limit(1);
      if (active) return null;
    }
    const [key] = await tx
      .insert(apiKeys)
      .values({
        orgId,
        userId,
        name: parsed.data.name,
        keyPrefix: prefix,
        keyHash: hash,
        scopes: parsed.data.scopes,
      })
      .returning({
        id: apiKeys.id,
        name: apiKeys.name,
        keyPrefix: apiKeys.keyPrefix,
        scopes: apiKeys.scopes,
        createdAt: apiKeys.createdAt,
      });
    return key;
  });
  if (!created) return c.json({ error: "Revoke the existing NAS key for this library first." }, 409);

  return c.json({ ...created, key: rawKey }, 201);
});

orgRoutes.delete("/api-keys/:id", async (c) => {
  const principal = c.get("principal");
  const { orgId } = principal;
  const id = c.req.param("id");
  const mayRevokeEvents = principal.authMethod !== "api_key" && ["owner", "admin"].includes(principal.orgRole);
  const updated = await withOrgTx(orgId, (tx) =>
    tx
      .update(apiKeys)
      .set({ revokedAt: new Date() })
      .where(and(eq(apiKeys.id, id), eq(apiKeys.orgId, orgId),
        mayRevokeEvents ? undefined : sql`NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(${apiKeys.scopes}) s WHERE s LIKE 'workshop-events:%')`))
      .returning({ id: apiKeys.id }),
  );

  if (updated.length === 0) return c.json({ error: "API key not found" }, 404);
  return c.json({ revoked: true, id });
});
