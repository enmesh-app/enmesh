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
      name: "capture-manifest",
      generateBundle() {
        const manifest = JSON.parse(readFileSync(new URL("./manifest.json", import.meta.url), "utf8"));
        if (mode === "firefox") {
          manifest.background = { scripts: ["background.js"], type: "module" };
          manifest.browser_specific_settings = {
            gecko: { id: "capture@enmesh.app", strict_min_version: "121.0" },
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
