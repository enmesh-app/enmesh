import { Hono } from "hono";
import { count, eq } from "drizzle-orm";
import { SetupInitRequestSchema } from "@enmesh/shared";
import { auth } from "../auth/better-auth.js";
import { config } from "../config.js";
import { db, memberships, organizations, storageSources, users, withOrgTx } from "../db/index.js";
import { enqueueJob } from "../jobs/queue.js";
import { isAllowedLocalLibraryRoot } from "../storage/index.js";

export const setupRoutes = new Hono();

setupRoutes.get("/status", async (c) => {
  const [row] = await db.select({ total: count() }).from(users);
  const initialized = (row?.total ?? 0) > 0;
  return c.json({
    initialized,
    trustedProxyHeaders: config.trustedProxyHeaders,
    allowedLibraryRoots: config.allowedLibraryRoots,
    companionUrls: config.companionUrls,
  });
});

setupRoutes.post("/init", async (c) => {
  const [existing] = await db.select({ total: count() }).from(users);
  if ((existing?.total ?? 0) > 0) {
    return c.json({ error: "Instance is already initialized" }, 409);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = SetupInitRequestSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid setup payload", details: parsed.error.flatten() }, 400);
  }

  const { adminName, adminEmail, adminPassword, organizationName, nasLibraryPath } = parsed.data;

  if (nasLibraryPath && !isAllowedLocalLibraryRoot(nasLibraryPath)) {
    return c.json(
      {
        error: `NAS library path must reside within allowed ENMESH_LIBRARY_ROOTS (${config.allowedLibraryRoots.join(", ")})`,
      },
      400,
    );
  }

  // Create user via Better Auth so password hashing & session cookies stay 100% standard
  const signUpResponse = await auth.api.signUpEmail({
    body: {
      name: adminName,
      email: adminEmail,
      password: adminPassword,
    },
    asResponse: true,
  });

  if (!signUpResponse.ok) {
    const errText = await signUpResponse.text();
    return c.json({ error: "Failed to create admin account", details: errText }, 400);
  }

  const signUpPayload = (await signUpResponse.json()) as { user?: { id: string; email: string } };
  const userId = signUpPayload.user?.id;
  if (!userId) {
    return c.json({ error: "Better Auth did not return created user" }, 500);
  }

  await db.update(users).set({ isInstanceAdmin: true, emailVerified: true }).where(eq(users.id, userId));

  const slug =
    organizationName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "workshop";

  const [org] = await db
    .insert(organizations)
    .values({
      name: organizationName,
      slug,
      isPersonal: true,
    })
    .returning();

  const { inboxSource, nasSource } = await withOrgTx(org!.id, async (tx) => {
    await tx.insert(memberships).values({
      orgId: org!.id,
      userId,
      role: "owner",
    });

    // Always create default writable Managed Inbox for uploads & browser capture
    const [createdInbox] = await tx
      .insert(storageSources)
      .values({
        orgId: org!.id,
        name: "Managed Inbox",
        kind: "local_rw",
        isManagedInbox: true,
        configJson: { rootPath: config.dataDir },
      })
      .returning();

    let createdNasRow = null;
    if (nasLibraryPath) {
      const [createdNas] = await tx
        .insert(storageSources)
        .values({
          orgId: org!.id,
          name: "Local / NAS Library",
          kind: "local_ro",
          isManagedInbox: false,
          configJson: { rootPath: nasLibraryPath },
        })
        .returning();
      createdNasRow = createdNas ?? null;
    }

    return { inboxSource: createdInbox!, nasSource: createdNasRow };
  });

  if (nasSource) {
    await enqueueJob({
      orgId: org!.id,
      jobType: "scan_storage_source",
      lane: "ingest",
      payload: { storageSourceId: nasSource.id },
    });
  }

  // Forward Better Auth session Set-Cookie header so the new admin is signed in immediately
  const setCookie = signUpResponse.headers.get("set-cookie");
  if (setCookie) {
    c.header("set-cookie", setCookie);
  }

  return c.json(
    {
      initialized: true,
      user: { id: userId, email: adminEmail, name: adminName, isInstanceAdmin: true },
      organization: org,
      storageSources: [inboxSource, nasSource].filter(Boolean),
    },
    201,
  );
});
