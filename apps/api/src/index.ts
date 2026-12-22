import fs from "node:fs/promises";
import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { config } from "./config.js";
import { runMigrations } from "./db/migrate.js";
import { liveEventBus } from "./jobs/queue.js";
import { startWorkspaceCaptionQueue } from "./jobs/workspace-captions.js";
import { startPrinterObservationQueue } from "./jobs/printer-observations.js";
import { startCameraQueue } from "./jobs/workshop-cameras.js";
import { startWorkshopRules } from "./jobs/workshop-events.js";
import { startAlertDeliveryQueue } from "./jobs/alert-delivery.js";

async function main() {
  await fs.mkdir(config.dataDir, { recursive: true });
  await fs.mkdir(config.derivativesDir, { recursive: true });

  try {
    await runMigrations();
  } catch (err) {
    console.warn("[startup] database migration skipped/failed (is Postgres running?):", (err as Error).message);
  }

  await liveEventBus.start();
  startWorkspaceCaptionQueue();
  startPrinterObservationQueue();
  startCameraQueue();
  startAlertDeliveryQueue();
  startWorkshopRules();

  const app = createApp();
  serve(
    {
      fetch: app.fetch,
      port: config.port,
    },
    (info) => {
      console.info(`Enmesh API listening on http://localhost:${info.port}`);
    },
  );
}

main().catch((err) => {
  console.error("[fatal]", err);
  process.exit(1);
});
