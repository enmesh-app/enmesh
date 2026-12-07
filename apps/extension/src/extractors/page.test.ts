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
      titles: ["Mount", "Mount - Catalog"],
      creators: ["Workshop"],
      merchantLabels: [],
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

  it("keeps merchant labels separate and does not apply a site extractor to unrelated hosts", () => {
    document.body.innerHTML = '<main><span data-tag="membership-tier">Commercial Merchant</span></main>';
    expect(extractPage(selectorsForPage(new URL("https://www.patreon.com/posts/mount-123")))
      .candidates?.merchantLabels).toEqual(["Commercial Merchant"]);
    expect(extractPage(selectorsForPage(new URL("https://patreon.com.example.test/posts/mount-123")))
      .candidates?.merchantLabels).toEqual([]);
  });
});
