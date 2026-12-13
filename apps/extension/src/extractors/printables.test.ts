// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://www.printables.com/model/123-mount"}
import { expect, it } from "vitest";
import { GuideSourceSchema, projectKey } from "@enmesh/shared";
import { readPrintables } from "./printables.js";

function read(path: string, markup: string) {
  history.replaceState(null, "", "/model/123-mount" + path);
  document.body.innerHTML = '<div class="tab-content">' + markup + '</div>';
  return GuideSourceSchema.parse(readPrintables(location.href));
}

it("preserves source order, nested lists, dates and safe links without browser credentials", () => {
  const page = read("?token=secret", `<div class="match-editor-width"><div class="user-inserted">
    <h2>Updates</h2><p><time datetime="2025-04-10">April 10</time> Use Base_v2.stl
    <a href="/model/12-other?session=secret">upstream</a><a href="javascript:alert(0)">ignore</a></p>
    <ol><li>One<ul><li>Optional</li></ul></li></ol><table><tr><td>Braces</td><td><ol><li>Fit</li><li>Tighten</li></ol></td></tr></table>
    </div></div>`);
  expect(page.items.map(row => row.text)).toEqual(["Updates", "April 10 Use Base_v2.stl upstreamignore", "One", "Optional", "Braces | Fit Tighten"]);
  expect(page.items[1]).toMatchObject({ date: "2025-04-10", links: [{ label: "upstream", url: "https://www.printables.com/model/12-other" }] });
  expect(page.items[3]).toMatchObject({ kind: "bullet", depth: 2 });
  expect(JSON.stringify(page)).not.toContain("secret");
  expect(projectKey(page.url)).toBe(projectKey(page.url + "/comments"));
  expect(projectKey(page.url)).not.toBe(projectKey("https://www.printables.com/model/12-other"));
  expect(projectKey("https://printables.com.example.test/model/123")).toBeUndefined();
  expect(readPrintables(page.url + "/files")).toBeUndefined();
});

it("preserves tutorial IDs only on a known video host and drops access tokens", () => {
  const page = read("", `<div class="match-editor-width"><div class="user-inserted"><p>
    <a href="https://www.youtube.com/watch?v=Aaa1234_9-b&amp;token=private#secret">Lesson</a>
    <a href="https://other.test/watch?v=Aaa1234_9-b">Other</a>
    </p></div></div>`);
  expect(page.items[0]).toMatchObject({ links: [
    { label: "Lesson", url: "https://www.youtube.com/watch?v=Aaa1234_9-b" },
    { label: "Other", url: "https://other.test/watch" },
  ] });
  expect(GuideSourceSchema.safeParse({ ...page, url: "https://www.youtube.com/watch?v=Aaa1234_9-b" }).success).toBe(false);
});

it("lists 68 files only after both folders open and ignores mobile duplicates", () => {
  const files = (n: number) => Array.from({length:n}, (_,i) => `<div class="download-item">
    <h5><div class="shrink">size-${i}-v1.1</div><span class="badge${i ? " format-color" : ""}">${i ? "3mf" : "stl"}</span></h5>
    <h5>mobile</h5><div class="file-info">1 MB | June 1, 2023</div></div>`).join("");
  const folder = (name: string, n: number) => `<div class="folder-item"><header><div class="folder-name">${name}</div></header>${files(n)}</div>`;
  const page = (n: number) => read("/files", '<div data-testid="model-files">' + folder("A", n) + folder("B", 5) + files(7) + '</div>');
  expect(page(0).coverage).toBe("partial");
  const all = page(56);
  expect(all.coverage).toBe("complete");
  expect(all.items.filter(row => row.kind === "file")).toHaveLength(68);
  expect(all.items[1]).toMatchObject({ format: "stl" });
  expect(all.items[56]).toMatchObject({ folder: "A", text: "size-55-v1.1.3mf", date: "June 1, 2023" });
  expect(page(56)).toEqual(all);
});

it("uses designer identity, saves one necessary direct question, and separates missing discussions", () => {
  const box = (author: string, content: string, id: number, child = true) =>
    `<div data-testid="comment-box" class="comment-box ${child ? "child" : ""}"><div class="post-header">
     <a class="username" href="/@${author}">Same Name</a></div><div class="comment-text">${content}</div>
     <a class="post-timestamp" title="2025-01-01" href="/model/123-mount/comments/${id}">yesterday</a></div>`;
  const qa = '<div class="user-info"><a data-testid="user-card" href="/@designer"></a></div><div class="comment-thread">' +
    box("member","Does that include the base?",1,false) + box("designer","Yes.",2) +
    box("different","Other person",3) + box("designer","No",4) + box("designer","Thanks!",5) + '</div>';
  const page = read("/comments", qa);
  expect(page.coverage).toBe("partial");
  expect(page.items).toHaveLength(3);
  expect(page.items[0]).toMatchObject({ text: "Yes.", question: "Does that include the base?", reviewContext: true,
    url: "https://www.printables.com/model/123-mount/comments/2", date: "2025-01-01" });
  expect(page.items[1]).toMatchObject({ reviewContext: true });
  expect(page.items[1]).not.toHaveProperty("question", expect.any(String));
  expect(JSON.stringify(page)).not.toContain("Other person");
  expect(read("/comments", '<div aria-busy="true"></div>').coverage).toBe("unavailable");
  expect(read("/comments", '<div data-testid="comments-empty"></div>').coverage).toBe("empty");
});
