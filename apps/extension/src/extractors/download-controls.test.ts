// @vitest-environment jsdom

import { beforeEach, expect, it } from "vitest";
import { extractPage } from "./page.js";
import { selectorsForPage } from "./sites.js";

const pages = [
  {
    url: "https://www.printables.com/model/123-mount/files",
    control: '<div class="detail-content"><div class="checkout-buttons"><button data-testid="show-download-files">Download files</button></div></div>',
    fileControl: '<div data-testid="model-files"><div class="download-item"><button data-testid="download-file">Download</button></div></div>',
  },
  {
    url: "https://makerworld.com/en/models/123-mount",
    control: '<div class="profile-module-box"><span class="primaryButton"><span>Download 3MF</span></span></div>',
    fileControl: '<div class="profile-module-box"><span class="primaryButton"><span>Download STL/CAD Files</span></span></div>',
  },
];

beforeEach(() => {
  document.head.innerHTML = "";
  document.body.innerHTML = "";
});

for (const page of pages) {
  const capture = (markup: string) => {
    document.head.innerHTML = `<base href="${page.url}">`;
    document.body.innerHTML = `<main>${markup}</main>`;
    return extractPage(selectorsForPage(new URL(page.url)));
  };

  it(`guides local file capture when ${new URL(page.url).hostname} has only a download control`, () => {
    for (const control of [page.control, page.fileControl]) {
      const source = capture(control);
      expect(source.downloads).toEqual([]);
      expect(source.usesPageDownload).toBe(true);
    }
  });

  it(`offers direct file links without the local file hint on ${new URL(page.url).hostname}`, () => {
    const source = capture(`${page.control}<a href="/mount.stl">Mount</a>`);
    expect(source.downloads).toEqual([new URL("/mount.stl", page.url).href]);
    expect(source.usesPageDownload).toBe(false);
  });

  it(`shows no download hint when ${new URL(page.url).hostname} has no download control`, () => {
    const source = capture("<h1>Mount</h1>");
    expect(source.downloads).toEqual([]);
    expect(source.usesPageDownload).toBe(false);
  });
}

it("requires the adjacent download menu when MakerWorld defaults to opening the slicer", () => {
  const selectors = selectorsForPage(new URL("https://makerworld.com/en/models/123-mount"));
  document.body.innerHTML = `<main><div class="profile-module-box">
    <span class="primaryButton"><span>Open in Bambu Studio</span></span>
    <div class="icon-box" hidden></div>
  </div></main>`;
  expect(extractPage(selectors).usesPageDownload).toBe(false);
  const menu = document.querySelector(".icon-box")!;
  menu.removeAttribute("hidden");
  let clicked = false;
  menu.addEventListener("click", () => { clicked = true; });
  expect(extractPage(selectors)).toMatchObject({ downloads: [], usesPageDownload: true });
  expect(clicked).toBe(false);
});
