import { WorkspaceKeyProviderSchema, WorkspaceProviderKeySchema, type WorkspaceProviderKeyStatus, type WorkspaceProviderKeyTest } from "@enmesh/shared";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { providerKeyEncryptionKey, sealProviderKey, testWorkspaceProviderKey, unsealProviderKey } from "../ai/workspace-provider-keys.js";
import { hasRequiredScopes, type AppVariables } from "../auth/middleware.js";
import { config } from "../config.js";
import { withOrgTx, workspaceProviderKeys } from "../db/index.js";

export const workspaceProviderKeyRoutes = new Hono<{ Variables: AppVariables }>();

workspaceProviderKeyRoutes.use("*", async (c, next) => {
  const principal = c.get("principal");
  if ((principal.orgRole !== "owner" && principal.orgRole !== "admin") || !hasRequiredScopes(principal, ["write"])) {
    return c.json({ error: "Workspace admin or owner permission required." }, 403);
  }
  c.header("Cache-Control", "no-store");
  return next();
});

workspaceProviderKeyRoutes.get("/", async c => {
  const { orgId } = c.get("principal");
  const rows = await withOrgTx(orgId, tx => tx.select({ provider: workspaceProviderKeys.provider })
    .from(workspaceProviderKeys).where(eq(workspaceProviderKeys.orgId, orgId)).orderBy(workspaceProviderKeys.provider));
  return c.json<WorkspaceProviderKeyStatus>({
    storageReady: Boolean(providerKeyEncryptionKey(config.betterAuthSecret)),
    configured: rows.map(row => row.provider),
  });
});

workspaceProviderKeyRoutes.put("/:provider", async c => {
  const { orgId } = c.get("principal");
  const parsed = WorkspaceKeyProviderSchema.safeParse(c.req.param("provider"));
  if (!parsed.success) return c.json({ error: "Provider not supported." }, 404);
  const input = WorkspaceProviderKeySchema.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: "Enter a valid API key." }, 400);
  const key = providerKeyEncryptionKey(config.betterAuthSecret);
  if (!key) return c.json({ error: "Set a private BETTER_AUTH_SECRET on the Hub server before saving provider keys." }, 409);
  const provider = parsed.data;
  const encryptedKey = sealProviderKey(key, orgId, provider, input.data.apiKey);
  await withOrgTx(orgId, tx => tx.insert(workspaceProviderKeys).values({ orgId, provider, encryptedKey }).onConflictDoUpdate({
    target: [workspaceProviderKeys.orgId, workspaceProviderKeys.provider],
    set: { encryptedKey },
  }));
  return c.json({ configured: true });
});

workspaceProviderKeyRoutes.delete("/:provider", async c => {
  const { orgId } = c.get("principal");
  const parsed = WorkspaceKeyProviderSchema.safeParse(c.req.param("provider"));
  if (!parsed.success) return c.json({ error: "Provider not supported." }, 404);
  await withOrgTx(orgId, tx => tx.delete(workspaceProviderKeys).where(and(
    eq(workspaceProviderKeys.orgId, orgId), eq(workspaceProviderKeys.provider, parsed.data),
  )));
  return c.json({ configured: false });
});

workspaceProviderKeyRoutes.post("/:provider/test", async c => {
  const { orgId } = c.get("principal");
  const parsed = WorkspaceKeyProviderSchema.safeParse(c.req.param("provider"));
  if (!parsed.success) return c.json({ error: "Provider not supported." }, 404);
  const provider = parsed.data;
  const [row] = await withOrgTx(orgId, tx => tx.select({ encryptedKey: workspaceProviderKeys.encryptedKey })
    .from(workspaceProviderKeys).where(and(eq(workspaceProviderKeys.orgId, orgId), eq(workspaceProviderKeys.provider, provider))));
  if (!row) return c.json<WorkspaceProviderKeyTest>({ status: "missing" });
  const key = providerKeyEncryptionKey(config.betterAuthSecret);
  const apiKey = key && unsealProviderKey(key, orgId, provider, row.encryptedKey);
  if (!apiKey) return c.json<WorkspaceProviderKeyTest>({ status: "unreadable" });
  return c.json(await testWorkspaceProviderKey(provider, apiKey));
});
