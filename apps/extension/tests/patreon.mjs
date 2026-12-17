// Build Capture first. This smoke test uses local Patreon and Hub fixtures.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const engines = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const post = "https://www.patreon.com/creator/posts/bonus-123";
const sourceFeed = "https://www.patreon.com/home";
const hubId = randomUUID();
const linkedId = randomUUID();
const origin = "https://www.patreon.com";
const hub = "https://hub.example.test";
const cors = { "Access-Control-Allow-Origin": hub, "Access-Control-Allow-Credentials": "true" };

function checkRequest(request, url) {
  assert.ok([origin, hub].includes(url.origin));
  const api = url.pathname.startsWith("/api/");
  const onPatreon = ["/home", "/creator/posts/bonus-123", "/file"].includes(url.pathname);
  if (api || onPatreon) assert.equal(url.origin, onPatreon ? origin : hub);
  assert.equal(request.headers()["x-api-key"], api ? "fixture" : undefined);
  if (url.pathname === "/file") assert.equal(request.headers().referer, undefined);
}


const postCard = (id, title, date, files = true) => `<article data-tag="post-card">
  <h2 data-tag="post-title"><a href="/creator/posts/${title.toLowerCase().replaceAll(" ", "-")}-${id}">${title}</a></h2>
  <span data-tag="creator-name">Fixture Maker</span>
  <span data-tag="post-tier">${files ? "Active member" : "One-time purchase"}</span>
  <time datetime="${date}">${date}</time>
  ${files ? '<div data-tag="post-attachments"><a data-tag="post-attachment-link" href="/file?h=123&m=ITEMID" download="bonus.stl">bonus.stl</a></div>' : ""}
</article>`;

const selected = process.env.PATREON_BROWSER;
assert.ok(!selected || ["chromium", "firefox"].includes(selected));
for (const build of selected ? [selected] : ["chromium", "firefox"]) {
  const browser = await engines[build].launch();
  try {
    await testPost(browser, build);
    await testFeed(browser, build);
    console.log(build, "Patreon post and account fixtures passed");
  } finally {
    await browser.close();
  }
}

async function testPost(browser, build) {
  const page = await browser.newPage({ viewport: { width: 390, height: 820 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  const uploads = [];
  const completions = [];
  const remote = [];
  let expiredAttempts = 0;
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    checkRequest(route.request(), url);
    if (url.pathname === "/creator/posts/bonus-123") return route.fulfill({ contentType: "text/html", body: `
      <title>Bonus | Patreon</title>
      <article data-tag="post-container">
        <h1 data-tag="post-title">Fixture bonus</h1>
        <span data-tag="creator-name">Fixture Maker</span>
        <time datetime="2026-12-10">December 10</time>
        <div data-tag="post-attachments">
          <a data-tag="post-attachment-link" href="/file?h=123&m=ITEMID" download="bonus.stl">bonus.stl</a>
          <a data-tag="post-attachment-link" href="/file?h=123&m=OTHERID" download="cap.3mf">cap.3mf</a>
          <a data-tag="post-attachment-link" href="/file?h=123&m=LOGIN" download="expired.stl">expired.stl</a>
        </div>
        <a href="https://other.example/download?secret=fixture">External part</a>
        <span data-tag="membership-tier">Trial</span>
      </article><div data-tag="post-card"><a href="/posts/other-456">Related post</a></div>` });
    if (url.pathname === "/file") {
      remote.push(url.searchParams.get("m"));
      if (url.searchParams.get("m") === "LOGIN" && !expiredAttempts++)
        return route.fulfill({ headers: cors, contentType: "application/octet-stream",
          body: "<html><title>Sign in</title><form></form></html>" });
      return route.fulfill({ headers: cors, contentType: "application/octet-stream", body: "solid" });
    }
    if (url.pathname === "/api/v1/storage/upload") {
      uploads.push(route.request().headers()["upload-metadata"]);
      return route.fulfill({ status: 201, headers: {
        Location: url.pathname + "/" + String(uploads.length).padStart(24, "0"),
      } });
    }
    if (url.pathname.startsWith("/api/v1/storage/upload/")) return route.fulfill({
      status: 204, headers: { "Upload-Offset": route.request().method() === "PATCH" ? "5" : "0" },
    });
    if (url.pathname === "/api/v1/storage/captures") {
      completions.push(route.request().postDataJSON());
      return route.fulfill({ json: { modelSetId: hubId } });
    }
    if (url.pathname === "/api/v1/storage/captures/patreon/status") {
      return route.fulfill({ json: { items: [] } });
    }
    assert.match(url.pathname, /^\/(?:assets\/)?[\w.-]+$/);
    return route.fulfill({ path: new URL("../dist/" + build + url.pathname, import.meta.url).pathname });
  });
  await page.goto(post);
  const source = await inject(page);
  assert.equal(source.patreon?.single, true);
  assert.deepEqual(source.patreon.posts.map(item => item.id), ["123"]);
  assert.equal(source.patreon.posts[0].url, "https://www.patreon.com/posts/123");
  assert.equal(source.patreon.posts[0].files.length, 3);
  await openPopup(page, source);
  assert.equal(await page.locator("#patreon-date").inputValue(), "2026-12-10");
  assert.equal(await page.locator("#model-title").textContent(), "Fixture bonus");
  assert.equal(await page.locator("#model-creator").textContent(), "By Fixture Maker");
  const external = page.locator("#patreon-links").getByText("other.example");
  assert.equal(await external.getAttribute("href"), "https://other.example/download?secret=fixture");
  assert.ok(!(await page.locator("body").innerText()).includes("secret=fixture"));
  await page.locator("#patreon-link").fill(hub + "/models/" + linkedId);
  await page.getByLabel(/bonus.stl/).check();
  await page.getByLabel(/cap.3mf/).check();
  await page.getByLabel(/expired.stl/).check();
  assert.deepEqual(remote, []);
  await page.getByRole("button", { name: "Capture 3 files" }).click();
  await page.getByText("2 of 3 saved. Retry the failed files.").waitFor();
  assert.deepEqual(remote, ["ITEMID", "OTHERID", "LOGIN"]);
  assert.equal(uploads.length, 2);
  assert.equal(completions.length, 2);
  assert.ok(completions.every(c => c.sourceUrl === "https://www.patreon.com/posts/123" &&
    c.patreonPostDate === "2026-12-10" && c.linkedModelSetId === linkedId &&
    c.usageRights === "unverified"));
  await page.getByRole("button", { name: "Retry failed (1)" }).click();
  await page.getByText("3 files in one Model Set.").waitFor();
  assert.deepEqual(remote, ["ITEMID", "OTHERID", "LOGIN", "LOGIN"]);
  assert.equal(uploads.length, 3);
  assert.equal(completions.length, 3);
  assert.doesNotMatch(JSON.stringify(completions), /secret=fixture|ITEMID|OTHERID|LOGIN/);
  assert.ok(completions[0].batchId);
  assert.ok(completions.every(item => item.batchId === completions[0].batchId));
  assert.deepEqual(errors, []);
  await page.close();
}

async function testFeed(browser, build) {
  const page = await browser.newPage({ viewport: { width: 390, height: 820 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  const status = [];
  const linked = [];
  const localSaves = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    checkRequest(route.request(), url);
    if (url.pathname === "/home") return route.fulfill({ contentType: "text/html", body: `
      <title>Patreon</title>
      <section data-tag="feed">
        ${postCard("123", "Bonus", "2026-12-10")}
        ${postCard("456", "Other", "2026-12-01", false)}
        ${postCard("123", "Bonus duplicate", "2026-12-09")}
        <article data-tag="post-card"><h2 data-tag="post-title"><a href="/creator/posts/locked-789">Locked</a></h2>
          <time datetime="2026-11-29">November 29</time>
          <span data-tag="creator-name">Fixture Maker</span><div data-tag="locked-post">Members only</div>
          <a data-tag="post-attachment-link" href="/file?h=789&m=HIDDEN" download="hidden.stl">hidden.stl</a>
        </article>
      </section>` });
    if (url.pathname === "/api/v1/storage/captures/patreon/link") {
      linked.push(route.request().postDataJSON());
      return route.fulfill({ json: { status: "linked" } });
    }
    if (url.pathname === "/api/v1/storage/upload") {
      return route.fulfill({ status: 201, headers: { Location: url.pathname + "/abcdefghijklmnopqrstuvwx" } });
    }
    if (url.pathname.startsWith("/api/v1/storage/upload/")) {
      return route.fulfill({ status: 204, headers: { "Upload-Offset": route.request().method() === "PATCH" ? "5" : "0" } });
    }
    if (url.pathname === "/api/v1/storage/captures") {
      localSaves.push(route.request().postDataJSON());
      return route.fulfill({ json: { modelSetId: randomUUID() } });
    }
    if (url.pathname === "/api/v1/storage/captures/patreon/status") {
      status.push(route.request().postDataJSON());
      return route.fulfill({ json: { items: [
        { postId: "123", id: hubId, name: "Bonus" },
      ] } });
    }
    assert.match(url.pathname, /^\/(?:assets\/)?[\w.-]+$/);
    return route.fulfill({ path: new URL("../dist/" + build + url.pathname, import.meta.url).pathname });
  });
  await page.goto(sourceFeed);
  const source = await inject(page);
  assert.equal(source.patreon?.single, false);
  assert.deepEqual(source.patreon.posts.map(item => item.id), ["123", "456", "789"]);
  assert.deepEqual(source.patreon.posts.find(item => item.id === "789").files, []);
  await openPopup(page, source);
  await page.locator("#patreon-browser").waitFor();
  await page.locator("#patreon-creator").fill("Fixture Maker");
  await page.locator("#patreon-from").fill("2026-11-29");
  await page.locator("#patreon-to").fill("2026-12-10");
  assert.equal(await page.locator("#patreon-posts > li").count(), 3);
  assert.equal(status.length, 0);
  await page.locator("#patreon-check").click();
  await page.getByText("Already saved", { exact: true }).waitFor();
  assert.deepEqual(status, [{ postIds: ["123", "456", "789"] }]);
  const locked = page.locator("#patreon-posts > li").filter({ hasText: "Locked" });
  assert.equal(await locked.getByRole("button", { name: /Review/ }).count(), 0);
  await page.locator("#patreon-posts > li").filter({ hasText: "Other" })
    .getByRole("button", { name: "Review post" }).click();
  assert.equal(await page.locator("#source-url").inputValue(), "https://www.patreon.com/posts/456");
  await page.locator("#local-file").waitFor({ state: "visible" });
  await page.getByText("Edit details and rights").click();
  await page.getByText("One-time purchase").waitFor();
  await page.locator("#local-file").setInputFiles({
    name: "local.stl", mimeType: "application/octet-stream", buffer: Buffer.from("solid"),
  });
  assert.equal(localSaves.length, 0);
  await page.locator("#capture-button").click();
  await page.getByText("Model saved to Managed Inbox.").waitFor();
  assert.equal(localSaves.length, 1);
  assert.equal(localSaves[0].sourceUrl, "https://www.patreon.com/posts/456");
  assert.equal(localSaves[0].usageRights, "unverified");
  assert.equal(localSaves[0].linkedModelSetId, undefined);
  await page.locator("#patreon-back").click();
  await page.locator("#patreon-creator").fill("not this creator");
  assert.equal(await page.locator("#patreon-posts > li").count(), 0);
  await page.locator("#patreon-creator").fill("Fixture Maker");
  assert.equal(await page.locator("#patreon-posts > li").count(), 3);
  await page.locator("#patreon-posts > li").filter({ hasText: "Bonus" })
    .getByRole("button", { name: "Review files" }).click();
  await page.locator("#capture-form").waitFor({ state: "visible" });
  await page.getByText("Edit details and rights").click();
  await page.getByText("Active member").waitFor();
  assert.equal(await page.locator("#local-file").inputValue(), "");
  await page.locator("#patreon-link").fill(hub + "/models/" + linkedId + "?org_id=another");
  await page.locator("#patreon-attach").click();
  await page.getByText(/Check the Hub link/).waitFor();
  assert.deepEqual(linked, []);
  await page.locator("#patreon-link").fill(hub + "/models/" + linkedId);
  await page.locator("#patreon-attach").click();
  await page.getByText("Release linked. No files changed.").waitFor();
  assert.deepEqual(linked, [{ postId: "123", linkedModelSetId: linkedId }]);
  await page.locator("#patreon-back").click();
  await page.locator("#patreon-browser").waitFor({ state: "visible" });
  assert.deepEqual(errors, []);
  await page.close();
}

async function inject(page) {
  return page.evaluate(async () => {
    let clicked, saved;
    window.chrome ??= {};
    Object.assign(window.chrome, {
      action: { onClicked: { addListener(fn) { clicked = fn; } } },
      scripting: { async executeScript({ func, args }) {
        const isolated = (0, eval)("(" + func.toString() + ")");
        return [{ result: isolated(...args) }];
      } },
      storage: { session: { async set(values) { saved = Object.values(values)[0]; } } },
      tabs: { async create() {} }, runtime: { getURL: value => value },
    });
    await import("/background.js");
    await clicked({ id: 1, url: location.href, title: document.title });
    return saved;
  });
}

async function openPopup(page, source) {
  await page.addInitScript(source => {
    const connection = { hub: location.origin, workspaceName: "Fixture Hub",
      workspaceId: "fixture", key: "fixture", canFindCaptureProjects: true };
    window.chrome ??= {};
    window.chrome.permissions = { request: async () => true };
    window.chrome.storage = {
      local: { async get(key) {
        return { [key]: key === "connections" ? [connection] : "" };
      }, async set() {} },
      session: { async get(key) { return { [key]: source }; }, async remove() {} },
    };
  }, source);
  await page.goto(hub + "/popup.html#" + randomUUID());
}
