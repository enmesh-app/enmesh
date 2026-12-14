// Build Capture first. This smoke test serves only local assets and simulated pages.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch();
const errors = [];
try {
  for (const build of ["chromium", "firefox"]) {
    const page = await browser.newPage({ viewport: { width: 360, height: 780 } });
    page.setDefaultTimeout(4000);
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
    page.on("requestfailed", r => errors.push(r.url()));
    const saved = [];
    const origin = "https://makerworld.com";
    const project = origin + "/en/models/123-fixture?token=secret#profileId-77";
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      assert.equal(url.origin, origin);
      if (url.pathname.startsWith("/en/models/")) {
        return route.fulfill({ contentType: "text/html", body: `
          <title>Fixture - MakerWorld</title>
          <meta property="og:image" content="/icon-128.png"><img src="/icon-128.png">
          <div class="tab-anchor"><h3>Description</h3><div><div class="rich_text_show"><p>Update the foot.</p></div></div></div>
          <div class="profile-module-box"><h4>Print Files (3)</h4>
          <div class="bordered"><div><div><div>Wide</div><span>2 Plates</span><div><img><span>Sam</span></div></div></div></div>
          </div>` });
      }
      if (url.pathname === "/api/v1/storage/captures/source") {
        saved.push(route.request().postDataJSON());
        return route.fulfill({ json: { status: "saved" } });
      }
      assert.match(url.pathname, /^\/(?:assets\/)?[\w.-]+$/);
      await route.fulfill({ path: new URL("../dist/" + build + url.pathname, import.meta.url).pathname });
    });
    await page.goto(project);
    const source = await page.evaluate(async () => {
      let clicked, saved;
      const api = {
        action: { onClicked: { addListener(fn) { clicked = fn; } } },
        scripting: { async executeScript({ func, args }) {
          // Tab injection drops closures and module imports.
          const isolated = (0, eval)("(" + func.toString() + ")");
          return [{ result: isolated(...args) }];
        } },
        storage: { session: { async set(values) { saved = Object.values(values)[0]; } } },
        tabs: { async create() {} }, runtime: { getURL: v => v },
      };
      Object.assign(window.chrome ??= {}, api);
      await import("/background.js");
      await clicked({ id: 1, url: location.href, title: document.title });
      return saved;
    });
    assert.ok(source.thumbnail?.startsWith("data:image/webp"));
    assert.deepEqual(source.sections.map(s => s.section), ["description", "profiles", "replies"]);
    assert.ok(!JSON.stringify(source.sections).includes("secret"));
    const modelSetId = randomUUID();
    await page.addInitScript(({ source, modelSetId }) => {
      const connection = { hub: location.origin, workspaceName: "Test", workspaceId: "test", key: "fixture" };
      window.chrome ??= {};
      window.chrome.storage = {
        local: { async get(k) { return { [k]: k === "connections" ? [connection] : k.startsWith("guide|") ? modelSetId : "" }; },
          async set() {} },
        session: { async get(k) { return { [k]: source }; }, async remove() {} },
      };
    }, { source, modelSetId });
    await page.goto(origin + "/popup.html#" + randomUUID());
    await page.locator("#guide-section").selectOption("profiles");
    await page.getByText("profiles · partial · 1 entry").waitFor();
    await page.getByText("Review this section").click();
    await page.getByText("Wide · contributor · Plates: 2").waitFor();
    assert.equal(saved.length, 0);
    await page.getByText("Save this section only").click();
    await page.getByText("Section saved in Hub.").waitFor();
    assert.deepEqual(saved, [{ modelSetId, source: JSON.parse(JSON.stringify(source.sections[1])) }]);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    console.log(build, "bundle: section selection, preview and explicit save passed");
    await page.close();
  }
  assert.deepEqual(errors, []);
} finally { await browser.close(); }
