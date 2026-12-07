import { browser, type SourcePage } from "./browser.js";

browser.action.onClicked.addListener(async (tab) => {
  const source: SourcePage = {};
  if (tab.url && /^https?:\/\//i.test(tab.url)) {
    source.url = tab.url;
    source.title = tab.title;
    if (tab.id !== undefined) {
      try {
        const [page] = await browser.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => ({
            title:
              document.querySelector('meta[property="og:title"]')?.getAttribute("content") ??
              document.title,
            url: location.href,
            creator: document.querySelector('meta[name="author"]')?.getAttribute("content") ?? undefined,
            cover:
              document.querySelector('meta[property="og:image"]')?.getAttribute("content") ?? undefined,
            download: Array.from(document.querySelectorAll<HTMLAnchorElement>("a[download]")).find(
              (link) => /\.(stl|3mf|obj|step|stp|zip|7z)(?:[?#]|$)/i.test(link.href),
            )?.href,
          }),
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
