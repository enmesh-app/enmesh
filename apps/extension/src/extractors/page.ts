import type { SourcePage } from "../browser.js";
import type { PageSelectors } from "./sites.js";

// Chromium serializes this function when it injects it into the active tab.
export function extractPage(selectors: PageSelectors): SourcePage {
  const filePattern = /\.(?:stl|3mf|obj|ply|glb|gltf|step|stp|iges|igs|f3d|f3z|3dm|fbx|fcstd|sc|zip|7z|rar|tar|tgz|tar\.gz)$/i;
  const values = (candidates: Array<string | null | undefined>, maxLength: number) =>
    [...new Set(candidates.map((value) => value?.trim().replace(/\s+/g, " ").slice(0, maxLength))
      .filter((value): value is string => Boolean(value)))].slice(0, 6);
  const elements = (selector?: string) =>
    selector ? Array.from(document.querySelectorAll(selector)).slice(0, 80) : [];
  const texts = (selector?: string) => elements(selector).map((item) => item.textContent);
  const content = (selector: string) => document.querySelector(selector)?.getAttribute("content");
  const urlOf = (value?: string | null) => {
    if (!value) return undefined;
    try {
      const url = new URL(value, document.baseURI);
      return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url : undefined;
    } catch {
      return undefined;
    }
  };
  const titles = values([
    ...texts(selectors.title),
    content('meta[property="og:title"]'),
    content('meta[name="twitter:title"]'),
    document.querySelector("main h1, h1")?.textContent,
    document.title,
  ], 200);
  const creators = values([
    ...texts(selectors.creator),
    content('meta[name="author"]'),
    ...texts('main [itemprop="author"], main [rel~="author"]'),
  ], 160);
  const licenseElements = [
    ...elements(selectors.licenses),
    ...elements('main [itemprop="license"], main [rel~="license"], link[rel~="license"]'),
  ];
  const licenses = values([
    ...licenseElements.flatMap((item) => [
      item.getAttribute("href") ?? item.getAttribute("content"),
      item.textContent,
    ]),
    content('meta[name="license"]'),
  ], 240);
  const merchantLabels = values(texts(selectors.merchant), 160);
  const explicitLinks = [...elements(selectors.attachmentLinks), ...elements("a[download]")];
  const explicitUrls = explicitLinks.map((item) => {
    const url = urlOf(item.getAttribute("href"));
    return url && (filePattern.test(url.pathname) ||
      filePattern.test(item.getAttribute("download") ?? "") ||
      (selectors.attachmentLinks && item.matches(selectors.attachmentLinks))) ? url.href : undefined;
  });
  const otherUrls = Array.from(document.querySelectorAll("a[href]")).slice(0, 3000).flatMap((item) => {
    const url = urlOf(item.getAttribute("href"));
    return url && filePattern.test(url.pathname) ? [url.href] : [];
  });
  const direct = urlOf(location.href);
  const downloads = [...new Set([
    ...(direct && filePattern.test(direct.pathname) ? [direct.href] : []),
    ...explicitUrls.filter((url): url is string => Boolean(url)),
    ...otherUrls,
  ])].filter((url) => url.length <= 4096).slice(0, 12);

  return {
    url: location.href,
    title: titles[0],
    creator: creators[0],
    cover: urlOf(content('meta[property="og:image"]') ?? content('meta[name="twitter:image"]'))?.href,
    download: downloads[0],
    downloads,
    usesPageDownload: Boolean(selectors.downloadControl &&
      document.querySelector(selectors.downloadControl)),
    licenses,
    candidates: { titles, creators, merchantLabels },
  };
}
