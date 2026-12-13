import type { APIRoute } from "astro";
import { publicGuides } from "../guides";

export const GET: APIRoute = async ({ site }) => {
  const guides = await publicGuides();
  const links = guides.map(({ id, data }) => {
    const url = new URL(`/${id}/index.md`, site);
    return `- [${data.title}](${url})${data.description ? ": " + data.description : ""}`;
  });
  return new Response([
    "# Enmesh",
    "",
    "> Enmesh is a self-hosted suite for 3D printing. Hub organizes models and print jobs. Capture saves downloads to Hub. Studio lets makers sketch, revise and slice parts without AI.",
    "",
    `[Website](${site}) · [Documentation](${new URL("/docs/", site)})`,
    "",
    "## Guides",
    "",
    ...links,
    "",
    "## Source code",
    "",
    "- [Hub and Capture](https://github.com/enmesh-app/enmesh)",
    "- [Studio](https://github.com/enmesh-app/enmesh-studio)",
    "",
  ].join("\n"), { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
