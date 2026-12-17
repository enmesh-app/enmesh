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
  const surroundingContent = 'aside, nav, footer, [data-tag="post-card"], [data-testid$="-card"], [data-testid="related-models"]';
  const visible = (item: Element) => {
    if (item.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
    if (item.checkVisibility) return item.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    for (let el: Element | null = item; el; el = el.parentElement) {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
    }
    return true;
  };
  const model = selectors.model;
  // Printables puts the byline inside its own user-card. Exclude surrounding
  // listings without dropping this card or reading the parent of a remix.
  const modelElements = (selector: string) => elements(selector).filter(item =>
    !item.closest('aside, nav, footer, .parent-models, .js-comment-and-rating, .rich_text_show, ' +
      '[data-testid="comments"], [data-testid="related-models"], [data-testid$="-card"]:not([data-testid="user-card"])') &&
    visible(item));
  const modelTexts = (selector: string) => modelElements(selector).map(item => item.textContent);
  const modelTitles = model ? modelElements(model.title) : [];
  const bylines = model ? [
    ...modelTexts(model.creator),
    ...modelTexts('main > [itemprop="author"], main > [rel~="author"]'),
  ] : texts(selectors.creator);
  const titles = metadata([
    ["site_title", model ? modelTitles.map(item => item.textContent) : texts(selectors.title)],
    ["heading", model ? modelTexts("main > h1") : []],
    ["open_graph_title", [content('meta[property="og:title"]')]],
    ["social_title", [content('meta[name="twitter:title"]')]],
    ["heading", model ? [] : [document.querySelector("main h1, h1")?.textContent]],
    ["tab_title", [document.title]],
  ], 200);
  const creators = metadata([
    ["site_creator", bylines],
    ["author_meta", [content('meta[name="author"]')]],
    ["marked_author", model ? [] : texts('main [itemprop="author"], main [rel~="author"]')],
  ], 160);
  const licenseElements = model
    ? modelElements(model.licenses + ', main > [itemprop="license"], main > [rel~="license"]')
    : [...elements(selectors.licenses), ...elements('main [itemprop="license"], main [rel~="license"]')];
  // MakerWorld uses the same panel markup for other sections, including recommendations.
  if (model?.licensePanel) {
    const owner = modelTitles[0]?.closest(".design-content-v2");
    for (const heading of modelElements(model.licensePanel)) {
      if (!owner || heading.closest(".design-content-v2") !== owner || heading.closest(".tab-anchor")) continue;
      if (!/^licen[cs]e$/i.test(heading.textContent?.trim() ?? "")) continue;
      const links = heading.nextElementSibling?.querySelectorAll('a[href*="creativecommons.org/"]') ?? [];
      licenseElements.push(...Array.from(links).slice(0, 80).filter(visible));
    }
  }
  licenseElements.push(...elements('head link[rel~="license"]'));
  const licenses = values([
    ...licenseElements.flatMap((item) => [
      item.getAttribute("href") ?? item.getAttribute("content"),
      item.textContent,
    ]),
    content('meta[name="license"]'),
  ], 240);
  // Related listings can use the same tier selectors as the model page.
  const modelBoundary = "main, #main, article, [itemscope]";
  const merchantTitle = elements(selectors.merchant?.title).find((title) => !title.closest(surroundingContent));
  const merchantOwner = merchantTitle?.closest(modelBoundary);
  const merchantLabels = merchantOwner
    ? values(elements(selectors.merchant?.labels)
      .filter((element) => element.closest(modelBoundary) === merchantOwner && !element.closest(surroundingContent))
      .map((element) => element.textContent), 160)
      .filter((label) => /\b(?:merchant|commercial (?:tier|license|prints?)|sell\b.{0,60}\bprints?)\b/i.test(label))
    : [];
  // Only list visible direct links. Never click site controls or probe URLs for sizes.
  const files = new Map<string, { name?: string; size?: string }>();
  const direct = urlOf(location.href);
  if (direct && filePattern.test(direct.pathname) && direct.href.length <= 4096) files.set(direct.href, {});
  const links = new Set([...elements(selectors.attachmentLinks), ...elements("a[download]"),
    ...Array.from(document.querySelectorAll("a[href]")).slice(0, 3000)]);
  for (const item of links) {
    const url = urlOf(item.getAttribute("href"));
    if (!url || url.href.length > 4096 || files.has(url.href)) continue;
    const name = clean(item.getAttribute("download"), 255);
    if (!filePattern.test(url.pathname) && !filePattern.test(name ?? "") &&
        !(selectors.attachmentLinks && item.matches(selectors.attachmentLinks))) continue;
    if (item.closest(surroundingContent) || !visible(item)) continue;
    const size = item.textContent?.match(/\b[\d.,]+\s*(?:[KMGT]i?B|bytes?)\b/i)?.[0];
    const bytes = item.getAttribute("data-size");
    files.set(url.href, { name, size: size || (bytes && /^\d{1,12}$/.test(bytes) ? bytes + " bytes" : undefined) });
    if (files.size >= 200) break;
  }
  const downloads = [...files.keys()];
  const available = (item: Element) => !item.closest(surroundingContent) && visible(item);
  const usesPageDownload = !downloads.length && (
    elements(selectors.downloadControl).some(available) ||
    elements(selectors.primaryAction).some(item => available(item) && /^download\b/i.test(item.textContent?.trim() ?? ""))
  );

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
    fileHints: [...files.values()],
    usesPageDownload,
    licenses,
    merchantLabels,
    candidates: { titles, creators },
  };
}
