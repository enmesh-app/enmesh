import assert from "node:assert/strict";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch();
try {
  for (const width of [390, 1200]) {
    const page = await browser.newPage({ viewport: { width, height: 720 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    page.on("requestfailed", request => errors.push(request.url()));
    await page.goto(process.env.PATREON_TEST_URL || "http://127.0.0.1:4177/tests/patreon.html");
    await page.getByRole("link", { name: "Base model" }).waitFor();
    assert.match(await page.getByRole("link", { name: "Extra nozzle" }).getAttribute("href"), /^\/models\/a8e4e808-.*\?org_id=/);
    assert.match(await page.getByRole("link", { name: "Base model" }).getAttribute("href"), /^\/models\/cd83811b-.*\?org_id=/);
    assert.equal(await page.getByRole("link", { name: "Open source" }).getAttribute("href"), "https://www.patreon.com/posts/123456789");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(errors, []);
    await page.close();
  }
} finally {
  await browser.close();
}
