import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch();
const errors = [];
const date = "2026-11-13T00:00:00Z";
const current = new Date("2026-12-13T00:00:00Z");
const fixture = "http://127.0.0.1:15423/tests/guide.html";
const fileId = randomUUID();
const part = randomUUID();
const base = () => ({ id: randomUUID(), optional: false, when: [], any: false, reason: "Existing stock" });
const required = () => ({ ...base(), have: 0, quantity: 1, status: "open", amounts: [], prerequisites: [], excludes: [] });
const plan = {
  name: "Outdoor", baseline: 1, reviews: [], matches: [], measurements: [], notes: "Visit the hardware shop", next: "Try the frame",
  decisions: Array.from({length:15}, (_,i) => ({ ...base(), name: "Decision " + (i+1), kind: "one", options: ["A","B"], answers:["B"] })),
  requirements: [
    { ...required(), id: part, kind: "part", quantity: 40, name: "Panel", location: "Shelf 3", fileId, revision: "v2" },
    { ...required(), kind: "hardware", name: "Knobs", quantity: 4 },
    { ...required(), kind: "step", name: "Mount panels", prerequisites: [part] },
    { ...required(), kind: "step", name: "Clean", evidence: "1:description:1", status: "done", completedAt: date },
  ],
};
const one = { id: randomUUID(), plan, revision: 1, updatedAt: date };
const two = { id: randomUUID(), plan: { ...structuredClone(plan), name: "Indoor" }, revision: 1, updatedAt: date };
const attempts = Array.from({ length:20 }, (_,i) => ({
  id: randomUUID(), fileId, queueId: randomUUID(), buildId: one.id, number: 1,
  plate: "Plate " + (i+1), copies: 1, outputs: [{ part, name: "Panel", quantity: 2, revision: "v2" }], usable: [],
  status: i < 9 ? "done" : i === 9 ? "printing" : "queued",
  createdAt: date, updatedAt: new Date(Date.parse(date) + (20 + i) * 1000).toISOString(),
}));
try {
  for (const url of ["https://www.printables.com/model/123-panels", "https://makerworld.com/en/models/123-panels"]) {
    const data = structuredClone({ attempts, files: [{ id: fileId, filename: "panels.stl", format: "stl" }],
      builds: [one, two], records: [1, 2].map(version => ({ version, capturedAt: date, source: {
        url, section: "description", coverage: version === 2 ? "partial" : "complete",
        items: [{ id: "1", kind: "paragraph", text: version === 1 ? "Wipe" : "Wipe twice" },
          { id: "2", kind: "paragraph", text: version === 1 ? "Dry" : "Dry overnight" }],
      } })) });
    const page = await browser.newPage({ viewport: { width: 360, height: 740 }, hasTouch: true });
    page.setDefaultTimeout(5000);
    page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
    page.on("requestfailed", r => errors.push(r.url()));
    page.on("response", r => { if (r.status() >= 400) errors.push(r.url()); });
    page.on("pageerror", e => errors.push(e.message));
    await page.clock.setFixedTime(current);
    const writes = [];
    await page.route("**/api/**", route => {
      const req = route.request();
      if (req.method() === "GET" && req.url().endsWith("/guide")) return route.fulfill({ json: data });
      writes.push(req.url());
      const input = req.postDataJSON();
      if (req.url().endsWith("/outcome")) {
        const row = data.attempts.find(r => r.id === input.attemptId);
        Object.assign(row, input, { updatedAt: current.toISOString() });
        return route.fulfill({ json: row });
      }
      if (req.url().endsWith("/builds")) {
        data.builds[0] = { ...input, revision: input.revision+1, updatedAt: current.toISOString() };
        return route.fulfill({ json: data.builds[0] });
      }
      throw Error("Unexpected request " + req.url());
    });
    await page.goto(fixture);
    const button = name => page.getByRole("button", { name, exact: true });
    const action = button("Review the outcome of Plate 10");
    await action.waitFor();
    const bounds = await action.boundingBox();
    assert.ok(bounds.y > 0 && bounds.y + bounds.height < 730);
    await page.getByText("9 confirmed plates · 10 queued").waitFor();
    assert.equal(writes.length, 0);
    if (process.env.GUIDE_IMAGES) await page.screenshot({ path: process.env.GUIDE_IMAGES + "/resume.png" });
    await button("All decisions · 15").click();
    assert.equal(await page.locator("ol li").filter({hasText:"Your reason"}).count(),15);
    await button("All decisions · 15").click();
    await button("Inventory and notes").click();
    await page.getByText("To get · Knobs × 4").waitFor();
    await page.getByText("Panel · Shelf 3").waitFor();
    await action.click();
    await button("Partial result").click();
    await page.getByLabel("Panel · usable out of 2").fill("1");
    await button("Save usable quantities").click();
    await page.getByText("To print · Panel × 21").waitFor();
    await page.reload();
    await page.getByText(/19 on hand · 40 required/).waitFor();
    await button("Accept for this build").first().click();
    await page.getByText("Source changes · 1 open").waitFor();
    await button("Skip change").click();
    await page.getByText("Source changes · 0 open").waitFor();
    await page.reload();
    await button("Review history · 2").click();
    await page.getByText("Clean · Review completed step").waitFor();
    assert.deepEqual(data.builds[1], two);
    assert.equal(data.builds[0].plan.requirements[3].status, "done");
    data.attempts[9] = structuredClone(attempts[9]);
    await page.reload();
    await action.click();
    await button("Confirm all usable").click();
    await page.getByText("10 confirmed plates · 10 queued").waitFor();
    await button("Review queued Plate 11").waitFor();
    assert.ok(writes.every(url => url.endsWith("/outcome") || url.endsWith("/builds")));
    console.log("Month-away release test passed", new URL(url).hostname);
    await page.close();
  }
  // A local project needs neither source evidence nor a questionnaire.
  const simple = await browser.newPage({ viewport: { width: 360, height: 740 } });
  simple.setDefaultTimeout(5000);
  simple.on("console", msg => { if (msg.type() === "error") errors.push(msg.text()); });
  simple.on("pageerror", e => errors.push(e.message));
  simple.on("requestfailed", r => errors.push(r.url()));
  const local = { files: [{ id: fileId, filename: "foot.stl", format: "stl" }], records: [], attempts: [],
    builds: [{ ...one, plan: { ...plan, name: "Local fix", decisions: [], next: "", notes: "", requirements: [
      { ...required(), id: part, kind: "part", fileId, name: "Foot" },
      { ...required(), kind: "step", name: "Polish", optional: true, status: "skip" },
      { ...required(), kind: "step", name: "Install", prerequisites: [part] },
    ] } }] };
  await simple.route("**/api/**", route => {
    const req = route.request();
    if (req.method() === "GET" && req.url().endsWith("/guide")) return route.fulfill({ json: local });
    if (req.method() !== "PUT" || !req.url().endsWith("/builds")) throw Error(req.url());
    const input = req.postDataJSON();
    local.builds[0] = { ...input, revision: input.revision + 1, updatedAt: current.toISOString() };
    return route.fulfill({ json: local.builds[0] });
  });
  await simple.goto(fixture);
  await simple.getByRole("button", { name: "Mark on hand" }).click();
  await simple.getByRole("button", { name: "Continue with Install" }).waitFor();
  await simple.getByRole("button", { name: "Complete step" }).click();
  await simple.getByRole("button", { name: "Review finished work" }).waitFor();
  await simple.reload();
  await simple.getByRole("button", { name: "Review finished work" }).waitFor();
  assert.equal(local.builds[0].plan.requirements[1].status, "skip");
  assert.equal(local.builds[0].plan.decisions.length, 0);
  assert.equal(local.attempts.length, 0);
  console.log("Local file, no questions or plates, skipped optional step and completion passed");
  await simple.close();
  assert.deepEqual(errors, []);
} finally { await browser.close(); }
