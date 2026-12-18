import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  site: "https://enmesh.app",
  trailingSlash: "ignore",
  integrations: [
    starlight({
      title: "Enmesh",
      description:
        "Collect models, design parts, and manage your 3D print queue with Enmesh Hub, Capture, and Studio.",
      favicon: "/favicon.svg",
      logo: {
        src: "./public/favicon.svg",
        alt: "Enmesh",
      },
      social: [
        { icon: "github", label: "GitHub", href: "https://github.com/enmesh-app/enmesh" },
      ],
      editLink: {
        baseUrl: "https://github.com/enmesh-app/enmesh/edit/main/apps/site/",
      },
      components: { Footer: "./src/components/DocsFooter.astro" },
      customCss: ["./src/styles/starlight-custom.css"],
      sidebar: [
        {
          label: "Start Here",
          items: [
            { label: "Introduction", slug: "docs" },
            { label: "The Enmesh Suite", slug: "docs/suite" },
            { label: "Public Roadmap", slug: "docs/roadmap" },
          ],
        },
        {
          label: "Enmesh Hub",
          items: [
            { label: "Quick Start (Docker)", slug: "docs/getting-started" },
            { label: "Local Development", slug: "docs/local-development" },
            { label: "System Architecture", slug: "docs/architecture" },
            { label: "Dual Storage & Read-Only NAS", slug: "docs/storage-and-archives" },
            { label: "Rights, Licensing & Creators", slug: "docs/rights-and-licensing" },
            { label: "Search Query Syntax", slug: "docs/search-syntax" },
            { label: "Print Queue & Slicers", slug: "docs/print-queue" },
            { label: "Hub Integrations & API", slug: "docs/integrations" },
            { label: "Compare Revisions with an Assistant", slug: "docs/compare-revisions" },
          ],
        },
        {
          label: "Enmesh Studio",
          items: [
            { label: "Overview & Quick Start", slug: "docs/studio" },
            { label: "Configuration & Deployment", slug: "docs/studio/configuration" },
            { label: "File Exchange & Integrations", slug: "docs/studio/integrations" },
            { label: "SolidCraft CAD Worker", slug: "docs/studio/cad-worker" },
            { label: "Conversational CAD", slug: "docs/studio/conversational-cad" },
            { label: "Design Workspace", slug: "docs/studio/design-workspace" },
            { label: "Studio Design & Slicing", slug: "docs/studio/design" },
            { label: "Return a CAD Edit", slug: "docs/studio/desktop-companion" },
          ],
        },
        {
          label: "Enmesh Capture",
          items: [
            { label: "Install & Capture a Model", slug: "docs/capture" },
            { label: "Privacy Policy", slug: "docs/capture/privacy" },
          ],
        },
      ],
    }),
  ],
  vite: {
    plugins: [tailwindcss()],
  },
});
