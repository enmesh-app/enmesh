import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { hasRequiredScopes, type AppVariables } from "../auth/middleware.js";
import { fileEntries, withOrgTx } from "../db/index.js";
import { createDerivativesDriver } from "../storage/index.js";
import { availableBytes } from "./file-visibility.js";

export const screenshotRoutes = new Hono<{ Variables: AppVariables }>();
const uuid = z.string().uuid();
const filename = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z_[0-9a-f-]{36}\.png$/;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

async function screenshotDirectory(orgId: string, fileId: string) {
  const [file] = await withOrgTx(orgId, (tx) =>
    tx
      .select({ id: fileEntries.id })
      .from(fileEntries)
      .where(and(eq(fileEntries.orgId, orgId), eq(fileEntries.id, fileId), availableBytes())),
  );
  return file ? `derivatives/${orgId}/screenshots/${file.id}` : null;
}

screenshotRoutes.get("/:id/screenshots", async (c) => {
  const { orgId } = c.get("principal");
  const id = c.req.param("id");
  if (!uuid.safeParse(id).success) return c.json({ error: "Invalid file ID." }, 400);
  const directory = await screenshotDirectory(orgId, id);
  if (!directory) return c.json({ error: "File not found." }, 404);
  const items: string[] = [];
  for await (const item of createDerivativesDriver().listObjects(directory)) {
    const name = item.relativePath.slice(directory.length + 1);
    if (filename.test(name)) items.push(name);
  }
  return c.json({ items: items.sort().reverse() });
});

screenshotRoutes.post(
  "/:id/screenshots",
  bodyLimit({
    maxSize: 10 * 1024 * 1024,
    onError: (c) => c.json({ error: "Screenshot exceeds 10 MiB." }, 413),
  }),
  async (c) => {
    const principal = c.get("principal");
    if (!hasRequiredScopes(principal, ["write", "catalog:write"], "any")) {
      return c.json({ error: "Write permission required." }, 403);
    }
    const id = c.req.param("id");
    if (!uuid.safeParse(id).success) return c.json({ error: "Invalid file ID." }, 400);
    const bytes = Buffer.from(await c.req.arrayBuffer());
    if (c.req.header("Content-Type") !== "image/png" || !bytes.subarray(0, 8).equals(pngSignature)) {
      return c.json({ error: "A PNG screenshot is required." }, 415);
    }
    const directory = await screenshotDirectory(principal.orgId, id);
    if (!directory) return c.json({ error: "File not found." }, 404);
    const createdAt = new Date().toISOString();
    const name = `${createdAt.replace(/[:.]/g, "-")}_${randomUUID()}.png`;
    await createDerivativesDriver().writeBytes(`${directory}/${name}`, bytes);
    return c.json({ name, createdAt }, 201);
  },
);

screenshotRoutes.get("/:id/screenshots/:name", async (c) => {
  const { orgId } = c.get("principal");
  const { id, name } = c.req.param();
  if (!uuid.safeParse(id).success || !filename.test(name))
    return c.json({ error: "Invalid screenshot." }, 400);
  const directory = await screenshotDirectory(orgId, id);
  if (!directory) return c.json({ error: "File not found." }, 404);
  try {
    const bytes = await createDerivativesDriver().readBytes(`${directory}/${name}`);
    return new Response(new Uint8Array(bytes), {
      headers: {
        "Content-Type": "image/png",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private",
        "Content-Disposition": `inline; filename="${name}"`,
      },
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    return c.json({ error: "Screenshot not found." }, 404);
  }
});
