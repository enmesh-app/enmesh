import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ModelSetDto } from "../lib/api.js";
import { ModelSetSources, modelSetLink } from "./ModelSetSources.js";

const post = {
  id: "a8e4e808-41b3-47db-8571-23a9dca0230d",
  name: "Extra nozzle",
  sourceUrl: "https://www.patreon.com/posts/123456789",
  patreonPostDate: "2026-12-04",
  linkedModelSet: { id: "cd83811b-90ec-4f35-9147-05df3f4c365e", name: "Base model" },
  linkedPatreonBonuses: [],
  licenseSpdx: "UNKNOWN",
  description: null, creatorId: null, creatorName: null, coverThumbnailKey: null,
  usageRights: "unverified", rightsHolder: null, licenseGrantUrl: null,
  licenseExpiresAt: null, commercialPrintsAllowed: null, attributionRequired: false,
  notes: null, itemCount: 2, tags: [], updatedAt: "2026-12-04T00:00:00Z",
} satisfies ModelSetDto;
const orgId = "0c3f258a-91d7-43cd-b575-c18dbdd7423f";

describe("Model Set source links", () => {
  it("links a Patreon bonus to its source and saved release", () => {
    render(<ModelSetSources modelSet={post} orgId={orgId} />);
    expect(screen.getByText(/2026-12-04/)).toBeInTheDocument();
    expect(screen.getByText("UNKNOWN")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open source" })).toHaveAttribute("href", post.sourceUrl);
    expect(screen.getByRole("link", { name: "Base model" })).toHaveAttribute("href",
      modelSetLink(post.linkedModelSet!.id, orgId));
  });

  it("shows linked bonuses from the saved release", () => {
    render(<ModelSetSources modelSet={{ ...post, sourceUrl: null, linkedModelSet: null,
      linkedPatreonBonuses: [{ id: post.id, name: "Extra nozzle" }] }} orgId={orgId} />);
    expect(screen.getByRole("link", { name: "Extra nozzle" })).toHaveAttribute("href", modelSetLink(post.id, orgId));
  });

  it("never renders a script URL as a source link", () => {
    render(<ModelSetSources modelSet={{ ...post, sourceUrl: "javascript:alert(1)" }} orgId={orgId} />);
    expect(screen.queryByRole("link", { name: "Open source" })).not.toBeInTheDocument();
  });
});
