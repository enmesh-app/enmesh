import { Hono } from "hono";
import { and, asc, eq, sql } from "drizzle-orm";
import {
  CreateIntegrationSchema,
  UpdateIntegrationSchema,
  UpdateProfileSchema,
  UpdateUserPreferencesSchema,
  UpdateWorkspaceSettingsSchema,
  UserPreferencesSchema,
  WorkspaceSettingsSchema,
  workspaceSettingsForV1,
  WorkspaceCaptionProviderSchema,
} from "@enmesh/shared";
import { hasRequiredScopes, requireAuth, type AppVariables } from "../auth/middleware.js";
import { indexSearchFiles, loadSearchSettings, searchEmbeddingProvider, SearchEmbeddingError } from "../ai/search-embeddings.js";
import { workspaceProviderKeyRoutes } from "./workspace-provider-keys.js";
import { readWorkspaceProviderKey } from "../ai/workspace-provider-keys.js";
import { validWorkspaceCaptionModel } from "../ai/workspace-captions.js";
import {
  db,
  integrationConnections,
  memberships,
  organizations,
  userPreferences,
  users,
  withOrgTx,
  workspaceSettings,
} from "../db/index.js";

export const settingsRoutes = new Hono<{ Variables: AppVariables }>();

settingsRoutes.use("*", requireAuth);
settingsRoutes.route("/settings/workspace/providers", workspaceProviderKeyRoutes);

// =============================================================================
// User Profile & Personal Preferences
// =============================================================================

settingsRoutes.get("/profile", async (c) => {
  const principal = c.get("principal");
  const [userRow] = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      image: users.image,
      bio: users.bio,
      isInstanceAdmin: users.isInstanceAdmin,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(eq(users.id, principal.userId))
    .limit(1);

  if (!userRow) return c.json({ error: "User not found" }, 404);

  const [prefRow] = await db
    .select()
    .from(userPreferences)
    .where(eq(userPreferences.userId, principal.userId))
    .limit(1);

  const preferences = UserPreferencesSchema.parse(prefRow?.prefsJson ?? {});

  return c.json({
    user: { ...userRow, authMethod: principal.authMethod },
    preferences,
  });
});

settingsRoutes.patch("/profile", async (c) => {
  const principal = c.get("principal");
  const body = await c.req.json().catch(() => null);
  const parsed = UpdateProfileSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid profile update", details: parsed.error.flatten() }, 400);
  }

  const [updated] = await db
    .update(users)
    .set({
      ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
      ...(parsed.data.bio !== undefined ? { bio: parsed.data.bio } : {}),
      ...(parsed.data.image !== undefined ? { image: parsed.data.image || null } : {}),
      updatedAt: new Date(),
    })
    .where(eq(users.id, principal.userId))
    .returning({
      id: users.id,
      name: users.name,
      email: users.email,
      image: users.image,
      bio: users.bio,
      isInstanceAdmin: users.isInstanceAdmin,
      createdAt: users.createdAt,
    });

  return c.json({ user: { ...updated, authMethod: principal.authMethod } });
});

settingsRoutes.patch("/profile/preferences", async (c) => {
  const principal = c.get("principal");
  const body = await c.req.json().catch(() => null);
  const parsed = UpdateUserPreferencesSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid preferences payload", details: parsed.error.flatten() }, 400);
  }

  const [existing] = await db
    .select()
    .from(userPreferences)
    .where(eq(userPreferences.userId, principal.userId))
    .limit(1);

  const merged = UserPreferencesSchema.parse({
    ...(existing?.prefsJson ?? {}),
    ...parsed.data,
  });

  await db
    .insert(userPreferences)
    .values({
      userId: principal.userId,
      prefsJson: merged as unknown as Record<string, unknown>,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: userPreferences.userId,
      set: {
        prefsJson: merged as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      },
    });

  return c.json({ preferences: merged });
});

// =============================================================================
// Workspace Configuration (General, Scanner, Thumbnails, AI BYOK/Ollama, Members)
// =============================================================================

settingsRoutes.post("/settings/workspace/search-index", async (c) => {
  const principal = c.get("principal");
  const { orgId, orgRole } = principal;
  if ((orgRole !== "owner" && orgRole !== "admin") || !hasRequiredScopes(principal, ["write"])) {
    return c.json({ error: "Workspace admin or owner permission required" }, 403);
  }
  const provider = await searchEmbeddingProvider(orgId, await loadSearchSettings(orgId));
  if (!provider) return c.json({ error: "Enable workspace AI and configure Ollama, Gemini, or OpenRouter for search." }, 409);
  try {
    return c.json(await indexSearchFiles(orgId, provider));
  } catch (error) {
    if (!(error instanceof SearchEmbeddingError)) throw error;
    return c.json({ error: error.message }, 502);
  }
});

settingsRoutes.post("/settings/workspace/thumbnail-captions", async (c) => {
  const principal = c.get("principal");
  const { orgId, orgRole } = principal;
  if ((orgRole !== "owner" && orgRole !== "admin") || !hasRequiredScopes(principal, ["write"])) {
    return c.json({ error: "Workspace admin or owner permission required" }, 403);
  }
  const settings = await loadSearchSettings(orgId);
  if (!settings?.aiEnabled || !settings.aiVisionEnabled || !settings.aiVisionModel.trim()) {
    return c.json({ error: "Enable thumbnail captions and set a vision model first." }, 409);
  }
  const provider = WorkspaceCaptionProviderSchema.safeParse(settings.aiVisionProvider);
  const queued = await withOrgTx(orgId, async tx => {
    if (provider.success && (!validWorkspaceCaptionModel(provider.data, settings.aiVisionModel.trim()) ||
      (await readWorkspaceProviderKey(tx, orgId, provider.data)).status !== "available")) return null;
    const { rows } = await tx.execute<{ queued: number }>(
      sql`SELECT enqueue_vision_captions(${orgId}::uuid, NULL, 100) AS queued`,
    );
    return rows[0]!.queued;
  });
  if (queued === null) return c.json({ error: "Save a workspace key and select a valid caption model for the provider." }, 409);
  return c.json({ queued }, 202);
});

settingsRoutes.get("/settings/workspace", async (c) => {
  const { orgId, orgRole } = c.get("principal");

  const [org] = await db
    .select()
    .from(organizations)
    .where(eq(organizations.id, orgId))
    .limit(1);
  if (!org) return c.json({ error: "Workspace not found" }, 404);

  const [row] = await withOrgTx(orgId, (tx) =>
    tx.select().from(workspaceSettings).where(eq(workspaceSettings.orgId, orgId)).limit(1),
  );

  const members = await db
    .select({
      userId: users.id,
      name: users.name,
      email: users.email,
      role: memberships.role,
      joinedAt: memberships.createdAt,
    })
    .from(memberships)
    .innerJoin(users, eq(memberships.userId, users.id))
    .where(eq(memberships.orgId, orgId))
    .orderBy(asc(memberships.createdAt));

  const settings = WorkspaceSettingsSchema.parse(row?.settingsJson ?? {});

  return c.json({
    workspace: org,
    role: orgRole,
    settings: workspaceSettingsForV1(settings),
    aiApiKeyConfigured: Boolean(row?.aiApiKeySecret),
    members,
  });
});

settingsRoutes.patch("/settings/workspace", async (c) => {
  const principal = c.get("principal");
  const { orgId, orgRole } = principal;
  if ((orgRole !== "owner" && orgRole !== "admin") || !hasRequiredScopes(principal, ["write"])) {
    return c.json({ error: "Workspace admin or owner permission required" }, 403);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = UpdateWorkspaceSettingsSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid workspace settings", details: parsed.error.flatten() }, 400);
  }

  const { workspaceName, workspaceSlug, aiApiKey, clearAiApiKey, ...settingsPatch } = parsed.data;

  if (workspaceName !== undefined || workspaceSlug !== undefined) {
    await db
      .update(organizations)
      .set({
        ...(workspaceName !== undefined ? { name: workspaceName } : {}),
        ...(workspaceSlug !== undefined ? { slug: workspaceSlug } : {}),
        updatedAt: new Date(),
      })
      .where(eq(organizations.id, orgId));
  }

  const result = await withOrgTx(orgId, async (tx) => {
    const [existing] = await tx
      .select()
      .from(workspaceSettings)
      .where(eq(workspaceSettings.orgId, orgId))
      .limit(1);

    const merged = WorkspaceSettingsSchema.parse({
      ...(existing?.settingsJson ?? {}),
      ...settingsPatch,
    });

    const nextSecret = clearAiApiKey
      ? null
      : aiApiKey !== undefined && aiApiKey.trim().length > 0
        ? aiApiKey.trim()
        : (existing?.aiApiKeySecret ?? null);

    await tx
      .insert(workspaceSettings)
      .values({
        orgId,
        settingsJson: merged as unknown as Record<string, unknown>,
        aiApiKeySecret: nextSecret,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: workspaceSettings.orgId,
        set: {
          settingsJson: merged as unknown as Record<string, unknown>,
          aiApiKeySecret: nextSecret,
          updatedAt: new Date(),
        },
      });

    return { settings: merged, aiApiKeyConfigured: Boolean(nextSecret) };
  });

  const [org] = await db
    .select()
    .from(organizations)
    .where(eq(organizations.id, orgId))
    .limit(1);

  return c.json({
    workspace: org,
    settings: workspaceSettingsForV1(result.settings),
    aiApiKeyConfigured: result.aiApiKeyConfigured,
  });
});

// =============================================================================
// Connected Integrations (Printbuddy, Enmesh Studio, Spoolman, Webhooks)
// =============================================================================

function sanitizeIntegration(row: typeof integrationConnections.$inferSelect) {
  const { apiKey, pendingHandoffs: _pendingHandoffs, ...restConfig } = (row.configJson ??
    {}) as Record<string, unknown>;
  return {
    id: row.id,
    orgId: row.orgId,
    kind: row.kind,
    name: row.name,
    baseUrl: row.baseUrl,
    enabled: row.enabled,
    apiKeyConfigured: Boolean(apiKey),
    configJson: restConfig,
    createdAt: row.createdAt,
  };
}

settingsRoutes.get("/integrations", async (c) => {
  const { orgId } = c.get("principal");
  const rows = await withOrgTx(orgId, (tx) =>
    tx
      .select()
      .from(integrationConnections)
      .where(eq(integrationConnections.orgId, orgId))
      .orderBy(asc(integrationConnections.createdAt)),
  );
  return c.json({ items: rows.map(sanitizeIntegration) });
});

settingsRoutes.post("/integrations", async (c) => {
  const { orgId } = c.get("principal");
  const body = await c.req.json().catch(() => null);
  const parsed = CreateIntegrationSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid integration payload", details: parsed.error.flatten() }, 400);
  }

  const normalizedUrl = parsed.data.baseUrl.replace(/\/+$/, "");
  const normalizedPublicOrigin = parsed.data.publicOrigin?.trim()
    ? parsed.data.publicOrigin.trim().replace(/\/+$/, "")
    : undefined;
  const configJson: Record<string, unknown> = {
    ...(parsed.data.apiKey ? { apiKey: parsed.data.apiKey } : {}),
    ...(parsed.data.defaultFolderId ? { defaultFolderId: parsed.data.defaultFolderId } : {}),
    ...(normalizedPublicOrigin ? { publicOrigin: normalizedPublicOrigin } : {}),
  };

  const [created] = await withOrgTx(orgId, (tx) =>
    tx
      .insert(integrationConnections)
      .values({
        orgId,
        kind: parsed.data.kind,
        name: parsed.data.name,
        baseUrl: normalizedUrl,
        enabled: parsed.data.enabled,
        configJson,
      })
      .returning(),
  );

  return c.json(sanitizeIntegration(created!), 201);
});

settingsRoutes.patch("/integrations/:id", async (c) => {
  const { orgId } = c.get("principal");
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => null);
  const parsed = UpdateIntegrationSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid integration update", details: parsed.error.flatten() }, 400);
  }

  const updated = await withOrgTx(orgId, async (tx) => {
    const [existing] = await tx
      .select()
      .from(integrationConnections)
      .where(and(eq(integrationConnections.id, id), eq(integrationConnections.orgId, orgId)))
      .limit(1);
    if (!existing) return null;

    const nextConfig: Record<string, unknown> = { ...(existing.configJson ?? {}) };
    if (parsed.data.apiKey !== undefined && parsed.data.apiKey.trim()) {
      nextConfig.apiKey = parsed.data.apiKey.trim();
    }
    if (parsed.data.defaultFolderId !== undefined) {
      nextConfig.defaultFolderId = parsed.data.defaultFolderId;
    }
    if (parsed.data.publicOrigin !== undefined) {
      const trimmedPublic = parsed.data.publicOrigin.trim().replace(/\/+$/, "");
      if (trimmedPublic) {
        nextConfig.publicOrigin = trimmedPublic;
      } else {
        delete nextConfig.publicOrigin;
      }
    }

    const [row] = await tx
      .update(integrationConnections)
      .set({
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
        ...(parsed.data.baseUrl !== undefined
          ? { baseUrl: parsed.data.baseUrl.replace(/\/+$/, "") }
          : {}),
        ...(parsed.data.enabled !== undefined ? { enabled: parsed.data.enabled } : {}),
        configJson: nextConfig,
      })
      .where(and(eq(integrationConnections.id, id), eq(integrationConnections.orgId, orgId)))
      .returning();
    return row ?? null;
  });

  if (!updated) return c.json({ error: "Integration not found" }, 404);
  return c.json(sanitizeIntegration(updated));
});

settingsRoutes.delete("/integrations/:id", async (c) => {
  const { orgId } = c.get("principal");
  const id = c.req.param("id");
  const deleted = await withOrgTx(orgId, (tx) =>
    tx
      .delete(integrationConnections)
      .where(and(eq(integrationConnections.id, id), eq(integrationConnections.orgId, orgId)))
      .returning({ id: integrationConnections.id }),
  );
  if (deleted.length === 0) return c.json({ error: "Integration not found" }, 404);
  return c.json({ deleted: true, id });
});

settingsRoutes.post("/integrations/:id/test", async (c) => {
  const { orgId } = c.get("principal");
  const id = c.req.param("id");
  const [conn] = await withOrgTx(orgId, (tx) =>
    tx
      .select()
      .from(integrationConnections)
      .where(and(eq(integrationConnections.id, id), eq(integrationConnections.orgId, orgId)))
      .limit(1),
  );
  if (!conn) return c.json({ error: "Integration not found" }, 404);

  const probePath =
    conn.kind === "printbuddy"
      ? "/api/v1/health"
      : conn.kind === "spoolman"
        ? "/api/v1/info"
        : "/health";
  const targetUrl = `${conn.baseUrl}${probePath}`;
  const apiKey = typeof conn.configJson?.apiKey === "string" ? conn.configJson.apiKey : undefined;

  const startedAt = Date.now();
  try {
    const res = await fetch(targetUrl, {
      method: "GET",
      redirect: "manual", // Never forward API keys across redirects (architecture.md §6.3)
      signal: AbortSignal.timeout(5000),
      headers: apiKey ? { "X-API-Key": apiKey } : undefined,
    });
    const latencyMs = Date.now() - startedAt;
    return c.json({
      ok: res.ok,
      status: res.status,
      latencyMs,
      probeUrl: targetUrl,
      message: res.ok
        ? `Connected (${res.status} in ${latencyMs} ms)`
        : `Endpoint responded with HTTP ${res.status}`,
    });
  } catch (err) {
    return c.json({
      ok: false,
      status: 0,
      latencyMs: Date.now() - startedAt,
      probeUrl: targetUrl,
      message: (err as Error).message || "Connection failed",
    });
  }
});
