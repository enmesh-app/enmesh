import { getCollection } from "astro:content";

// Index the public Markdown guides only, including the synced Studio guides.
export async function publicGuides() {
  const guides = await getCollection("docs", ({ id, data, filePath }) =>
    (id === "docs" || id.startsWith("docs/")) &&
    !data.draft && filePath?.endsWith(".md") === true
  );
  return guides.sort((a, b) => a.id.localeCompare(b.id, "en"));
}
