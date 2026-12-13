import { randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { PrinterInputSchema, type PrinterDirectory, type PrinterStatus } from "@enmesh/shared";
import { hasRequiredScopes, requireAuth, type AppVariables, type AuthPrincipal } from "../auth/middleware.js";
import { sealSecret, unsealSecret, workspaceEncryptionKey } from "../auth/workspace-secrets.js";
import { config } from "../config.js";
import { memberships, withOrgTx, workspacePrinters as printers } from "../db/index.js";
import { allowedPrinterOrigins, printerAdapters } from "../integrations/printers.js";

const context = "enmesh.workspace-printers.v1";
const printerId = z.string().uuid();
const summary = { id: printers.id, name: printers.name, kind: printers.kind };

function scope({ orgId, id, kind, origin }: Pick<typeof printers.$inferSelect, "orgId" | "id" | "kind" | "origin">) {
  return JSON.stringify([context, orgId, id, kind, origin]);
}

async function canManage(principal: AuthPrincipal) {
  if (!hasRequiredScopes(principal, ["write"])) return false;
  if (principal.authMethod !== "api_key") return ["owner", "admin"].includes(principal.orgRole);
  // API keys carry a synthetic role. Check the actual membership of the key owner.
  const [member] = await withOrgTx(principal.orgId, tx => tx.select({ role: memberships.role }).from(memberships)
    .where(and(eq(memberships.orgId, principal.orgId), eq(memberships.userId, principal.userId))));
  return member?.role === "owner" || member?.role === "admin";
}

export const printerRoutes = new Hono<{ Variables: AppVariables }>();
printerRoutes.use("*", requireAuth, async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  const principal = c.get("principal");
  if (principal.authMethod === "api_key" && !hasRequiredScopes(principal, ["read", "write"], "any")) {
    return c.json({ error: "Workspace read permission required." }, 403);
  }
  if (c.req.method !== "GET" && !(await canManage(principal))) {
    return c.json({ error: "Workspace admin or owner permission required." }, 403);
  }
  await next();
});

printerRoutes.get("/", async c => {
  const principal = c.get("principal");
  const { orgId } = principal;
  const rows = await withOrgTx(orgId, tx => tx.select({ ...summary, origin: printers.origin }).from(printers)
    .where(eq(printers.orgId, orgId)).orderBy(asc(printers.name)));
  const items = rows.map(({ id, name, kind }) => ({ id, name, kind }));
  const setup = await canManage(principal) ? {
    availableOrigins: allowedPrinterOrigins(orgId).filter(origin => !rows.some(row => row.origin === origin)),
    storageReady: Boolean(workspaceEncryptionKey(config.betterAuthSecret, context)),
  } : undefined;
  return c.json<PrinterDirectory>({ items, setup });
});

printerRoutes.post("/", async c => {
  const { orgId } = c.get("principal");
  if (c.req.header("Content-Type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    return c.json({ error: "Send printer details as JSON." }, 415);
  }
  const input = PrinterInputSchema.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: "Invalid printer details." }, 400);
  const { name, origin, kind, apiKey } = input.data;
  if (!allowedPrinterOrigins(orgId).includes(origin)) {
    return c.json({ error: "Choose an approved printer address." }, 400);
  }
  const row = { id: randomUUID(), orgId, name, kind, origin };
  const key = workspaceEncryptionKey(config.betterAuthSecret, context);
  if (apiKey && !key) return c.json({ error: "Set a private BETTER_AUTH_SECRET before saving a key." }, 409);
  const encryptedKey = apiKey && key ? sealSecret(key, scope(row), apiKey) : null;
  const [created] = await withOrgTx(orgId, tx => tx.insert(printers).values({ ...row, encryptedKey })
    .onConflictDoNothing().returning(summary));
  if (!created) return c.json({ error: "This printer is already connected." }, 409);
  return c.json(created, 201);
});

printerRoutes.delete("/:id", async c => {
  const { orgId } = c.get("principal");
  const id = printerId.safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "Invalid printer ID." }, 400);
  const [removed] = await withOrgTx(orgId, tx => tx.delete(printers)
    .where(and(eq(printers.orgId, orgId), eq(printers.id, id.data))).returning({ id: printers.id }));
  if (!removed) return c.json({ error: "Printer not found." }, 404);
  return c.json(removed);
});

printerRoutes.get("/:id/status", async c => {
  const { orgId } = c.get("principal");
  const id = printerId.safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "Invalid printer ID." }, 400);
  const [row] = await withOrgTx(orgId, tx => tx.select().from(printers)
    .where(and(eq(printers.orgId, orgId), eq(printers.id, id.data))));
  if (!row) return c.json({ error: "Printer not found." }, 404);
  let apiKey: string | undefined;
  if (row.encryptedKey !== null) {
    const key = workspaceEncryptionKey(config.betterAuthSecret, context);
    apiKey = key && unsealSecret(key, scope(row), row.encryptedKey);
    if (!apiKey) return c.json<PrinterStatus>({ state: "key_unreadable" });
  }
  const status = await printerAdapters[row.kind].status({ orgId, origin: row.origin, apiKey });
  return c.json(status);
});
