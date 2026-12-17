// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://makerworld.com/en/models/123-example"}
import { expect, it } from "vitest";
import { BuildPlanSchema, corrections, GuideSourceSchema, projectKey, reviewSources } from "@enmesh/shared";
import { readMakerWorld } from "./makerworld.js";

const url = "https://makerworld.com/en/models/123-example";
const person = (id: string) => '<div class="person-wrap"><a class="user_link" href="/en/@' + id + '">Same name</a></div>';
const card = (title: string, role = "", count = 3) => '<div class="bordered"><div><div>preview</div><div><div>' + title +
  '</div><div><span>' + count + ' Plates</span></div><div><img><span>Profile author</span>' + role +
  '</div><div></div><div><div>PETG 1469 g</div></div></div></div></div>';
const reply = (who: string, text: string, child = true) => '<div class="' + (child ? "reply_item" : "") + '">' +
  person(who) + '<div><div><div>' + text + '</div></div><div><div class="leftTime">2026-01-05 12:00</div></div></div></div>';
function read(markup: string) {
  history.replaceState(null, "", url + "?session=secret#profileId-88");
  document.title = "Organizer - Free 3D Print Model - MakerWorld";
  document.body.innerHTML = markup;
  return readMakerWorld(location.href).map(row => GuideSourceSchema.parse(row));
}

it("separates profiles, parts and the designer without relying on display names or the selected profile", () => {
  const pages = read('<div>Organizer</div>' + person("designer") +
    '<div class="tab-anchor"><h3>Description</h3><div><div class="rich_text_show">' +
    '<p>Update: use Rail_v2.stl <a href="/help?token=secret">Help</a><script>secret</script></p></div></div></div>' +
    '<div class="profile-module-box"><h4>Print Files (2)</h4>' +
    card("First", "<span>Designer</span>") + card("Fixed clearance v5") + '</div>' +
    '<div class="js-comment-and-rating">' + reply("someone", "Is it a new size?", false) + '<div>' +
    reply("designer/upload", "Yes") + reply("someone", "Ignore this") + reply("designer", "Correct") + '</div></div>');
  expect(pages[0]?.items[0]?.text).toBe("Update: use Rail_v2.stl Help");
  expect(pages[1]).toMatchObject({ coverage: "complete", items: [
    { kind: "profile", text: "First", authorRole: "designer", plateCount: 3 },
    { kind: "profile", text: "Fixed clearance v5", authorRole: "contributor" },
  ] });
  expect(pages[2]).toMatchObject({ coverage: "partial", items: [
    { text: "Yes", reviewContext: true, question: "Is it a new size?" }, { text: "Correct", reviewContext: true },
  ] });
  expect(pages[2]?.items[1]).not.toHaveProperty("question", expect.any(String));
  expect(JSON.stringify(pages)).not.toMatch(/secret|profileId-88|Ignore this/);
  const records = pages.map((source, i) => ({ version: i+1, capturedAt: "2026-12-13", source }));
  const data = { records, files: [] };
  expect([...corrections(data).values()].flat().map(r => r.revision)).toEqual(["v2"]);
  const plan = BuildPlanSchema.parse({ name: "Kitchen", baseline: 3 });
  history.replaceState(null, "", url + "#profileId-42");
  const again = readMakerWorld(location.href)[1]!;
  data.records.push({ version: 4, capturedAt: "2026-12-14", source: again });
  expect(reviewSources(data, plan).changes).toEqual([]);
  const updated = read('<div class="profile-module-box"><h4>Print Files (2)</h4>' + card("Fixed clearance v5", "", 4) + '</div>')[1]!;
  data.records.push({ version: 5, capturedAt: "2026-12-15", source: updated });
  expect(reviewSources(data, plan).changes).toMatchObject([{ after: { item: { kind: "profile", plateCount: 4 } } }]);
});

it("reads the profile author line rather than materials or other Designer labels", () => {
  const designer = card("Designer profile", "<span>Designer</span>");
  const ambiguous = card("Ambiguous profile", "<span>Designer</span><span>Other role</span>");
  const materialLabel = card("Material label").replace("PETG 1469 g", "Designer");
  const missingAuthor = card("Missing author", "<span>Designer</span>")
    .replace("<img><span>Profile author</span>", "<span>Profile author</span>");
  const pages = read('<div class="profile-module-box"><h4>Print Files (4)</h4>' +
    designer + ambiguous + materialLabel + missingAuthor + '</div>');
  expect(pages[1]).toMatchObject({ coverage: "complete", items: [
    { text: "Designer profile", authorRole: "designer" },
    { text: "Ambiguous profile", authorRole: "unknown" },
    { text: "Material label", authorRole: "contributor" },
    { text: "Missing author", authorRole: "unknown" },
  ] });
});

it("does not guess the byline or remove unseen replies and hidden profiles", () => {
  const pages = read('<div class="profile-module-box"><h4>Print Files (6)</h4>' + card("Draft") +
    '</div><div class="js-comment-and-rating">' + reply("someone", "Do not use") + '</div>');
  expect(pages[1]?.coverage).toBe("partial");
  expect(pages[2]).toMatchObject({ items: [], coverage: "unavailable" });
  expect(readMakerWorld(url)).toEqual([]);
  expect(projectKey(url)).toBe(projectKey("https://makerworld.com/de/models/123-title#profileId-2"));
  expect(projectKey(url)).not.toBe(projectKey("https://www.printables.com/model/123"));
  expect(projectKey("https://makerworld.com.invalid/en/models/123")).toBeUndefined();
});

it("keeps lists in whole replies and table cells and emits nested description items once", () => {
  const steps = "<ol><li>Fit the base</li><li>Attach the cap</li></ol>";
  const pages = read('<div>Organizer</div>' + person("designer") +
    '<div class="tab-anchor"><h3>Description</h3><div><div class="rich_text_show">' +
    '<table><tr><td>Steps</td><td>' + steps + '</td></tr></table>' +
    '<ul><li>Follow in order' + steps + '</li></ul></div></div></div>' +
    '<div class="js-comment-and-rating">' + reply("designer/upload", steps) + '</div>');
  expect(pages[0]?.items.map(item => item.text)).toEqual([
    "Steps | Fit the base Attach the cap", "Follow in order", "Fit the base", "Attach the cap",
  ]);
  expect(pages[2]?.items.map(item => item.text)).toEqual(["Fit the base Attach the cap"]);
});
