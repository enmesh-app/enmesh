import assert from "node:assert/strict";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch();
const errors = [];
const url = "https://www.printables.com/model/123-fixture";
const files = ["Front_panelV16.stl", "FrontPanelV16.3mf", "ATX_Front_Panel_v16.f3d",
  "ATX_Chassis_v13.stl", "ATX_Chassis_v13.3mf", "ATX_Chassis_v13.f3d"];
const records = [
  { url, section: "description", coverage: "complete", items: [
    { id: "a", kind: "heading", text: "Changes" },
    { id: "b", kind: "paragraph", text: "Update 10/25/21 - More space for the latch." },
    { id: "c", kind: "paragraph", text: "Warning: use the short screws on the front panel." },
  ] },
  { url: url + "/files", section: "files", coverage: "complete", items: files.map(text =>
    ({ kind: "file", text, id: text, format: text.split(".").pop() })) },
  { url: url + "/comments", section: "replies", coverage: "partial", items: [
    { id: "r", kind: "reply", text: "Yes.", reviewContext: true, question: "Use the spare plate?" },
  ] },
].map((source, index) => ({ version: index + 1, capturedAt: "2026-12-01T12:00:00Z", source }));
try {
  for (const width of [1200, 360]) {
    const page = await browser.newPage({ viewport: { width, height: 780 } });
    page.setDefaultTimeout(5000);
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
    page.on("requestfailed", r => errors.push(r.url()));
    page.on("response", r => { if (r.status() >= 400) errors.push(r.url()); });
    await page.route("**/api/v1/model-sets/*/guide", route => route.fulfill({ json: {
      records, files: [{ id: "one", filename: files[0], format: "stl" }],
    } }));
    await page.goto("http://127.0.0.1:15423/tests/guide.html");
    const dialog = page.getByRole("dialog");
    const summary = dialog.getByText("Designer replies · 1");
    await summary.focus();
    await page.keyboard.press("Enter");
    await dialog.getByText(/Question for context only/).waitFor();
    await dialog.getByText("Listed on site · 6").click();
    await dialog.getByText("Available in Hub · 1").click();
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth &&
      [...el.querySelectorAll("details")].every(e => e.scrollWidth <= e.clientWidth + 1)));
    if (process.env.GUIDE_IMAGES) await page.screenshot({ path: process.env.GUIDE_IMAGES + "/sources-" + width + ".png" });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    console.log(width, "keyboard, coverage, width, close passed");
    await page.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
