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
        "Open-source (Apache-2.0), self-hosted SaaS 3D parts library, in-place archive browser, Rust geometry engine, and print workshop hub.",
      favicon: "/favicon.svg",
      logo: {
        src: "./public/favicon.svg",
        alt: "Enmesh",
      },
      social: {
        github: "https://github.com/enmesh-app/enmesh",
      },
      editLink: {
        baseUrl: "https://github.com/enmesh-app/enmesh/edit/main/apps/site/",
      },
      customCss: ["./src/styles/starlight-custom.css"],
      sidebar: [
        {
          label: "Start Here",
          items: [
            { label: "Introduction", slug: "docs" },
            { label: "Quick Start (Docker)", slug: "docs/getting-started" },
            { label: "Local Development", slug: "docs/local-development" },
          ],
        },
        {
          label: "Core Concepts",
          items: [
            { label: "System Architecture", slug: "docs/architecture" },
            { label: "Dual Storage & Read-Only NAS", slug: "docs/storage-and-archives" },
            { label: "Rights, Licensing & Creators", slug: "docs/rights-and-licensing" },
            { label: "Search Query Syntax", slug: "docs/search-syntax" },
          ],
        },
        {
          label: "Suite & Integrations",
          items: [
            { label: "The Enmesh Suite", slug: "docs/suite" },
            { label: "Printbuddy & Studio Contract", slug: "docs/integrations" },
            { label: "Public Roadmap", slug: "docs/roadmap" },
          ],
        },
      ],
    }),
  ],
  vite: {
    plugins: [tailwindcss()],
  },
});
