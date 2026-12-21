import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NAS_SYNC_PATH } from "@enmesh/shared";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { serveStatic } from "@hono/node-server/serve-static";
import { auth } from "./auth/better-auth.js";
import { config } from "./config.js";
import { pool } from "./db/index.js";
import { captureRoutes } from "./routes/captures.js";
import { catalogRoutes } from "./routes/catalog.js";
import { duplicateRoutes } from "./routes/duplicates.js";
import { filePublicDownloadRoutes, fileRoutes } from "./routes/files.js";
import { ingestRoutes } from "./routes/ingest.js";
import { manyfoldRoutes } from "./routes/manyfold.js";
import { mcpRoutes } from "./routes/mcp.js";
import { modelSetRoutes } from "./routes/model-sets.js";
import { nasRoutes } from "./routes/nas-sync.js";
import { orgRoutes } from "./routes/orgs.js";
import { printerRoutes } from "./routes/printers.js";
import { printventoryRoutes } from "./routes/printventory.js";
import { printHistoryRoutes } from "./routes/print-history.js";
import { journal } from "./routes/run-journal.js";
import { settingsRoutes } from "./routes/settings.js";
import { setupRoutes } from "./routes/setup.js";
import { storageRoutes } from "./routes/storage.js";
import { hardwareRoutes } from "./routes/hardware.js";
import { relinkRoutes } from "./routes/relink.js";
import { plateRoutes } from "./routes/plate-plans.js";
import { ruleRoutes } from "./routes/workshop-rules.js";
import { transferRoutes } from "./routes/workshop-transfer.js";
import { workshopEvents } from "./routes/workshop-events.js";
import { workshopRoutes } from "./routes/workshop.js";
import { workshopMonitor } from "./routes/workshop-monitor.js";
import { cameraRoutes } from "./routes/workshop-cameras.js";
import { deliveryRoutes } from "./routes/alert-delivery.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function createApp(): Hono {
  const app = new Hono();

  app.use("*", logger());
  app.use(
    "/api/*",
    cors({
      origin: [config.webOrigin, config.appOrigin],
      credentials: true,
      allowHeaders: [
        "Content-Type",
        "Authorization",
        "X-API-Key",
        "X-Enmesh-Org-Id",
        "Idempotency-Key",
        "Tus-Resumable",
        "Upload-Length",
        "Upload-Offset",
        "Upload-Metadata",
      ],
      exposeHeaders: ["Location", "Tus-Resumable", "Upload-Offset", "Upload-Length"],
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"],
    }),
  );

  // Better Auth routes (/api/auth/*)
  app.on(["GET", "POST"], "/api/auth/*", (c) => auth.handler(c.req.raw));

  // Public health endpoint (compatible with Docker healthcheck & Printbuddy contract)
  app.get("/api/v1/health", async (c) => {
    let dbOk = false;
    try {
      await pool.query("SELECT 1");
      dbOk = true;
    } catch {
      dbOk = false;
    }
    return c.json(
      {
        status: dbOk ? "ok" : "degraded",
        service: "enmesh-api",
        version: "0.1.0",
        database: dbOk ? "connected" : "disconnected",
      },
      dbOk ? 200 : 503,
    );
  });

  // First-run Instance Admin Setup Wizard
  app.route("/api/v1/setup", setupRoutes);

  // Public signed single-use slicer download route (must be mounted before /api/v1 wildcard requireAuth)
  app.route("/api/v1/files", filePublicDownloadRoutes);

  // Authenticated tenant-scoped API routes
  app.route(NAS_SYNC_PATH, nasRoutes);
  app.route("/api/v1/mcp", mcpRoutes);
  app.route("/api/v1", orgRoutes);
  app.route("/api/v1/workshop-events", workshopEvents);
  app.route("/api/v1/workshop-rules", ruleRoutes);
  app.route("/api/v1/workshop-transfer", transferRoutes);
  app.route("/api/v1", settingsRoutes);
  app.route("/api/v1/storage-sources", storageRoutes);
  app.route("/api/v1/hardware", hardwareRoutes);
  app.route("/api/v1/relinks", relinkRoutes);
  app.route("/api/v1/storage", captureRoutes);
  app.route("/api/v1/files", fileRoutes);
  app.route("/api/v1/duplicates", duplicateRoutes);
  app.route("/api/v1/ingest", ingestRoutes);
  app.route("/api/v1/model-sets", modelSetRoutes);
  // Printbuddy -> Enmesh Library browse & print-history callback alias (architecture.md §6.4)
  app.route("/api/v1/models", modelSetRoutes);
  app.route("/api/v1", catalogRoutes);
  app.route("/api/v1/plate-plans", plateRoutes);
  app.route("/api/v1", workshopRoutes);
  app.route("/api/v1/workshop", workshopMonitor);
  app.route("/api/v1/workshop-cameras", cameraRoutes);
  app.route("/api/v1/alert-delivery", deliveryRoutes);
  app.route("/api/v1/printers", printerRoutes);
  app.route("/api/v1/printventory", printventoryRoutes);
  app.route("/api/v1/print-runs", printHistoryRoutes);
  app.route("/api/v1/run-journal", journal);

  // Manyfold v0 compatibility shim (/upload, /upload/:id, /models/:id)
  app.route("/", manyfoldRoutes);

  // Self-hosted 3-container mode: serve compiled Vite React SPA from apps/web/dist
  if (config.serveWebDist) {
    const webDistDir = path.resolve(__dirname, "../../web/dist");
    if (fs.existsSync(webDistDir)) {
      app.use("/*", serveStatic({ root: path.relative(process.cwd(), webDistDir) }));
      app.get("*", (c) => {
        const indexHtml = fs.readFileSync(path.join(webDistDir, "index.html"), "utf8");
        return c.html(indexHtml);
      });
    }
  }

  return app;
}
