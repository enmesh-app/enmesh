import { randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { PrinterInputSchema, type PrinterDirectory, type PrinterStatus } from "@enmesh/shared";
import { hasRequiredScopes, requireAuth, type AppVariables, type AuthPrincipal } from "../auth/middleware.js";
import { sealSecret, unsealSecret, workspaceEncryptionKey } from "../auth/workspace-secrets.js";
import { config } from "../config.js";
import { memberships, withOrgTx, workspacePrinters as printers } from "../db/index.js";
import { approvedBambu } from "../integrations/lan.js";
import { applySpools, readSpools } from "../integrations/spoolman.js";
import { printerAdapters, allowedPrinterOrigins } from "../integrations/printers.js";

const context = "enmesh.workspace-printers.v1";
const printerId = z.string().uuid();
const summary = { id: printers.id, name: printers.name, kind: printers.kind };

type Connection = typeof printers.$inferSelect;

function scope({ orgId, id, kind, origin, username, serial }: Omit<Connection, "encryptedKey" | "syncRevision">) {
  const base = [context, orgId, id, kind, origin];
  // Keep the original Moonraker credential scope.
  return JSON.stringify(kind === "moonraker" ? base : [...base, username, serial]);
}

function savedKey(row: Connection) {
  if (row.encryptedKey === null) return undefined;
  const key = workspaceEncryptionKey(config.betterAuthSecret, context);
  return key && unsealSecret(key, scope(row), row.encryptedKey);
}

function approved(orgId: string, kind: Connection["kind"]) {
  return kind === "bambu" ? [...approvedBambu(orgId).keys()] : allowedPrinterOrigins(orgId, kind === "spoolman");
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
  if (c.req.method === "POST" && c.req.header("Content-Type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    return c.json({ error: "Send connection details as JSON." }, 415);
  }
  await next();
});

printerRoutes.get("/", async c => {
  const principal = c.get("principal");
  const { orgId } = principal;
  const rows = await withOrgTx(orgId, tx => tx.select({ ...summary, origin: printers.origin }).from(printers)
    .where(eq(printers.orgId, orgId)).orderBy(asc(printers.name)));
  const items = rows.map(({ id, name, kind }) => ({ id, name, kind }));
  const unused = (kind: Connection["kind"]) => approved(orgId, kind).filter(origin => !rows.some(row => row.origin === origin));
  const setup = await canManage(principal) ? {
    availableOrigins: unused("moonraker"),
    bambuOrigins: unused("bambu"),
    spoolmanOrigins: unused("spoolman"),
    storageReady: Boolean(workspaceEncryptionKey(config.betterAuthSecret, context)),
  } : undefined;
  return c.json<PrinterDirectory>({ items, setup });
});

printerRoutes.post("/", async c => {
  const { orgId } = c.get("principal");
  const input = PrinterInputSchema.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: "Invalid printer details." }, 400);
  const { name, origin, kind, apiKey } = input.data;
  if (!approved(orgId, kind).includes(origin)) {
    return c.json({ error: "Choose an approved printer address." }, 400);
  }
  const row = { id: randomUUID(), orgId, name, kind, origin, username: input.data.username ?? null, serial: input.data.serial ?? null };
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
  if (row.kind === "spoolman") return c.json({ error: "This connection supplies inventory." }, 400);
  const apiKey = savedKey(row);
  if (row.encryptedKey !== null && !apiKey) return c.json<PrinterStatus>({ state: "key_unreadable" });
  const status = await printerAdapters[row.kind].status({
    orgId, origin: row.origin, apiKey, username: row.username ?? undefined, serial: row.serial ?? undefined,
  });
  return c.json(status);
});

printerRoutes.post("/:id/sync", async c => {
  const { orgId } = c.get("principal");
  const id = printerId.safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "Invalid connection ID." }, 400);
  const [row] = await withOrgTx(orgId, tx => tx.select().from(printers).where(and(
    eq(printers.orgId, orgId), eq(printers.id, id.data), eq(printers.kind, "spoolman"),
  )));
  if (!row) return c.json({ error: "Spoolman connection not found." }, 404);
  const apiKey = savedKey(row);
  if (row.encryptedKey !== null && !apiKey) return c.json({ error: "Cannot read the saved key." }, 409);
  const result = await readSpools({ orgId, origin: row.origin, apiKey });
  if (result.error) {
    const message = result.error === "unauthorized" ? "Spoolman rejected the key." :
      result.error === "blocked" ? "The server blocked the Spoolman address." : "Cannot read the complete Spoolman inventory.";
    return c.json({ error: message + " The library is unchanged." }, 502);
  }
  const applied = await applySpools(row, result.spools);
  if (!applied) return c.json({ error: "The connection changed during sync. Reload the library and try again." }, 409);
  return c.json(applied);
});
