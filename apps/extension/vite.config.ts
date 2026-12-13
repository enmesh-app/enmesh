import { readFileSync } from "node:fs";
import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  build: {
    outDir: `dist/${mode === "firefox" ? "firefox" : "chromium"}`,
    rolldownOptions: {
      input: { capture: "popup.html", background: "src/background.ts" },
      output: { entryFileNames: "[name].js" },
    },
  },
  plugins: [
    {
      name: "capture-firefox-jitless",
      // Use Zod's interpreter. A runtime flag leaves its Function probe in the ZIP.
      transform(code, id) {
        if (mode !== "firefox" || !/\/zod\/v4\/core\/(util|schemas)\.js$/.test(id)) return;
        return code.replace(/\b(?:core\.)?globalConfig\.jitless\b/g, "true");
      },
    },
    {
      name: "capture-manifest",
      generateBundle() {
        const manifest = JSON.parse(readFileSync(new URL("./manifest.json", import.meta.url), "utf8"));
        if (mode === "firefox") {
          manifest.background = { scripts: ["background.js"], type: "module" };
          manifest.browser_specific_settings = {
            gecko: {
              id: "capture@enmesh.app",
              strict_min_version: "142.0",
              update_url: "https://enmesh.app/capture/updates.json",
              data_collection_permissions: {
                required: ["authenticationInfo", "browsingActivity", "websiteContent"],
              },
            },
          };
        }
        this.emitFile({
          type: "asset",
          fileName: "manifest.json",
          source: JSON.stringify(manifest, null, 2),
        });
        this.emitFile({
          type: "asset",
          fileName: "icon-128.png",
          source: readFileSync(new URL("./icon-128.png", import.meta.url)),
        });
      },
    },
  ],
}));
