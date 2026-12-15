// Build Capture first. This smoke test serves only local assets and simulated pages.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
const engines = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
for (const build of ["chromium", "firefox"]) {
  const browser = await engines[build].launch();
  console.log(build, browser.version());
  try {
    for (const site of ["makerworld", "printables"]) await exercise(browser, build, site);
  } finally { await browser.close(); }
}

async function exercise(browser, build, site) {
  const errors = [];
  const page = await browser.newPage({ viewport: { width: 360, height: 780 } });
  page.setDefaultTimeout(4000);
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
  page.on("requestfailed", r => errors.push(r.url()));
  const saved = [];
  const makerworld = site === "makerworld";
  const origin = "https://" + site + ".com";
  const project = origin + (makerworld ? "/en/models/123-fixture?token=secret#profileId-77"
    : "/model/456-fixture/files?token=secret");
  const downloads = [];
  const completions = [];
  const uploads = [];
  const modelSetId = randomUUID();
  const newId = randomUUID();
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    assert.equal(url.origin, origin);
    if (url.pathname === new URL(project).pathname) {
      return route.fulfill({ contentType: "text/html", body: `
        <title>Test assembly</title>
        <main><h1>Bench mount</h1>
          <a href="/left.stl?private=1">Left 12 KiB</a>
          <a href="/right.stl">Right</a>
          <a href="/unselected.zip">Unselected</a>
          <a href="/hidden.stl" style="display:none">Hidden</a>
          <button>Get files</button>
          <div data-testid="model-files"><div class="download-item">
            <h5>Left<span class="badge">STL</span></h5>
          </div></div>
        </main>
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
    if (url.pathname.endsWith(".stl") || url.pathname.endsWith(".zip")) {
      assert.equal(route.request().headers()["x-api-key"], undefined);
      downloads.push(url.pathname);
      return route.fulfill({ body: "mesh" });
    }
    if (url.pathname === "/api/v1/storage/upload") {
      uploads.push(route.request().headers()["upload-metadata"]);
      return route.fulfill({ status: 201, headers: {
        Location: url.pathname + "/" + String(uploads.length).padStart(24, "0"),
      } });
    }
    if (url.pathname.startsWith("/api/v1/storage/upload/")) {
      return route.fulfill({ status: 204, headers: {
        "Upload-Offset": route.request().method() === "PATCH" ? "4" : "0",
      } });
    }
    if (url.pathname === "/api/v1/storage/captures") {
      const body = route.request().postDataJSON();
      completions.push(body);
      // The first confirmation of the right part arrives without a usable body.
      return route.fulfill({ json: completions.length === 2 ? {} : { modelSetId: body.modelSetId ?? newId } });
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
  const sections = makerworld ? source.sections : [source.guide];
  assert.deepEqual(sections.map(s => s.section), makerworld ? ["description", "profiles", "replies"] : ["files"]);
  assert.ok(!JSON.stringify(sections).includes("secret"));
  assert.equal(source.downloads.length, 3);
  await page.addInitScript(({ source, modelSetId }) => {
    const connection = { hub: location.origin, workspaceName: "Test", workspaceId: "test", key: "fixture" };
    window.chrome ??= {};
    window.chrome.permissions = { request: async () => true };
    window.chrome.storage = {
      local: { async get(k) { return { [k]: k === "connections" ? [connection] : k.startsWith("guide|") ? modelSetId : "" }; },
        async set() {} },
      session: { async get(k) { return { [k]: source }; }, async remove() {} },
    };
  }, { source, modelSetId });
  await page.goto(origin + "/popup.html#" + randomUUID());
  if (makerworld) {
    await page.locator("#guide-section").selectOption("profiles");
    await page.getByText("profiles · partial · 1 entry").waitFor();
    await page.getByText("Review this section").click();
    await page.getByText("Wide · contributor · Plates: 2").waitFor();
  }
  assert.equal(saved.length, 0);
  await page.getByText("Save this section only").click();
  await page.getByText("Section saved in Hub.").waitFor();
  assert.deepEqual(saved, [{ modelSetId, source: JSON.parse(JSON.stringify(sections[makerworld ? 1 : 0])) }]);
  await page.getByLabel(/left.stl/).check();
  await page.getByLabel(/right.stl/).check();
  assert.deepEqual(downloads, []);
  assert.deepEqual(uploads, []);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.getByRole("button", { name: "Capture 2 files" }).click();
  await page.getByRole("button", { name: "Retry failed (1)" }).click();
  await page.getByText("2 files in one Model Set.").waitFor();
  assert.deepEqual(downloads, ["/left.stl", "/right.stl"]);
  assert.equal(uploads.length, 2);
  assert.equal(completions.length, 3);
  assert.deepEqual(completions[1], completions[2]);
  assert.ok(completions.every(c => c.modelSetId === modelSetId && !c.sourceUrl.includes("?")));
  await page.getByText("Edit selection").click();
  await page.getByText("Use a new Model Set").click();
  await page.locator("#local-file").setInputFiles(["mesh", "edit"].map(data =>
    ({ name: "same.stl", mimeType: "model/stl", buffer: Buffer.from(data) })));
  assert.equal(await page.locator("#transfer-list li").count(), 2);
  await page.getByRole("button", { name: "Capture 2 files" }).click();
  await page.getByText("2 files in one Model Set.").waitFor();
  assert.equal(uploads.length, 4);
  assert.equal(completions[3].modelSetId, undefined);
  assert.ok(completions[3].batchId);
  assert.equal(completions[3].batchId, completions[4].batchId);
  assert.deepEqual(downloads, ["/left.stl", "/right.stl"]);
  assert.match(await page.locator("#result").getAttribute("href"), new RegExp(newId));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
  console.log(build, site, "section, selection, interrupted confirmation, retry and local files passed");
  await page.close();
}
