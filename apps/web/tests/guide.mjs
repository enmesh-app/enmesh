import assert from "node:assert/strict";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
const errors = [];
const url = process.env.GUIDE_SOURCE || "https://www.printables.com/model/123-fixture";
const files = ["Front_panelV16.stl", "FrontPanelV16.3mf", "ATX_Front_Panel_v16.f3d",
  "ATX_Chassis_v13.stl", "ATX_Chassis_v13.3mf", "ATX_Chassis_v13.f3d"];
const records = [
  { url, section: "description", coverage: "complete", items: [
    { id: "a", kind: "heading", text: "Changes" },
    { id: "b", kind: "paragraph", text: "Update 10/25/21 - More space for the latch." },
    { id: "c", kind: "paragraph", text: "Warning: use the short screws on the front panel." },
    { id: "d", kind: "bullet", text: "4 M3 screws" },
    { id: "e", kind: "number", text: "Fit the panel." },
  ] },
  { url: url.includes("makerworld.com") ? url : url + "/files", section: "files", coverage: "complete", items: files.map(text =>
    ({ kind: "file", text, id: text, format: text.split(".").pop() })) },
  { url: url.includes("makerworld.com") ? url : url + "/comments", section: "replies", coverage: "partial", items: [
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
    const profiles = { version: 4, capturedAt: "2026-12-01T12:00:00Z", source: {
      url, section: "profiles", coverage: "partial", items: [
        { kind: "profile", text: "Fix v11", authorRole: "contributor", id: "test", plateCount: 3 },
      ],
    } };
    const builds = [];
    const attempts = [];
    const queue = [];
    const requests = [];
    page.on("request", r => { if (r.url().includes("/api/")) requests.push(r.url()); });
    await page.route("**/api/v1/hardware", route => route.fulfill({ json: { items: [], history: [] } }));
    await page.route("**/api/v1/print-batches", route => route.fulfill({ json: { items: [] } }));
    await page.route("**/api/v1/print-queue", route => route.fulfill({ json: { items: queue } }));
    await page.route("**/api/v1/print-queue/*", route => {
      const input = route.request().postDataJSON();
      const id = route.request().url().split("/").pop();
      attempts.find(a => a.queueId === id).status = input.status;
      queue.find(q => q.id === id).status = input.status;
      return route.fulfill({ json: {} });
    });
    await page.route("**/api/v1/model-sets/*/guide/*/queue", route => {
      const input = route.request().postDataJSON();
      const attempt = { ...input, buildId: builds[0].id, status: "queued", number: 1, queueId: input.id,
        outputs: input.outputs.map(o => ({ ...o, name: "Cover", digest: "hash151" })),
        updatedAt: new Date().toISOString(), usable: [] };
      attempts.push(attempt);
      queue.push({ id: attempt.id, fileEntryId: attempt.fileId, status: "queued", quantity: attempt.copies });
      return route.fulfill({ json: attempt });
    });
    await page.route("**/api/v1/model-sets/*/guide/*/outcome", route => {
      const input = route.request().postDataJSON();
      const attempt = attempts.find(a => a.id === input.attemptId);
      Object.assign(attempt, input);
      queue.find(q => q.id === attempt.queueId).status = input.status;
      return route.fulfill({ json: attempt });
    });
    await page.route("**/api/v1/model-sets/*/guide/builds", route => {
      const input = route.request().postDataJSON();
      const saved = { ...input, revision: input.revision + 1, updatedAt: new Date().toISOString() };
      const index = builds.findIndex(b => b.id === saved.id);
      if (index >= 0) builds.splice(index, 1);
      builds.unshift(saved);
      return route.fulfill({ json: saved });
    });
    await page.route("**/api/v1/model-sets/*/guide", route => route.fulfill({ json: {
      records: url.includes("makerworld.com") ? [...records, profiles] : records, builds, attempts, files: Array.from({ length: 152 }, (_, i) => ({
        id: "abbc7fb6-de59-4112-9428-" + String(i).padStart(12, "0"),
        filename: i === 151 ? files[0] : "part_" + i + ".stl", format: "stl", sha256: "hash" + i,
      })),
    } }));
    await page.goto("http://127.0.0.1:15423/tests/guide.html");
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Build name").fill("First build");
    const calls = requests.length;
    await dialog.getByRole("button", { name: "Draft build plan" }).click();
    await dialog.getByLabel("Include M3 screws").check();
    assert.equal(await dialog.getByRole("article").filter({ hasText: "4 M3 screws" }).getByLabel("Quantity").inputValue(), "4");
    await dialog.getByText("Replies for context only · 1").click();
    await dialog.getByText("Direct question · Use the spare plate?").filter({ visible: true }).waitFor();
    assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth &&
      [...el.querySelectorAll("article")].every(e => e.scrollWidth <= e.clientWidth + 1)), true);
    if (process.env.GUIDE_IMAGES) await page.screenshot({ path: process.env.GUIDE_IMAGES + "/plan-" + width + ".png" });
    await dialog.getByRole("button", { name: "Back", exact: true }).click();
    assert.equal(requests.length, calls);
    assert.equal(builds.length, 0);
    await dialog.getByRole("button", { name: "Create build" }).click();
    await dialog.getByRole("button", { name: "Match to part" }).first().click();
    await dialog.getByLabel("Part", { exact: true }).fill("Chassis");
    await dialog.getByLabel("Version", { exact: true }).fill("v13");
    await dialog.getByRole("button", { name: "Confirm match" }).click();
    await dialog.getByText(/Your match · v13/).waitFor();
    await page.reload();
    await dialog.getByText(/Your match · v13/).waitFor();
    await dialog.getByRole("button", { name: "Remove match" }).click();
    await dialog.getByText(/^Unassigned/).first().waitFor();
    assert.deepEqual(builds[0].plan.matches, []);
    const click = name => dialog.getByRole("button", { name, exact: true }).click();
    const fill = (name, value) => dialog.getByLabel(name, { exact: true }).fill(value);
    const apply = async () => {
      await click("Review changes");
      await click("Apply changes");
      await dialog.getByRole("button", { name: "Add item" }).waitFor();
    };
    await click("Add decision");
    await fill("Question", "Location");
    await fill("Alternatives, one per line", "Inside\nOutside");
    await apply();
    await dialog.getByText("Choose or edit").click();
    await dialog.getByLabel("Outside").check();
    await fill("My reason", "Garden");
    await click("Review answer");
    await click("Apply changes");
    await click("Add item");
    await fill("Name", "Cover");
    await fill("Filter available files", "Front_panel");
    await dialog.getByRole("combobox", { name: "Selected file" }).click();
    await page.getByRole("option", { name: files[0] }).click();
    await fill("Storage location", "Blue bin");
    await fill("Required", "2");
    await click("Review changes");
    await click("Back");
    assert.equal(await dialog.getByLabel("Storage location").inputValue(), "Blue bin");
    assert.equal(await dialog.getByLabel("Required", { exact: true }).inputValue(), "2");
    assert.equal(await dialog.getByRole("combobox", { name: "Selected file" }).innerText(), files[0]);
    await apply();
    await click("Plan a plate");
    await click("Cancel");
    assert.equal(attempts.length, 0);
    await click("Plan a plate");
    await dialog.getByRole("combobox", { name: "File to queue" }).click();
    await page.getByRole("option", { name: files[0] }).click();
    await fill("Plate name or number", "Plate 10");
    await fill("Cover · 2 remaining", "2");
    await click("Add to queue");
    await click("Mark as printing");
    await click("Partial result");
    await fill("Cover · usable out of 2", "1");
    await click("Save usable quantities");
    await dialog.getByText(/1 on hand · 2 required · 1 to print/).waitFor();
    await click("Mark on hand");
    await dialog.getByText(/2 on hand · 2 required · 0 to print/).waitFor();
    await click("Add step");
    await fill("Name", "Attach cover");
    await dialog.getByText("Requires · 0").click();
    await dialog.getByRole("checkbox", { name: "Cover", exact: true }).check();
    await dialog.getByLabel("Optional", { exact: true }).check();
    await apply();
    await click("Skip");
    await dialog.getByRole("article").filter({ hasText: "Attach cover" }).getByRole("button", { name: "Edit", exact: true }).click();
    await dialog.getByLabel("Optional", { exact: true }).uncheck();
    await apply();
    assert.equal(builds[0].plan.requirements[1].status, "open");
    await click("Complete step");
    await click("Reopen step");
    await click("Complete step");
    await click("Compare two features");
    await fill("First feature", "Shaft");
    await fill("Second feature", "Bore");
    await fill("First feature (mm) · manual", "10");
    await fill("Second feature (mm) · manual", "10.3");
    await click("Save comparison");
    await dialog.getByText(/Tolerance unknown/).waitFor();
    await page.reload();
    await dialog.getByText(/Stored · Blue bin/).waitFor();
    assert.equal(builds[0].plan.requirements[0].fileId.endsWith("151"), true);
    assert.equal(builds[0].plan.requirements[1].status, "done");
    assert.equal(builds[0].plan.decisions[0].reason, "Garden");
    const before = structuredClone({ attempts, queue, plan: builds[0].plan });
    await click("Review plan suggestions");
    await dialog.getByLabel("Include Fit the panel.").check();
    await click("Apply selected · 1");
    await dialog.getByRole("heading", { name: "Fit the panel." }).waitFor();
    const after = builds[0].plan;
    assert.deepEqual({ attempts, queue, plan: { ...after, requirements: after.requirements.slice(0, -1) } }, before);
    await click("Review plan suggestions");
    assert.equal(await dialog.getByLabel("Include Fit the panel.").count(), 0);
    await click("Back");
    const beforeCopy = requests.length;
    await click("Copy plan");
    await fill("New build name", "Plan preview");
    await dialog.getByLabel("Keep answer for Location").uncheck();
    await dialog.getByText("Review items and steps").click();
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
    await click("Back");
    assert.equal(requests.length, beforeCopy);
    assert.equal(builds.length, 1);
    await dialog.getByText("New build", { exact: true }).click();
    await fill("Build name", "Second build");
    await click("Create build");
    await dialog.getByText("Second build", { exact: true }).waitFor();
    assert.equal(builds[0].plan.requirements.length, 0);
    assert.equal(builds[1].plan.requirements[1].status, "done");
    const summary = dialog.getByText("Designer replies · 1");
    await summary.focus();
    await page.keyboard.press("Enter");
    await dialog.getByText(/Question for context only/).waitFor();
    await dialog.getByText("Listed on site · 6").click();
    if (url.includes("makerworld.com")) {
      await dialog.getByText("Print profiles · 1").click();
      await dialog.getByText("Print profile · Another maker").waitFor();
      await dialog.getByText("3 plates", { exact: true }).waitFor();
    }
    await dialog.getByText("Available in Hub · 152").click();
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
