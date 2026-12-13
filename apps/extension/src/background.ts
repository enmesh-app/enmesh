import { browser, webUrl, type SourcePage } from "./browser.js";
import { projectKey, GuideSourceSchema } from "@enmesh/shared";
import { readPrintables } from "./extractors/printables.js";
import { extractPage } from "./extractors/page.js";
import { selectorsForPage } from "./extractors/sites.js";

browser.action.onClicked.addListener(async (tab) => {
  const source: SourcePage = {};
  if (tab.url && /^https?:\/\//i.test(tab.url)) {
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
      if (projectKey(tab.url)?.startsWith("printables:")) {
        try {
          const [page] = await browser.scripting.executeScript({
            target: { tabId: tab.id }, func: readPrintables, args: [tab.url],
          });
          const guide = GuideSourceSchema.safeParse(page?.result);
          if (guide.success && new TextEncoder().encode(JSON.stringify(guide.data)).length < 510 * 1024) {
            source.guide = guide.data;
          }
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
    delete source.guide;
    await browser.storage.session.set({ [id]: source });
  }
  await browser.tabs.create({ url: browser.runtime.getURL(`popup.html#${id}`) });
});
