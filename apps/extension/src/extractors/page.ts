import type { CaptureCandidateSource } from "@enmesh/shared";
import type { SourcePage } from "../browser.js";
import type { PageSelectors } from "./sites.js";

// Chromium serializes this function when it injects it into the active tab.
export function extractPage(selectors: PageSelectors): SourcePage {
  const filePattern = /\.(?:stl|3mf|obj|ply|glb|gltf|step|stp|iges|igs|f3d|f3z|3dm|fbx|fcstd|sc|zip|7z|rar|tar|tgz|tar\.gz)$/i;
  const clean = (value: string | null | undefined, maxLength: number) =>
    value?.trim().replace(/\s+/g, " ").slice(0, maxLength);
  const values = (candidates: Array<string | null | undefined>, maxLength: number) =>
    [...new Set(candidates.map((value) => clean(value, maxLength))
      .filter((value): value is string => Boolean(value)))].slice(0, 6);
  const metadata = (groups: Array<[CaptureCandidateSource, Array<string | null | undefined>]>, maxLength: number) => {
    const candidates = new Map<string, { value: string; source: CaptureCandidateSource }>();
    for (const [source, entries] of groups) {
      for (const entry of entries) {
        const value = clean(entry, maxLength);
        if (value && !candidates.has(value)) candidates.set(value, { value, source });
        if (candidates.size === 6) return [...candidates.values()];
      }
    }
    return [...candidates.values()];
  };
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
  const titles = metadata([
    ["site_title", texts(selectors.title)],
    ["open_graph_title", [content('meta[property="og:title"]')]],
    ["social_title", [content('meta[name="twitter:title"]')]],
    ["heading", [document.querySelector("main h1, h1")?.textContent]],
    ["tab_title", [document.title]],
  ], 200);
  const creators = metadata([
    ["site_creator", texts(selectors.creator)],
    ["author_meta", [content('meta[name="author"]')]],
    ["marked_author", texts('main [itemprop="author"], main [rel~="author"]')],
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
  // Related listings can use the same tier selectors as the model page.
  const modelBoundary = "main, #main, article, [itemscope]";
  const surroundingContent = 'aside, nav, footer, [data-tag="post-card"], [data-testid$="-card"], [data-testid="related-models"]';
  const merchantTitle = elements(selectors.merchant?.title).find((title) => !title.closest(surroundingContent));
  const merchantOwner = merchantTitle?.closest(modelBoundary);
  const merchantLabels = merchantOwner
    ? values(elements(selectors.merchant?.labels)
      .filter((element) => element.closest(modelBoundary) === merchantOwner && !element.closest(surroundingContent))
      .map((element) => element.textContent), 160)
      .filter((label) => /\b(?:merchant|commercial (?:tier|license|prints?)|sell\b.{0,60}\bprints?)\b/i.test(label))
    : [];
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

  // Reuse pixels from the open page without making a new request to a page-supplied URL.
  const cover = urlOf(content('meta[property="og:image"]') ?? content('meta[name="twitter:image"]'))?.href;
  let thumbnail: string | undefined;
  const image = cover && Array.from(document.images).find(img =>
    img.complete && img.naturalWidth && (img.src === cover || img.currentSrc === cover));
  if (image) {
    try {
      const canvas = document.createElement("canvas");
      const scale = Math.min(1, 480 / Math.max(image.naturalWidth, image.naturalHeight));
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        thumbnail = canvas.toDataURL("image/webp", 0.85);
      }
    } catch { /* Cross-origin images need an explicit preview request. */ }
  }

  return {
    url: location.href,
    title: titles[0]?.value,
    creator: creators[0]?.value,
    cover, thumbnail,
    download: downloads[0],
    downloads,
    usesPageDownload: Boolean(selectors.downloadControl &&
      document.querySelector(selectors.downloadControl)),
    licenses,
    merchantLabels,
    candidates: { titles, creators },
  };
}
