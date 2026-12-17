import React from "react";
import { createRoot } from "react-dom/client";
import "../src/index.css";
import { ModelSetSources, modelSetLink } from "../src/components/ModelSetSources.js";
import type { ModelSetDto } from "../src/lib/api.js";

const post = {
  id: "a8e4e808-41b3-47db-8571-23a9dca0230d", name: "Extra nozzle",
  sourceUrl: "https://www.patreon.com/posts/123456789", patreonPostDate: "2026-12-04",
  linkedModelSet: { id: "cd83811b-90ec-4f35-9147-05df3f4c365e", name: "Base model" },
  linkedPatreonBonuses: [], licenseSpdx: "UNKNOWN", description: null,
  creatorId: null, creatorName: "Example Creator", coverThumbnailKey: null,
  usageRights: "unverified", rightsHolder: "Example Creator", licenseGrantUrl: null,
  licenseExpiresAt: null, commercialPrintsAllowed: null, attributionRequired: false,
  notes: null, itemCount: 2, tags: [], updatedAt: "2026-12-04T00:00:00Z",
} satisfies ModelSetDto;
const orgId = "0c3f258a-91d7-43cd-b575-c18dbdd7423f";

createRoot(document.getElementById("root")!).render(<main className="max-w-xl p-4 mx-auto">
  <article className="rounded-xl border border-border bg-card p-4 flex flex-col gap-2.5">
    <h1><a href={modelSetLink(post.id, orgId)}>{post.name}</a></h1>
    <ModelSetSources modelSet={post} orgId={orgId} />
  </article>
</main>);
