import { EventEmitter } from "node:events";
import pg from "pg";
import { desc, eq, sql } from "drizzle-orm";
import type { JobLane, LiveEvent } from "@enmesh/shared";
import { config } from "../config.js";
import { db, jobs } from "../db/index.js";

const { Client } = pg;

export interface EnqueueJobOptions {
  orgId: string;
  jobType:
    | "scan_storage_source"
    | "process_geometry"
    | "extract_archive_member"
    | "run_dedup_scan";
  lane?: JobLane;
  priority?: number;
  payload: Record<string, unknown>;
}

const LANE_DEFAULT_PRIORITY: Record<JobLane, number> = {
  interactive: 10,
  ingest: 100,
  analysis: 500,
};

export async function insertJobRow(
  tx: Pick<typeof db, "insert">,
  opts: EnqueueJobOptions,
) {
  const lane = opts.lane ?? "ingest";
  const priority = opts.priority ?? LANE_DEFAULT_PRIORITY[lane];

  const [created] = await tx
    .insert(jobs)
    .values({
      orgId: opts.orgId,
      jobType: opts.jobType,
      lane,
      priority,
      payloadJson: opts.payload,
      status: "queued",
    })
    .returning();

  return created;
}

export async function enqueueJob(opts: EnqueueJobOptions) {
  const created = await insertJobRow(db, opts);

  if (created) {
    await publishLiveEvent({
      type: "job.queued",
      orgId: opts.orgId,
      jobId: created.id,
      message: `Queued ${opts.jobType}`,
      timestamp: new Date().toISOString(),
    });
  }

  return created;
}

export async function listOrgJobs(orgId: string, limit = 50) {
  return db
    .select()
    .from(jobs)
    .where(eq(jobs.orgId, orgId))
    .orderBy(desc(jobs.createdAt))
    .limit(limit);
}

export async function publishLiveEvent(event: LiveEvent): Promise<void> {
  try {
    await db.execute(sql`SELECT pg_notify('enmesh_events', ${JSON.stringify(event)})`);
  } catch (err) {
    console.warn("[events] failed to pg_notify enmesh_events:", err);
  }
}

class LiveEventBus extends EventEmitter {
  private listenerClient: pg.Client | null = null;
  private started = false;

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;

    const connect = async () => {
      try {
        const client = new Client({
          connectionString: config.databaseUrl,
          keepAlive: true,
          keepAliveInitialDelayMillis: 10_000,
        });
        await client.connect();
        await client.query("LISTEN enmesh_events");
        client.on("notification", (msg) => {
          if (msg.channel !== "enmesh_events" || !msg.payload) return;
          try {
            const parsed = JSON.parse(msg.payload) as LiveEvent;
            this.emit(`org:${parsed.orgId}`, parsed);
          } catch {
            // ignore malformed payloads
          }
        });
        client.on("error", (err) => {
          console.warn("[events] pg listener error, will reconnect:", err.message);
          this.listenerClient = null;
          setTimeout(connect, 3000);
        });
        this.listenerClient = client;
      } catch (err) {
        console.warn("[events] unable to start pg LISTEN, retrying in 3s:", (err as Error).message);
        setTimeout(connect, 3000);
      }
    };

    void connect();
  }

  async stop(): Promise<void> {
    if (this.listenerClient) {
      await this.listenerClient.end().catch(() => undefined);
      this.listenerClient = null;
    }
    this.started = false;
  }

  subscribe(orgId: string, handler: (event: LiveEvent) => void): () => void {
    const channel = `org:${orgId}`;
    this.on(channel, handler);
    return () => {
      this.off(channel, handler);
    };
  }
}

export const liveEventBus = new LiveEventBus();
