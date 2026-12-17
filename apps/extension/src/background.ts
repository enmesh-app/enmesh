import { browser, webUrl, type SourcePage } from "./browser.js";
import { projectKey, GuideSourceSchema } from "@enmesh/shared";
import { readMakerWorld } from "./extractors/makerworld.js";
import { readPrintables } from "./extractors/printables.js";
import { readPatreon } from "./extractors/patreon.js";
import { extractPage } from "./extractors/page.js";
import { selectorsForPage } from "./extractors/sites.js";

browser.action.onClicked.addListener(async (tab) => {
  const source: SourcePage = {};
  if (tab.url && /^https?:\/\/(www\.)?patreon\.com(?:[/:?#]|$)/i.test(tab.url)) {
    // Never flatten an account feed into a single model or keep its browsing URL.
    source.patreon = { single: false, posts: [] };
    if (tab.id !== undefined) {
      try {
        const [page] = await browser.scripting.executeScript({
          target: { tabId: tab.id }, func: readPatreon, args: [tab.url],
        });
        if (page?.result) source.patreon = page.result;
      } catch { /* A restricted or changing page must not fall back to generic links. */ }
    }
  } else if (tab.url && /^https?:\/\//i.test(tab.url)) {
    source.url = tab.url;
    source.title = tab.title;
    if (tab.id !== undefined) {
      try {
        const [page] = await browser.scripting.executeScript({
          target: { tabId: tab.id },
          func: extractPage,
          args: [selectorsForPage(webUrl(tab.url))],
        });
        Object.assign(source, page?.result);
      } catch {
        // A restricted tab can still open Capture. The user can select a local file.
      }
      const project = projectKey(tab.url);
      if (project) {
        try {
          const target = { tabId: tab.id };
          const pages = project.startsWith("makerworld:")
            ? (await browser.scripting.executeScript({ target, func: readMakerWorld, args: [tab.url] }))[0]?.result ?? []
            : [(await browser.scripting.executeScript({ target, func: readPrintables, args: [tab.url] }))[0]?.result];
          const valid = pages.flatMap(page => {
            const result = GuideSourceSchema.safeParse(page);
            return result.success && projectKey(result.data.url) === project &&
              new TextEncoder().encode(JSON.stringify(result.data)).length < 510 * 1024 ? [result.data] : [];
          });
          if (valid.length > 1) source.sections = valid;
          else source.guide = valid[0];
        } catch {
          // A page change or unsupported layout must not prevent file capture.
        }
      }
    }
  }
  const id = crypto.randomUUID();
  try {
    await browser.storage.session.set({ [id]: source });
  } catch {
    if (source.patreon) source.patreon = { single: false, posts: [] };
    delete source.guide;
    delete source.sections;
    await browser.storage.session.set({ [id]: source });
  }
  await browser.tabs.create({ url: browser.runtime.getURL(`popup.html#${id}`) });
});
