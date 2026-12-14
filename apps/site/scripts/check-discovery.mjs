import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const root = new URL("../dist/", import.meta.url);
const read = (file) => readFileSync(new URL(file, root), "utf8");
const site = "https://enmesh.app/";
const locations = (file) => [...read(file).matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => {
  assert.ok(url.startsWith(site), `Unexpected sitemap URL: ${url}`);
  return url.slice(site.length);
});

assert.ok(read("robots.txt").includes(`Sitemap: ${site}sitemap-index.xml`));
function checkPublicCopy(path) {
  const page = read(path);
  assert.match(page, /All third-party trademarks/, path);
  assert.match(page, /no affiliation with the project/, path);
  assert.doesNotMatch(page, /\bJev\b(?!-latest\b)|Meshory-style|Manyfold-style/i, path);
}

checkPublicCopy("index.html");
const pages = locations("sitemap-index.xml").flatMap(locations);
const guides = pages.filter((path) => path.startsWith("docs/"));
assert.ok(guides.includes("docs/") && guides.includes("docs/studio/"));
const links = [...read("llms.txt").matchAll(/\]\((https?:\/\/[^)]+\/index\.md)\)/g)].map(([, url]) => url);
assert.deepEqual(links.sort(), guides.map((path) => `${site}${path}index.md`).sort());

for (const path of guides) {
  checkPublicCopy(`${path}index.html`);
  checkPublicCopy(`${path}index.md`);
  const markdown = read(`${path}index.md`);
  assert.match(markdown, /^# .+/);
  assert.doesNotMatch(markdown, /Auto-synced from enmesh-app\//);
  assert.ok(markdown.includes(`[Read on Enmesh](${site}${path})`), path);
  assert.ok(read(`${path}index.html`).includes(`rel="canonical" href="${site}${path}"`), path);
}
console.log(`Verified ${guides.length} public guides against the sitemap and Markdown index.`);
