import { McpListCatalogEntriesSchema, McpModelDetailsSchema, McpPrintQueueStatusSchema, McpSearchModelsSchema } from "@enmesh/shared";
import { createMcpHandler, hostHeaderValidationResponse, localhostAllowedHostnames, McpServer } from "@modelcontextprotocol/server";
import { Hono } from "hono";
import { hasRequiredScopes, requireApiKey, type AppVariables } from "../auth/middleware.js";
import { config } from "../config.js";
import { listMcpCollections, listMcpCreators, readMcpModelDetails, readMcpPrintQueue, searchMcpCatalog } from "./mcp-catalog.js";

export const mcpRoutes = new Hono<{ Variables: AppVariables }>();

mcpRoutes.use("/", async (c, next) => {
  c.header("Cache-Control", "no-store");
  const hubOrigin = new URL(config.appOrigin);
  const origin = c.req.header("Origin");
  if (origin !== undefined && origin !== hubOrigin.origin && origin !== config.webOrigin) {
    return c.json({ error: "Origin not allowed." }, 403);
  }
  const rejected = hostHeaderValidationResponse(c.req.raw, [hubOrigin.hostname, ...localhostAllowedHostnames()]);
  if (rejected) return rejected;
  return next();
});

mcpRoutes.all("/", requireApiKey, async c => {
  const principal = c.get("principal");
  if (!hasRequiredScopes(principal, ["read"])) return c.json({ error: "The API key requires the read scope." }, 403);
  const requestedOrgId = c.req.header("X-Enmesh-Org-Id") ?? c.req.query("org_id");
  if (requestedOrgId && requestedOrgId !== principal.orgId) return c.json({ error: "Workspace access denied." }, 403);

  const { fetch } = createMcpHandler(() => {
    const server = new McpServer({ name: "enmesh-hub", version: "1.0.0" });
    const annotations = { readOnlyHint: true, openWorldHint: false };
    server.registerTool("search_models", {
      description: "Search visible files or Model Sets in this workspace. File searches accept catalog filters. Model Set searches match words in names and descriptions. Use nextOffset for the next page.",
      inputSchema: McpSearchModelsSchema,
      annotations,
    }, args => readResult(() => searchMcpCatalog(principal.orgId, args)));
    server.registerTool("get_model_details", {
      description: "Read a file or Model Set by ID and kind from search_models. Files include geometry, plate, and rights metadata. For a Model Set, use nextOffset from members to get its next page.",
      inputSchema: McpModelDetailsSchema,
      annotations,
    }, args => readResult(() => readMcpModelDetails(principal.orgId, args)));
    server.registerTool("list_creators", {
      description: "List creators in this workspace. Filter by name with query. Use nextOffset for the next page.",
      inputSchema: McpListCatalogEntriesSchema,
      annotations,
    }, args => readResult(() => listMcpCreators(principal.orgId, args)));
    server.registerTool("list_collections", {
      description: "List manual and smart collections in this workspace. Filter by name with query. Use nextOffset for the next page.",
      inputSchema: McpListCatalogEntriesSchema,
      annotations,
    }, args => readResult(() => listMcpCollections(principal.orgId, args)));
    server.registerTool("get_print_queue_status", {
      description: "Read queue items with status and quantities. An optional status filters the items. Counts cover the whole workspace queue. Use nextOffset for the next page.",
      inputSchema: McpPrintQueueStatusSchema,
      annotations,
    }, args => readResult(() => readMcpPrintQueue(principal.orgId, args)));
    return server;
  }, { maxRequestBodySize: 32 * 1024, maxSubscriptions: 0 });

  return fetch(c.req.raw);
});

async function readResult(read: () => Promise<Record<string, unknown> | null>) {
  try {
    const data = await read();
    if (!data) return { isError: true, content: [{ type: "text" as const, text: "Model not found." }] };
    const text = JSON.stringify(data);
    return { content: [{ type: "text" as const, text }], structuredContent: data };
  } catch {
    return { isError: true, content: [{ type: "text" as const, text: "Could not read workspace data." }] };
  }
}
