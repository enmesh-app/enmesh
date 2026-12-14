import { decisionModelEnabled, DECISION_MODEL_SOURCE, CreatorPairSchema, type CreatorComparison, type CreatorLink, type CreatorPair } from "@enmesh/shared";
import { and, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { assessCreatorPair } from "../ai/creator-matching.js";
import { TypeSafeApiError } from "../ai/typesafe.js";
import { hasRequiredScopes, type AuthPrincipal, type AppVariables } from "../auth/middleware.js";
import { config } from "../config.js";
import { creatorLinks, creators, withOrgTx, workspaceSettings } from "../db/index.js";

type OrgTx = Parameters<Parameters<typeof withOrgTx>[1]>[0];
const updateLinkSchema = z.object({ pair: CreatorPairSchema, linked: z.boolean() });

export const creatorMatchRoutes = new Hono<{ Variables: AppVariables }>();

export function canLinkCreators(principal: AuthPrincipal) {
  return (principal.orgRole === "owner" || principal.orgRole === "admin") &&
    hasRequiredScopes(principal, ["write", "catalog:write"], "any");
}

export async function creatorMatchingEnabled(tx: OrgTx, orgId: string) {
  if (!config.typesafe.apiKey) return false;
  const [row] = await tx.select({ settings: workspaceSettings.settingsJson })
    .from(workspaceSettings).where(eq(workspaceSettings.orgId, orgId)).for("share");
  return decisionModelEnabled(row?.settings, "aiCreatorMatchingEnabled");
}

async function creatorPair(tx: OrgTx, orgId: string, pair: CreatorPair) {
  const rows = await tx.select({ id: creators.id, name: creators.name, websiteUrl: creators.websiteUrl })
    .from(creators).where(and(eq(creators.orgId, orgId), inArray(creators.id, pair)))
    .orderBy(creators.id).for("share");
  const first = rows.find(row => row.id === pair[0]);
  const second = rows.find(row => row.id === pair[1]);
  return first && second ? [first, second] as const : null;
}

const linkValues = (orgId: string, pair: CreatorPair) => {
  const [firstCreatorId, secondCreatorId] = [...pair].sort() as CreatorPair;
  return { orgId, firstCreatorId, secondCreatorId };
};

creatorMatchRoutes.put("/links", async c => {
  const principal = c.get("principal");
  if (!canLinkCreators(principal)) return c.json({ error: "Workspace admin or owner permission required." }, 403);
  const parsed = updateLinkSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Select two different creators." }, 400);
  const { orgId } = principal;
  const { pair, linked } = parsed.data;
  const values = linkValues(orgId, pair);
  const result = await withOrgTx(orgId, async tx => {
    if (!(await creatorPair(tx, orgId, pair))) return null;
    if (linked) {
      await tx.insert(creatorLinks).values({ ...values, source: "manual" })
        .onConflictDoUpdate({
          target: [creatorLinks.orgId, creatorLinks.firstCreatorId, creatorLinks.secondCreatorId],
          set: { source: "manual" },
        });
    } else {
      await tx.delete(creatorLinks).where(and(eq(creatorLinks.orgId, orgId),
        eq(creatorLinks.firstCreatorId, values.firstCreatorId), eq(creatorLinks.secondCreatorId, values.secondCreatorId)));
    }
    return { linked };
  });
  if (!result) return c.json({ error: "Creator pair not found." }, 404);
  return c.json(result);
});

creatorMatchRoutes.post("/match", async c => {
  const principal = c.get("principal");
  if (!canLinkCreators(principal)) return c.json({ error: "Workspace admin or owner permission required." }, 403);
  const parsed = CreatorPairSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Select two different creators." }, 400);
  const { orgId } = principal;
  const pair = parsed.data;
  const initial = await withOrgTx(orgId, async tx => {
    if (!await creatorMatchingEnabled(tx, orgId)) return "disabled";
    return creatorPair(tx, orgId, pair);
  });
  if (initial === "disabled") return c.json({ error: "Creator matching is off for this workspace." }, 403);
  if (!initial) return c.json({ error: "Creator pair not found." }, 404);
  let result;
  try {
    result = await assessCreatorPair(config.typesafe, initial[0], initial[1]);
  } catch (error) {
    if (!(error instanceof TypeSafeApiError)) throw error;
    return c.json<CreatorComparison>({ pair, sameProfile: false, status: "unavailable" });
  }
  const { score, shouldLink, ...evidence } = result;
  const recommendation = await withOrgTx(orgId, async tx => {
    if (!await creatorMatchingEnabled(tx, orgId)) return null;
    const current = await creatorPair(tx, orgId, pair);
    if (!current?.every((row, i) => row.name === initial[i]!.name && row.websiteUrl === initial[i]!.websiteUrl)) return null;
    if (shouldLink) {
      await tx.insert(creatorLinks).values({ ...linkValues(orgId, pair), source: DECISION_MODEL_SOURCE }).onConflictDoNothing();
      return "linked";
    }
    return score < 0.5 ? "separate" : "manual_review";
  });
  if (!recommendation) return c.json({ error: "The creators or workspace configuration changed. Compare the pair again." }, 409);
  return c.json<CreatorComparison>({ pair, status: "assessed", recommendation, ...evidence });
});

export async function listCreatorLinks(tx: OrgTx, orgId: string): Promise<CreatorLink[]> {
  return tx.select({ firstCreatorId: creatorLinks.firstCreatorId, secondCreatorId: creatorLinks.secondCreatorId, source: creatorLinks.source })
    .from(creatorLinks).where(eq(creatorLinks.orgId, orgId));
}
