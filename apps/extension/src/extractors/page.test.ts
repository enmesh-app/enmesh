// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from "vitest";
import { inferCaptureLicense } from "./licensing.js";
import { extractPage } from "./page.js";
import { selectorsForPage } from "./sites.js";

beforeEach(() => {
  document.head.innerHTML = "";
  document.body.innerHTML = "";
});

describe("Capture page extractors", () => {
  const cc = "https://creativecommons.org/licenses/";
  const personal = { usageRights: "personal_only", licenseSpdx: "CC-BY-NC-4.0" };
  const unknown = { usageRights: "unverified", licenseSpdx: "UNKNOWN" };

  it.each(["", "/files"])("reads the Printables model instead of its remix parent on /model/123%s", suffix => {
    document.head.innerHTML = '<title>Adapter by Mira | Download free STL model | Printables.com</title>' +
      '<meta property="og:title" content="Adapter by Mira | Printables.com">';
    document.body.innerHTML = `
      <div data-testid="model-detail-header"><h1>Adapter - Mk. 2</h1></div>
      <div class="detail-content"><div class="user-info">
        <a class="user-card" data-testid="user-card" href="/@mira">
          <div>23</div><div class="name-and-handle"><div class="name"><span>Mira</span></div>
            <div class="handle">@mira</div></div>
        </a>
      </div></div>
      <div class="tab-content"><div class="match-editor-width" ${suffix ? 'data-testid="model-files"' : ""}>
        <div class="parent-models"><a href="/@other" rel="author">Other</a>
          <a rel="license" href="${cc}by/4.0/">CC-BY-4.0</a></div>
        <h2>License</h2><p>
          <a rel="license" href="http://creativecommons.org/licenses/by-nc/4.0/"><img alt="License"></a>
          <a rel="license" href="http://creativecommons.org/licenses/by-nc/4.0/">Creative Commons</a>
        </p>
      </div></div>`;
    const page = extractPage(selectorsForPage(new URL("https://www.printables.com/model/123" + suffix)));
    expect(page).toMatchObject({ title: "Adapter - Mk. 2", creator: "Mira" });
    expect(page.candidates?.creators).toEqual([{ value: "Mira", source: "site_creator" }]);
    expect(inferCaptureLicense(page.licenses!)).toEqual(personal);
  });

  it("uses the MakerWorld header and license panel, ignoring profiles, comments and recommendations", () => {
    document.head.innerHTML = '<title>Case (XL) - Free 3D Print Model - MakerWorld</title>';
    document.body.innerHTML = `<main>
      <div class="js-comment-and-rating"><a href="/en/@other" itemprop="author">Commenter</a>
        <a rel="license" href="${cc}by/4.0/">CC-BY-4.0</a></div>
      <div class="profile-module-box"><a href="/en/@profile">Profile author</a></div>
      <div class="design-content-v2">
        <div class="design-detail-header"><div class="title-for-share translated-text">Case (XL)</div>
          <div class="person-wrap"><a class="user_link" href="/en/@maker">Maker</a></div></div>
        <div class="module-box-group"><div class="MuiBox-root"><h3>License</h3>
          <div><div><a href="${cc}by-nc/4.0/">Creative Commons Attribution-Noncommercial</a></div></div></div>
          <div class="MuiBox-root"><h3>Ideas for you</h3><div><a href="${cc}by/4.0/">Other</a></div></div>
        </div>
      </div></main>`;
    const page = extractPage(selectorsForPage(new URL("https://makerworld.com/en/models/123")));
    expect(page).toMatchObject({ title: "Case (XL)", creator: "Maker" });
    expect(page.candidates?.creators).toEqual([{ value: "Maker", source: "site_creator" }]);
    expect(inferCaptureLicense(page.licenses!)).toEqual(personal);
  });

  it("only takes a MakerWorld license from the model that owns the heading", () => {
    const panel = (code: string) => `<div class="module-box-group"><div class="MuiBox-root">
      <h3>License</h3><div><a href="${cc}${code}/4.0/">Creative Commons</a></div>
    </div></div>`;
    const read = () => extractPage(selectorsForPage(new URL("https://makerworld.com/en/models/123")));
    document.body.innerHTML = `<main>
      <div class="design-content-v2">
        <div class="design-detail-header"><div class="title-for-share">Case</div></div>
        <div class="tab-anchor"><h3>Ideas for you</h3>${panel("by")}</div>
      </div>
      <div class="design-content-v2">${panel("by")}</div>
    </main>`;
    expect(inferCaptureLicense(read().licenses!)).toEqual(unknown);
    document.querySelector(".design-content-v2")!.insertAdjacentHTML("beforeend", panel("by-nc"));
    expect(inferCaptureLicense(read().licenses!)).toEqual(personal);
  });

  it.each(["https://www.printables.com/model/123", "https://makerworld.com/en/models/123"])(
    "leaves missing or conflicting evidence open for review on %s", url => {
      const read = () => extractPage(selectorsForPage(new URL(url)));
      document.body.innerHTML = `<main><h1>Stand</h1>
        <section><a href="/@other" rel="author">Another maker</a>
          <a rel="license" href="${cc}by-nc/4.0/">Personal</a></section>
        <aside><a href="/en/@other">Related maker</a></aside>
      </main>`;
      expect(read().creator).toBeUndefined();
      expect(inferCaptureLicense(read().licenses!)).toEqual(unknown);
      document.querySelector("main")!.insertAdjacentHTML("beforeend",
        `<a rel="license" href="${cc}by-nc/4.0/"></a><a rel="license" href="${cc}by/4.0/"></a>`);
      expect(read().licenses).toHaveLength(2);
      expect(inferCaptureLicense(read().licenses!)).toEqual(unknown);
    },
  );

  it("reads MyMiniFactory model details and identifies its authenticated file picker", () => {
    document.head.innerHTML = '<meta property="og:image" content="https://example.test/beetle.png">';
    document.body.innerHTML = `
      <section id="main">
        <h1 class="obj-title hide-for-large-up">Fixture Beetle</h1>
        <div class="user-download-container">
          <div class="rowUserInfo">
            <div class="designerWordFlex">
              <p class="txt-obj-medium"><a href="/users/maker">Fixture Creator</a></p>
            </div>
          </div>
          <button class="downloadButton">Download</button>
        </div>
        <a href="/object-licensing">Standard Digital File Store License</a>
      </section>
    `;
    const page = extractPage(selectorsForPage(new URL("https://www.myminifactory.com/object/3d-print-fixture")));
    expect(page).toMatchObject({
      title: "Fixture Beetle",
      creator: "Fixture Creator",
      cover: "https://example.test/beetle.png",
      downloads: [],
      usesPageDownload: true,
    });
    expect(page.licenses).toContain("Standard Digital File Store License");
    expect(inferCaptureLicense(page.licenses!)).toEqual({
      usageRights: "unverified",
      licenseSpdx: "UNKNOWN",
    });
  });

  it.each([
    ["https://www.printables.com/model/123-mount", '<span data-testid="print-detail-title">Mount</span><a href="/@maker">Creator</a>', "/mount.stl"],
    ["https://makerworld.com/en/models/123-mount", '<span data-testid="model-title">Mount</span><a href="/en/@maker">Creator</a>', "/mount.3mf"],
    ["https://www.thingiverse.com/thing:123", '<span data-testid="thing-name">Mount</span><a href="/maker/designs">Creator</a>', "/download:5"],
    ["https://www.patreon.com/posts/mount-123", '<span data-tag="post-title">Mount</span><span data-tag="creator-name">Creator</span>', "/attachments/123"],
    ["https://cults3d.com/en/3d-model/tool/mount", '<span itemprop="name">Mount</span><a href="/en/users/maker">Creator</a>', "/mount.step"],
    ["https://www.myminifactory.com/object/3d-print-mount-123", '<span data-testid="object-title">Mount</span><a href="/users/maker">Creator</a>', "/mount.rar"],
    ["https://www.myminifactory.com/tribes/maker/posts/123", '<span data-testid="tribe-post-title">Mount</span><a href="/users/maker">Creator</a>', "/mount.7z"],
    ["https://thangs.com/designer/maker/3d-model/mount-123", '<span data-testid="model-title">Mount</span><a href="/designer/maker">Creator</a>', "/mount.zip"],
    ["https://github.com/maker/mount/releases/tag/v1", '<h1>Mount</h1><div class="release-header"><a data-hovercard-type="user">Creator</a></div>', "/maker/mount/releases/download/v1/mount.stl"],
  ])("reads a visible model and attachment on %s", (page, metadata, attachment) => {
    const base = new URL(page);
    document.head.innerHTML = `<base href="${page}"><meta property="og:image" content="/cover.webp">`;
    document.body.innerHTML = `<main>${metadata}
      <a href="${attachment}?signed=fixture" data-tag="attachment">Model file</a></main>`;
    expect(extractPage(selectorsForPage(base))).toMatchObject({
      title: "Mount",
      creator: "Creator",
      cover: new URL("/cover.webp", base).href,
      download: new URL(`${attachment}?signed=fixture`, base).href,
    });
  });

  it("collects generic metadata and deduplicates safe model links", () => {
    document.head.innerHTML = `
      <base href="https://example.test/catalog/">
      <title>Mount - Catalog</title>
      <meta property="og:title" content="Mount">
      <meta name="author" content="Workshop">
      <meta property="og:image" content="../cover.png">
    `;
    document.body.innerHTML = `
      <main>
        <a href="../mount.stl">Mount</a>
        <a href="../mount.stl">Duplicate</a>
        <a href="https://example.test/files/variants.zip?signature=fixture">Variants</a>
        <a href="javascript:alert('fake.stl')">Invalid link</a>
        <a href="https://user:secret@example.test/fake.stl">Embedded credentials</a>
        <a rel="license" href="https://creativecommons.org/licenses/by-nc/4.0/">CC-BY-NC-4.0</a>
      </main>
    `;
    const page = extractPage(selectorsForPage(new URL("https://example.test/catalog/")));
    expect(page.downloads).toEqual([
      "https://example.test/mount.stl",
      "https://example.test/files/variants.zip?signature=fixture",
    ]);
    expect(page.cover).toBe("https://example.test/cover.png");
    expect(page.candidates).toEqual({
      titles: [{ value: "Mount", source: "open_graph_title" }, { value: "Mount - Catalog", source: "tab_title" }],
      creators: [{ value: "Workshop", source: "author_meta" }],
    });
    expect(inferCaptureLicense(page.licenses!)).toEqual({
      usageRights: "personal_only",
      licenseSpdx: "CC-BY-NC-4.0",
    });
  });

  it("does not assign commercial rights based on public badges or tier names", () => {
    expect(inferCaptureLicense(["Standard Digital File License"])).toEqual({
      usageRights: "personal_only", licenseSpdx: "PROPRIETARY-PERSONAL",
    });
    expect(inferCaptureLicense(["CC-BY-4.0", "Commercial subscription"])).toEqual({
      usageRights: "unverified", licenseSpdx: "CC-BY-4.0",
    });
    for (const evidence of [
      ["Merchant tier"],
      ["CC BY-NC"],
      ["CC-BY-NC-4.0", "CC-BY-4.0"],
      ["https://example.test/creativecommons.org/licenses/by-nc/4.0/"],
    ]) {
      expect(inferCaptureLicense(evidence)).toEqual({
        usageRights: "unverified", licenseSpdx: "UNKNOWN",
      });
    }
  });

  it("keeps a model byline and a page author distinguishable", () => {
    document.head.innerHTML = '<meta name="author" content="Site staff">';
    document.body.innerHTML = '<main><span itemprop="author">Model designer</span></main>';
    const page = extractPage(selectorsForPage(new URL("https://www.printables.com/model/123")));
    expect(page.candidates?.creators).toEqual([
      { value: "Model designer", source: "site_creator" }, { value: "Site staff", source: "author_meta" },
    ]);
  });

  it("bounds candidate text and keeps the first source when the same value appears twice", () => {
    document.head.innerHTML = '<meta property="og:title" content="Mount">';
    document.body.innerHTML = '<main><h1>Mount</h1><span data-tag="creator-name">' +
      'A'.repeat(250) + '</span></main>';
    const page = extractPage(selectorsForPage(new URL("https://www.patreon.com/posts/mount-123")));
    expect(page.candidates).toEqual({
      titles: [{ value: "Mount", source: "site_title" }],
      creators: [{ value: 'A'.repeat(160), source: "site_creator" }],
    });
  });

  it("keeps only current-model merchant labels for local review", () => {
    document.body.innerHTML = `<main>
      <aside><h2 data-tag="post-title">Related model</h2><span data-tag="post-tier">Other Merchant</span></aside>
      <article>
        <h1 data-tag="post-title">Mount</h1>
        <span data-tag="post-tier">Commercial Merchant</span>
        <span data-tag="membership-tier">Member download</span>
        <div data-tag="post-card"><span data-tag="post-tier">Other Commercial Tier</span></div>
      </article>
      <article><span data-tag="post-tier">Another Merchant</span></article>
    </main>`;
    const labels = (url: string) => extractPage(selectorsForPage(new URL(url))).merchantLabels;
    expect(labels("https://www.patreon.com/posts/mount-123")).toEqual(["Commercial Merchant"]);
    expect(labels("https://www.patreon.com/creator/membership")).toEqual([]);
    expect(labels("https://patreon.com.example.test/posts/mount-123")).toEqual([]);
  });
});

it("offers visible attachments with size hints and excludes hidden and related links", () => {
  document.body.innerHTML = `<main>
    <a href="/a.stl" download="leg.stl">Part, 2.5 MiB</a>
    <a href="/b.3mf" data-size="4200">Plate</a>
    <a hidden download href="/secret.zip">Hidden</a>
    <div style="display:none"><a href="/miss.stl">Unused</a></div>
    <div aria-hidden="true"><a href="/hidden.3mf">Hidden</a></div>
    <aside><a href="/remix.stl">Remix</a></aside>
    <button>Download all</button>
  </main>`;
  const source = extractPage({});
  expect(source.downloads?.map(url => new URL(url).pathname)).toEqual(["/a.stl", "/b.3mf"]);
  expect(source.fileHints).toEqual([{ name: "leg.stl", size: "2.5 MiB" }, { size: "4200 bytes" }]);
});
