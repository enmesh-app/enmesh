#!/usr/bin/env node
/**
 * Syncs companion repository documentation (currently enmesh-app/enmesh-studio)
 * into apps/site/src/content/docs/docs/studio/ before Astro + Starlight builds.
 *
 * Resolution order:
 *   1. ENMESH_STUDIO_DIR environment variable (used by CI checkout & local dev)
 *   2. Sibling ../enmesh-studio checkout next to the enmesh repo root
 *   3. Raw GitHub fetch from https://raw.githubusercontent.com/enmesh-app/enmesh-studio/main/
 *      (cached in apps/site/.cache/enmesh-studio/ for offline resilience)
 */

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SITE_DIR = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(SITE_DIR, "..", "..");
const STUDIO_OUT_DIR = path.join(SITE_DIR, "src", "content", "docs", "docs", "studio");
const MANIFEST_OUT_PATH = path.join(SITE_DIR, "public", "suite-docs.json");
const CACHE_DIR = path.join(SITE_DIR, ".cache", "enmesh-studio");

const STUDIO_REPO = "enmesh-app/enmesh-studio";
const STUDIO_BRANCH = process.env.ENMESH_STUDIO_REF || "main";
const STUDIO_RAW_BASE = `https://raw.githubusercontent.com/${STUDIO_REPO}/${STUDIO_BRANCH}`;
const STUDIO_BLOB_BASE = `https://github.com/${STUDIO_REPO}/blob/${STUDIO_BRANCH}`;
const STUDIO_EDIT_BASE = `https://github.com/${STUDIO_REPO}/edit/${STUDIO_BRANCH}`;

/** @type {Array<{ source: string; slug: string; title: string; description: string }>} */
const STUDIO_PAGES = [
  {
    source: "docs/configuration.md",
    slug: "configuration",
    title: "Configuration & Deployment",
    description:
      "Server CLI flags, OrcaSlicer JSON preset catalogs, reverse-proxy networking, OIDC sign-in roles, CAD assistant settings, and review reports.",
  },
  {
    source: "docs/integrations.md",
    slug: "integrations",
    title: "Desktop Editing & Integrations",
    description:
      "Round-trip revisions with FreeCAD Desktop and hand off models and slices to Enmesh Hub, Manyfold, and Printbuddy.",
  },
  {
    source: "docs/cad-worker.md",
    slug: "cad-worker",
    title: "Isolated CAD Worker",
    description:
      "Build and operate the disposable Linux container supervisor for headless FreeCAD modeling, inspection, and mesh export.",
  },
  {
    source: "docs/conversational-cad.md",
    slug: "conversational-cad",
    title: "Conversational CAD Architecture",
    description:
      "Design architecture for conversational FreeCAD authoring, single-solid revisions, and native modeling API execution.",
  },
  {
    source: "docs/design-workspace.md",
    slug: "design-workspace",
    title: "Design Workspace",
    description:
      "Browser workspace layout, responsive previews, measurements, and revision workflows in Enmesh Studio.",
  },
  {
    source: "docs/design.md",
    slug: "design",
    title: "Studio Design & Slicing Model",
    description:
      "Core design of Enmesh Studio's profile scope, slicing pipeline, and auditable job review reports.",
  },
  {
    source: "desktop/README.md",
    slug: "desktop-companion",
    title: "FreeCAD Desktop Companion",
    description:
      "Install and configure the EnmeshDesktop FreeCAD workbench for live round-trip revision editing.",
  },
];

// Map source repo paths (normalized from repo root) -> Starlight routes
const INTERNAL_ROUTE_MAP = new Map([
  ["README.md", "/docs/studio/"],
  ...STUDIO_PAGES.map((p) => [p.source, `/docs/studio/${p.slug}/`]),
]);

async function dirExists(dirPath) {
  try {
    const stat = await fs.stat(dirPath);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

async function resolveLocalStudioDir() {
  if (process.env.ENMESH_STUDIO_DIR) {
    const resolved = path.resolve(process.env.ENMESH_STUDIO_DIR);
    if (await dirExists(resolved)) {
      return resolved;
    }
    throw new Error(`ENMESH_STUDIO_DIR does not exist: ${resolved}`);
  }

  const sibling = path.resolve(REPO_ROOT, "..", "enmesh-studio");
  if (await dirExists(path.join(sibling, "docs"))) {
    return sibling;
  }

  return null;
}

async function loadSourceFile(localDir, sourceRelPath) {
  if (localDir) {
    const fullPath = path.join(localDir, sourceRelPath);
    return await fs.readFile(fullPath, "utf8");
  }

  const cachePath = path.join(CACHE_DIR, sourceRelPath);
  const url = `${STUDIO_RAW_BASE}/${sourceRelPath}`;

  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "enmesh-site-docs-sync" },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching ${url}`);
    }
    const text = await res.text();
    await fs.mkdir(path.dirname(cachePath), { recursive: true });
    await fs.writeFile(cachePath, text, "utf8");
    return text;
  } catch (err) {
    try {
      const cached = await fs.readFile(cachePath, "utf8");
      console.warn(`[sync-suite-docs] Offline fallback using cached ${sourceRelPath} (${err.message})`);
      return cached;
    } catch {
      throw new Error(
        `Failed to fetch ${url} and no cache found at ${cachePath}: ${err.message}`,
      );
    }
  }
}

function stripLeadingH1(markdown) {
  return markdown.replace(/^\uFEFF?\s*#\s+[^\r\n]+\r?\n+/, "");
}

function rewriteRelativeLinks(markdown, sourceRelPath) {
  const sourceDir = path.posix.dirname(sourceRelPath);
  const lines = markdown.split(/\r?\n/);
  let inFence = false;
  let fenceChar = "";

  const rewritten = lines.map((line) => {
    const fenceMatch = line.match(/^\s*(```+|~~~+)/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!inFence) {
        inFence = true;
        fenceChar = marker;
      } else if (marker === fenceChar) {
        inFence = false;
        fenceChar = "";
      }
      return line;
    }

    if (inFence) return line;

    return line.replace(/(!?\[[^\]]*\])\(([^)\s]+)\)/g, (full, label, target) => {
      if (
        target.startsWith("http://") ||
        target.startsWith("https://") ||
        target.startsWith("mailto:") ||
        target.startsWith("#") ||
        target.startsWith("/")
      ) {
        return full;
      }

      const hashIdx = target.indexOf("#");
      const rawPath = hashIdx >= 0 ? target.slice(0, hashIdx) : target;
      const fragment = hashIdx >= 0 ? target.slice(hashIdx) : "";
      if (!rawPath) return full;

      const normalized = path.posix.normalize(path.posix.join(sourceDir, rawPath));
      if (INTERNAL_ROUTE_MAP.has(normalized)) {
        return `${label}(${INTERNAL_ROUTE_MAP.get(normalized)}${fragment})`;
      }

      return `${label}(${STUDIO_BLOB_BASE}/${normalized}${fragment})`;
    });
  });

  return rewritten.join("\n").trimEnd() + "\n";
}

function yamlEscape(value) {
  return JSON.stringify(value);
}

async function main() {
  const hashOnly = process.argv.includes("--hash-only");
  const localDir = await resolveLocalStudioDir();
  const mode = localDir ? `local (${localDir})` : `remote (${STUDIO_REPO}@${STUDIO_BRANCH})`;
  if (!hashOnly) {
    console.log(`[sync-suite-docs] Syncing Enmesh Studio docs from ${mode}...`);
  }

  const renderedPages = [];
  const hasher = crypto.createHash("sha256");

  for (const page of STUDIO_PAGES) {
    const raw = await loadSourceFile(localDir, page.source);
    const body = rewriteRelativeLinks(stripLeadingH1(raw), page.source);
    const editUrl = `${STUDIO_EDIT_BASE}/${page.source}`;

    const mdFrontmatter = [
      "---",
      `title: ${yamlEscape(page.title)}`,
      `description: ${yamlEscape(page.description)}`,
      `editUrl: ${yamlEscape(editUrl)}`,
      "---",
      "",
      `<!-- Auto-synced from ${STUDIO_REPO}/${page.source}. Edit upstream in enmesh-studio. -->`,
      "",
    ].join("\n");

    const fullContent = mdFrontmatter + body;
    hasher.update(`${page.slug}\0${fullContent}\0`);
    renderedPages.push({ slug: page.slug, content: fullContent });
  }

  const studioDocsHash = hasher.digest("hex");

  if (hashOnly) {
    process.stdout.write(`${studioDocsHash}\n`);
    return;
  }

  await fs.mkdir(STUDIO_OUT_DIR, { recursive: true });

  // Clean any previously synced markdown files except curated index.md
  const existing = await fs.readdir(STUDIO_OUT_DIR);
  const expectedNames = new Set(["index.md", ...STUDIO_PAGES.map((p) => `${p.slug}.md`)]);
  for (const name of existing) {
    if (name.endsWith(".md") && !expectedNames.has(name)) {
      await fs.unlink(path.join(STUDIO_OUT_DIR, name));
    }
  }

  for (const { slug, content } of renderedPages) {
    const outPath = path.join(STUDIO_OUT_DIR, `${slug}.md`);
    await fs.writeFile(outPath, content, "utf8");
  }

  await fs.writeFile(
    MANIFEST_OUT_PATH,
    JSON.stringify({ studioDocsHash }, null, 2) + "\n",
    "utf8",
  );

  console.log(
    `[sync-suite-docs] Synced ${STUDIO_PAGES.length} Enmesh Studio guides (sha256:${studioDocsHash.slice(0, 12)}).`,
  );
}

main().catch((err) => {
  console.error("[sync-suite-docs] Error:", err);
  process.exit(1);
});
