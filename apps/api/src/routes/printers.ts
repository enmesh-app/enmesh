import { randomUUID } from "node:crypto";
import { and, asc, eq, isNotNull } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { isInventoryKind, type InventoryKind, DispatchPrintSchema, ResolveDispatchSchema, PrinterInputSchema, type PrinterDirectory, type PrinterStatus } from "@enmesh/shared";
import { hasRequiredScopes, requireAuth, type AppVariables, type AuthPrincipal } from "../auth/middleware.js";
import { sealSecret, unsealSecret, workspaceEncryptionKey } from "../auth/workspace-secrets.js";
import { config } from "../config.js";
import { memberships, printQueueItems, withOrgTx, workspacePrinters as printers } from "../db/index.js";
import { dispatchPrint, resolveDispatch } from "./dispatch.js";
import { approvedBambu, dispatchAllowed } from "../integrations/lan.js";
import { applySpools, readSpools } from "../integrations/spoolman.js";
import { printerAdapters, allowedPrinterOrigins } from "../integrations/printers.js";

const context = "enmesh.workspace-printers.v1";
const printerId = z.string().uuid();
const summary = { id: printers.id, name: printers.name, kind: printers.kind };

type Connection = typeof printers.$inferSelect;

function scope({ orgId, id, kind, origin, username, serial }: Pick<Connection, "orgId" | "id" | "kind" | "origin" | "username" | "serial">) {
  const base = [context, orgId, id, kind, origin];
  // Keep the original Moonraker credential scope.
  return JSON.stringify(kind === "moonraker" ? base : [...base, username, serial]);
}

export function savedKey(row: Pick<Connection, "orgId" | "id" | "kind" | "origin" | "username" | "serial" | "encryptedKey">) {
  if (row.encryptedKey === null) return undefined;
  const key = workspaceEncryptionKey(config.betterAuthSecret, context);
  return key && unsealSecret(key, scope(row), row.encryptedKey);
}

function approved(orgId: string, kind: Connection["kind"]) {
  return kind === "bambu" ? [...approvedBambu(orgId).keys()] : allowedPrinterOrigins(orgId, isInventoryKind(kind));
}

export async function canManage(principal: AuthPrincipal) {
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
  const rows = await withOrgTx(orgId, tx => tx.select({ ...summary, origin: printers.origin, lastSyncedAt: printers.lastSyncedAt }).from(printers)
    .where(eq(printers.orgId, orgId)).orderBy(asc(printers.name)));
  const manage = await canManage(principal);
  const interactive = manage && principal.authMethod !== "api_key";
  const items = rows.map(({ id, name, kind, origin, lastSyncedAt }) => {
    if (isInventoryKind(kind)) return { id, name, kind, lastSyncedAt: lastSyncedAt?.toISOString() ?? null };
    return {
      id, name, kind,
      dispatchOrigin: interactive && printerAdapters[kind].dispatch && dispatchAllowed(orgId, origin)
        ? origin : undefined,
    };
  });
  const unused = (kind: Connection["kind"]) => approved(orgId, kind).filter(origin => !rows.some(row => row.origin === origin));
  const setup = manage ? {
    canResolveDispatch: interactive,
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
    return c.json({ error: isInventoryKind(kind) ? "Choose an approved inventory address." : "Choose an approved printer address." }, 400);
  }
  const row = { id: randomUUID(), orgId, name, kind, origin, username: input.data.username ?? null, serial: input.data.serial ?? null };
  const key = workspaceEncryptionKey(config.betterAuthSecret, context);
  if (apiKey && !key) return c.json({ error: "Set a private BETTER_AUTH_SECRET before saving a key." }, 409);
  const encryptedKey = apiKey && key ? sealSecret(key, scope(row), apiKey) : null;
  const [created] = await withOrgTx(orgId, tx => tx.insert(printers).values({ ...row, encryptedKey })
    .onConflictDoNothing().returning(summary));
  if (!created) return c.json({ error: "This address is already connected." }, 409);
  return c.json(created, 201);
});

printerRoutes.delete("/:id", async c => {
  const { orgId } = c.get("principal");
  const id = printerId.safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "Invalid printer ID." }, 400);
  const removed = await withOrgTx(orgId, async tx => {
    const where = and(eq(printers.orgId, orgId), eq(printers.id, id.data));
    const [existing] = await tx.select({ id: printers.id }).from(printers).where(where).for("update");
    if (!existing) return;
    const [active] = await tx.select({ id: printQueueItems.id }).from(printQueueItems).where(and(
      eq(printQueueItems.orgId, orgId), eq(printQueueItems.dispatchPrinterId, id.data), isNotNull(printQueueItems.dispatchState),
    ));
    if (active) return "active";
    await tx.delete(printers).where(where);
    return existing;
  });
  if (removed === "active") return c.json({ error: "Resolve or finish the current print before disconnecting." }, 409);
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
  if (isInventoryKind(row.kind)) return c.json({ error: "This connection supplies inventory." }, 400);
  const apiKey = savedKey(row);
  if (row.encryptedKey !== null && !apiKey) return c.json<PrinterStatus>({ state: "key_unreadable" });
  const status = await printerAdapters[row.kind].status({
    orgId, origin: row.origin, apiKey, username: row.username ?? undefined, serial: row.serial ?? undefined,
  });
  return c.json(status);
});

function inventoryError(kind: InventoryKind, error: string) {
  const provider = kind === "filaman" ? "FilaMan" : "Spoolman";
  if (error === "blocked") return `The server blocked the ${provider} address.`;
  if (error === "unauthorized") return kind === "filaman"
    ? "FilaMan denied access. Allow the Hub server in the Spoolman API plugin’s IP filter."
    : "Spoolman rejected the key.";
  if (kind === "filaman" && error === "unavailable") {
    return "FilaMan did not return inventory. Check the address and enable the Spoolman API plugin.";
  }
  return `Cannot read the complete ${provider} inventory.`;
}

// A connection test uses the same read-only endpoint as sync and never saves a snapshot.
printerRoutes.post("/test-filaman", async c => {
  const { orgId } = c.get("principal");
  const input = z.strictObject({ origin: z.string().max(300) }).safeParse(await c.req.json().catch(() => null));
  if (!input.success || !approved(orgId, "filaman").includes(input.data.origin)) {
    return c.json({ error: "Choose an approved FilaMan address." }, 400);
  }
  const result = await readSpools({ orgId, origin: input.data.origin }, "filaman");
  if (result.error) return c.json({ error: inventoryError("filaman", result.error) }, 502);
  return c.json({ active: result.spools.length });
});

printerRoutes.post("/:id/sync", async c => {
  const { orgId } = c.get("principal");
  const id = printerId.safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "Invalid connection ID." }, 400);
  const [row] = await withOrgTx(orgId, tx => tx.select().from(printers).where(and(
    eq(printers.orgId, orgId), eq(printers.id, id.data),
  )));
  if (!row || !isInventoryKind(row.kind)) return c.json({ error: "Inventory connection not found." }, 404);
  const apiKey = savedKey(row);
  if (row.encryptedKey !== null && !apiKey) return c.json({ error: "Cannot read the saved key." }, 409);
  const result = await readSpools({ orgId, origin: row.origin, apiKey }, row.kind);
  if (result.error) {
    const message = inventoryError(row.kind, result.error);
    return c.json({ error: message + " The library is unchanged." }, 502);
  }
  const applied = await applySpools(row, result.spools);
  if (!applied) return c.json({ error: "The connection changed during sync. Reload the library and try again." }, 409);
  return c.json(applied);
});

printerRoutes.post("/:id/dispatch", async c => {
  const { orgId, authMethod } = c.get("principal");
  if (authMethod === "api_key") return c.json({ error: "Sign in to start a print." }, 403);
  const id = printerId.safeParse(c.req.param("id"));
  const input = DispatchPrintSchema.safeParse(await c.req.json().catch(() => null));
  if (!id.success || !input.success) return c.json({ error: "Confirm the printer and queued file." }, 400);
  const [printer] = await withOrgTx(orgId, tx => tx.select().from(printers)
    .where(and(eq(printers.orgId, orgId), eq(printers.id, id.data))));
  if (!printer) return c.json({ error: "Printer not found." }, 404);
  const key = savedKey(printer);
  if (printer.encryptedKey !== null && !key) return c.json({ error: "Cannot read the saved key." }, 409);
  const result = await dispatchPrint(printer, key, input.data);
  if ("error" in result) return c.json({ error: result.error }, result.code);
  return c.json(result);
});

printerRoutes.post("/dispatch/:itemId/resolve", async c => {
  const { orgId, authMethod } = c.get("principal");
  if (authMethod === "api_key") return c.json({ error: "Sign in to resolve a print." }, 403);
  const id = z.string().uuid().safeParse(c.req.param("itemId"));
  const input = ResolveDispatchSchema.safeParse(await c.req.json().catch(() => null));
  if (!id.success || !input.success) return c.json({ error: "Choose the observed print outcome." }, 400);
  const updated = await resolveDispatch(orgId, id.data, input.data);
  return updated ? c.json(updated) : c.json({ error: "This request is still active or has changed." }, 409);
});
