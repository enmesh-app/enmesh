import { browser, webUrl, type SourcePage } from "./browser.js";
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
    }
  }
  const id = crypto.randomUUID();
  await browser.storage.session.set({ [id]: source });
  await browser.tabs.create({ url: browser.runtime.getURL(`popup.html#${id}`) });
});
