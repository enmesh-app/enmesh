// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://www.patreon.com/posts/bonus-123"}
import { beforeEach, expect, it } from "vitest";
import { readPatreon } from "./patreon.js";

const href = "https://www.patreon.com/posts/bonus-123?view=feed";
const post = (id: string, access = "") => `<article data-tag="post-card"><a data-tag="post-published-at" href="/posts/bonus-${id}">Yesterday</a>
  <h2 data-tag="post-title">Bonus</h2><span data-tag="creator-name">Maker ${id}</span>
  <time datetime="2026-12-10T12:00:00Z">Dec 10</time><span data-tag="post-tier">${access}</span>
  <a data-tag="attachment" download="bonus.stl" href="https://www.patreon.com/file?h=private&amp;m=${id}">bonus.stl</a>
  <a href="https://example.test/file?token=secret">Files on another host</a>
  <a rel="license" href="https://creativecommons.org/licenses/by-nc/4.0/">License</a>
  </article>`;

beforeEach(() => { document.head.innerHTML = ""; document.body.innerHTML = ""; });

it("reads a visible post and keeps temporary download URLs on the page", () => {
  history.replaceState(null, "", href);
  document.body.innerHTML = `<main>${post("123", "Member bonus")}</main>`;
  expect(readPatreon(location.href)).toEqual({ single: true, posts: [{
    id: "123", url: "https://www.patreon.com/posts/123", title: "Bonus", creator: "Maker 123",
    date: "2026-12-10", dateLabel: "Yesterday", locked: false, files: [{
      url: "https://www.patreon.com/file?h=private&m=123", name: "bonus.stl", size: undefined,
    }], links: [{ url: "https://example.test/file?token=secret", label: "Files on another host" }],
    licenses: ["https://creativecommons.org/licenses/by-nc/4.0/"], merchantLabels: ["Member bonus"],
  }] });
});

it("reads separate accessible posts from a feed without treating suggestions as owned posts", () => {
  history.replaceState(null, "", "https://www.patreon.com/cw/maker/posts");
  document.body.innerHTML = `<main>${post("123", "Trial")}${post("456", "One-time purchase")}</main>
    <aside>${post("789")}</aside><div hidden>${post("999")}</div>`;
  const result = readPatreon(location.href);
  expect(result.single).toBe(false);
  expect(result.posts.map(item => [item.id, item.merchantLabels[0]])).toEqual([
    ["123", "Trial"], ["456", "One-time purchase"],
  ]);
});

it("reads a creator-path post and visible Patreon attachment without a download attribute", () => {
  history.replaceState(null, "", "https://www.patreon.com/BABAZORRAS/posts/bonus-176676505?l=en-GB");
  document.body.innerHTML = `<div id="full-post-wrapper"><div data-tag="post-card">
    <h1 data-tag="post-title">Extra part</h1><a href="https://www.patreon.com/BABAZORRAS">Maker</a>
    <div data-tag="post-attachments"><a data-tag="post-attachment-link" href="/file?h=176676505&amp;m=42">part.3mf</a></div>
    <div data-tag="content-card-comment-thread-container"><a href="https://external.test/comment">Comment</a></div>
  </div></div>`;
  expect(readPatreon(location.href).posts[0]).toMatchObject({ id: "176676505", creator: "Maker", files: [
    { name: "part.3mf", url: "https://www.patreon.com/file?h=176676505&m=42" },
  ], links: [] });
});

it("uses the card identity and ignores a different post link in content", () => {
  history.replaceState(null, "", "https://www.patreon.com/cw/onepagerules/posts");
  document.body.innerHTML = `<div data-tag="creator-info-desktop"><a href="/onepagerules">One Page Rules</a></div>
    <div data-tag="post-card">
      <a data-tag="post-title" href="/onepagerules/posts/bonus-123">Bonus</a>
      <a data-tag="post-published-at" href="/onepagerules/posts/bonus-123">29 November</a>
      <div data-tag="post-attachments"><a data-tag="post-attachment-link" href="/file?h=123&amp;m=1">bonus.stl</a></div>
      <div data-tag="post-content"><a href="/onepagerules/posts/other-456">Related post</a></div>
      <div data-tag="comment-row"><a href="/onepagerules/posts/other-789">Comment</a></div>
    </div>`;
  expect(readPatreon(location.href).posts).toMatchObject([{ id: "123", creator: "One Page Rules",
    date: undefined, dateLabel: "29 November", files: [{ name: "bonus.stl" }] }]);
  expect(readPatreon(location.href).posts).toHaveLength(1);
  document.querySelector('[data-tag="post-card"]')!.insertAdjacentHTML("beforeend",
    '<a data-tag="post-published-at" href="/onepagerules/posts/other-456">Conflicting identity</a>');
  expect(readPatreon(location.href).posts).toEqual([]);
});

it("keeps locked posts visible but does not expose their attachment as a choice", () => {
  history.replaceState(null, "", "https://www.patreon.com/home");
  document.body.innerHTML = `<main>${post("123").replace('<article data-tag="post-card">',
    '<article data-tag="post-card"><span data-tag="locked-post">Join to unlock</span>')}</main>`;
  expect(readPatreon(location.href).posts[0]).toMatchObject({ locked: true, files: [] });
});

it("does not capture login, unrelated hosts, invisible files or changed pages", () => {
  history.replaceState(null, "", href);
  document.body.innerHTML = `<main><article data-tag="post-container"><h1 data-tag="post-title">Bonus</h1>
    <a data-tag="attachment" href="https://evil.test/file.stl" download="bad.stl">Wrong host</a>
    <a hidden data-tag="attachment" href="https://www.patreon.com/file?token=secret" download="hidden.stl">Hidden</a>
    <a data-tag="attachment" href="javascript:alert(1)" download="code.stl">Code</a>
  </article></main>`;
  expect(readPatreon(location.href).posts[0]?.files).toEqual([]);
  expect(readPatreon("https://www.patreon.com/posts/bonus-456").posts).toEqual([]);
  history.replaceState(null, "", "https://www.patreon.com/login");
  expect(readPatreon(location.href).posts).toEqual([]);
});
