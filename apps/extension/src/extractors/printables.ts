import type { GuideSource, SourceItem } from "@enmesh/shared";

// This function runs by itself in the active tab. Do not close over module state.
export function readPrintables(expected: string): GuideSource | undefined {
  const page = new URL(location.href);
  if (page.href !== expected || !/^\/(?:[a-z]{2}\/)?model\/\d+[^/]*(?:\/(?:files|comments(?:\/\d+)?))?\/?$/.test(page.pathname)) return;
  const url = page.origin + page.pathname;
  let partial = false;
  const clean = (text?: string | null, max = 4000) => {
    const value = (text ?? "").replace(/\s+/g, " ").trim();
    if (value.length > max) partial = true;
    return value.slice(0, max);
  };
  const safe = (el?: Element | null) => {
    const raw = el?.getAttribute("href");
    if (!raw || raw.startsWith("#")) return;
    try {
      const href = new URL(raw, url);
      if (!/^https?:$/.test(href.protocol) || href.username || href.password) return;
      let result = href.origin + href.pathname;
      if (href.protocol === "https:" && /^(?:(?:www|m)\.)?youtube\.com$/.test(href.host) && href.pathname === "/watch") {
        const video = href.searchParams.get("v");
        if (!video || !/^[A-Za-z0-9_-]{11}$/.test(video)) return;
        result += "?v=" + video;
      }
      if (result.length <= 2048) return result;
    } catch { /* Unusable link. */ }
  };
  const ids = new Map<string, number>();
  const identity = (key: string) => {
    const base = clean(key, 580);
    const n = (ids.get(base) ?? 0) + 1;
    ids.set(base, n);
    return n === 1 ? base : base + "#" + n;
  };
  const date = (el: Element | null) => clean(el?.getAttribute("datetime") ??
    el?.getAttribute("title") ?? el?.querySelector("[title]")?.getAttribute("title"), 100) || undefined;
  const visible = (el: Element) => !el.closest('[hidden],[aria-hidden=true],template,script,style,[inert]');
  const loading = '[aria-busy=true], .load-more, .show-more, .pagination, [aria-expanded=false]';
  if (/\/files\/?$/.test(page.pathname)) {
    const root = document.querySelector('[data-testid="model-files"]');
    const items: Extract<SourceItem, {kind: "file" | "folder"}>[] = [];
    if (root) {
      partial = !!root.querySelector(loading);
      for (const row of root.querySelectorAll(".folder-item, .download-item")) {
        if (!visible(row)) continue;
        if (items.length >= 1500) { partial = true; break; }
        let folder = "";
        for (let parent = row.parentElement?.closest(".folder-item"); parent; parent = parent.parentElement?.closest(".folder-item")) {
          folder = clean(parent.querySelector(":scope > header .folder-name")?.textContent, 250) + "/" + folder;
        }
        folder = clean(folder.slice(0, -1), 500);
        if (row.matches(".folder-item")) {
          const text = clean(row.querySelector(":scope > header .folder-name")?.textContent, 250);
          if (!text || !row.querySelector(".download-item")) partial = true;
          if (text) items.push({ kind: "folder", id: identity("folder:" + folder + "/" + text), folder: folder || undefined, text });
          continue;
        }
        const name = row.querySelector("h5.name-on-desktop,h5");
        const stem = clean(name?.querySelector(".shrink")?.textContent ?? name?.firstChild?.textContent, 400);
        const format = clean(name?.querySelector(".badge, .format-color")?.textContent, 32).toLowerCase();
        if (!stem || !format) { partial = true; continue; }
        const text = stem.toLowerCase().endsWith("." + format) ? stem : stem + "." + format;
        const stamp = clean(row.querySelector(".file-info")?.textContent?.split("|")[1], 100);
        items.push({ kind: "file", id: identity("file:" + (row.id || folder + "/" + text)),
          text, folder: folder || undefined, format, date: stamp || undefined });
      }
    }
    return { section: "files", url, items, coverage: partial ? "partial" : items.length ? "complete" : "unavailable" };
  }
  if (/\/comments(?:\/\d+)?\/?$/.test(page.pathname)) {
    const designer = safe(document.querySelector(".user-info a[data-testid=user-card]"));
    const items: Extract<SourceItem, {kind: "reply"}>[] = [];
    const boxes = document.querySelectorAll(".tab-content .comment-thread [data-testid=comment-box]");
    const account = (el: Element) => safe(el.querySelector(".post-header a.username"));
    const body = (el: Element) => {
      const copy = el.querySelector(".comment-text")?.cloneNode(true) as Element | undefined;
      copy?.querySelectorAll("script,style,.mention-link,[hidden]").forEach(node => node.remove());
      return clean(copy?.textContent);
    };
    if (designer && designer.startsWith(page.origin + "/@")) {
      for (const box of boxes) {
        if (!visible(box) || !box.classList.contains("child") || account(box) !== designer) continue;
        if (items.length >= 500) break;
        const text = body(box);
        if (!text) continue;
        const stamp = box.querySelector("a.post-timestamp");
        const link = safe(stamp);
        const id = link?.match(/\/comments\/(\d+)$/)?.[1];
        const reviewContext = /^(yes|no|yep|nope|correct|exactly|sure|right|indeed|it (is|does)|that works)\b/i.test(text) ||
          (text.split(" ").length <= 4 && !/^(thanks?|thank you|cheers)\b/i.test(text));
        let question: string | undefined;
        if (reviewContext) {
          const thread = box.closest(".comment-thread");
          const parent = thread?.querySelector(":scope > .comment-box:not(.child)");
          const mention = safe(box.querySelector(".comment-text a.mention-link"));
          // A flattened thread does not establish which sibling a reply answers.
          if (parent && parent.nextElementSibling === box && (!mention || mention === account(parent))) {
            const context = body(parent);
            if (context.length <= 500 && /^[^?]*\?$/.test(context)) question = context;
          }
        }
        items.push({ kind: "reply", id: identity("reply:" + (id || text)), text,
          date: date(stamp) || clean(stamp?.textContent, 100) || undefined,
          url: id ? link : undefined, reviewContext, question });
      }
    }
    const empty = !boxes.length && !!document.querySelector(".tab-content .empty-comments, [data-testid=comments-empty]");
    // Printables loads more threads on scroll. The current view cannot prove completeness.
    return { section: "replies", url, items, coverage: empty ? "empty" : boxes.length ? "partial" : "unavailable" };
  }
  const root = document.querySelector(".tab-content > .match-editor-width > .user-inserted");
  const items: Extract<SourceItem, {kind: "heading" | "paragraph" | "bullet" | "number" | "row"}>[] = [];
  if (root) {
    partial = !!root.querySelector(loading);
    const selector = "h1,h2,h3,h4,h5,h6,p,li,tr,pre,figcaption,blockquote";
    for (const el of root.querySelectorAll(selector)) {
      if (!visible(el) || el.parentElement?.closest("tr") || (el.matches("p") && el.closest("li,blockquote"))) continue;
      if (items.length >= 1500) { partial = true; break; }
      const copy = el.cloneNode(true) as Element;
      const row = el.matches("tr");
      copy.querySelectorAll("script,style,template,[hidden],[aria-hidden=true]").forEach(node => node.remove());
      if (row) copy.querySelectorAll("li,p").forEach(node => { node.before(" "); node.after(" "); });
      else copy.querySelectorAll("ol,ul").forEach(node => node.remove());
      copy.querySelectorAll("br").forEach(node => node.replaceWith(" "));
      const text = clean(row ? [...copy.children].map(cell => cell.textContent?.trim()).join(" | ") : copy.textContent);
      if (!text) continue;
      const links = [];
      for (const anchor of copy.querySelectorAll("a[href]")) {
        const href = safe(anchor);
        if (links.length >= 16) { partial = true; break; }
        if (href) links.push({ label: clean(anchor.textContent, 250) || "Link", url: href });
      }
      const heading = /^H[1-6]$/.test(el.tagName);
      let depth = heading ? Number(el.tagName[1]) : 0;
      for (let p = el.parentElement; p && p !== root; p = p.parentElement) if (p.matches("ol,ul")) depth++;
      const kind = heading ? "heading" : row ? "row" : el.matches("li") ?
        el.parentElement?.matches("ol") ? "number" : "bullet" : "paragraph";
      items.push({ id: identity("block:" + (el.id || items.length)), kind, text,
        links: links.length ? links : undefined, depth: Math.min(depth, 20), date: date(el.querySelector("time")) });
    }
  }
  return { section: "description", url, items, coverage: partial ? "partial" : items.length ? "complete" : "unavailable" };
}
