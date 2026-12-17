import { expect, it } from "vitest";
import { projectKey } from "./guide-source.js";
import { CaptureMetadataSchema, PatreonCaptureStatusQuery, PatreonStatusResults } from "./schemas.js";

it("uses the numeric Patreon post ID across current and legacy links", () => {
  for (const url of [
    "https://www.patreon.com/posts/91234",
    "https://patreon.com/posts/bonus-parts-91234",
    "https://www.patreon.com/maker/posts/bonus-parts-91234",
  ]) expect(projectKey(url)).toBe("patreon:91234");
  for (const url of [
    "https://notpatreon.com/posts/91234",
    "http://www.patreon.com/posts/91234",
    "https://www.patreon.com/posts/91234?token=secret",
    "https://www.patreon.com/posts/91234#attachment",
    "https://www.patreon.com/membership/91234",
  ]) expect(projectKey(url)).toBeUndefined();
});

it("validates post details and bounded account lookups", () => {
  expect(PatreonCaptureStatusQuery.safeParse({ postIds: ["91234"] }).success).toBe(true);
  expect(PatreonCaptureStatusQuery.safeParse({ postIds: Array(101).fill("91234") }).success).toBe(false);
  expect(PatreonStatusResults.safeParse({ items: [{ postId: "91234", id: crypto.randomUUID(), name: "Bonus" }] }).success).toBe(true);
  expect(CaptureMetadataSchema.safeParse({
    name: "Bonus", sourceUrl: "https://www.patreon.com/posts/91234",
    patreonPostDate: "2026-12-14", linkedModelSetId: crypto.randomUUID(),
  }).success).toBe(true);
  expect(CaptureMetadataSchema.safeParse({ name: "Bonus", patreonPostDate: "tomorrow" }).success).toBe(false);
});
