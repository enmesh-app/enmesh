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
        "Open-source (MIT), self-hosted SaaS 3D parts library, in-place archive browser, Rust geometry engine, and print workshop hub.",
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
            { label: "Hub Integrations & API", slug: "docs/integrations" },
          ],
        },
        {
          label: "Enmesh Studio",
          items: [
            { label: "Overview & Quick Start", slug: "docs/studio" },
            { label: "Configuration & Deployment", slug: "docs/studio/configuration" },
            { label: "Desktop Editing & Integrations", slug: "docs/studio/integrations" },
            { label: "SolidCraft CAD Worker", slug: "docs/studio/cad-worker" },
            { label: "Conversational CAD", slug: "docs/studio/conversational-cad" },
            { label: "Design Workspace", slug: "docs/studio/design-workspace" },
            { label: "Studio Design & Slicing", slug: "docs/studio/design" },
            { label: "Desktop Companion", slug: "docs/studio/desktop-companion" },
          ],
        },
        {
          label: "Enmesh Capture",
          items: [
            { label: "Overview (Milestone 3)", slug: "docs/capture" },
          ],
        },
      ],
    }),
  ],
  vite: {
    plugins: [tailwindcss()],
  },
});
