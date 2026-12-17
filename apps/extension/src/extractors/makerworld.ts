import type { GuideSource, SourceItem } from "@enmesh/shared";

// Chrome injects only this function into the current document.
export function readMakerWorld(expected: string): GuideSource[] {
  const page = new URL(location.href);
  if (page.href !== expected || !/^https:\/\/(?:www\.)?makerworld\.com$/.test(page.origin) ||
      !/^\/(?:[a-z]{2}(?:-[a-zA-Z]{2})?\/)?models\/\d+(?:-[^/]*)?\/?$/.test(page.pathname)) return [];
  const url = page.origin + page.pathname;
  const hidden = '[hidden],[inert],[aria-hidden=true],template,script,style';
  const visible = (el: Element) => !el.closest(hidden) && getComputedStyle(el).display !== "none";
  const clean = (s?: string | null) => (s ?? "").replace(/\s+/g, " ").trim();
  const textOf = (el?: Element | null, separateLists = false) => {
    const copy = el?.cloneNode(true) as Element | undefined;
    copy?.querySelectorAll(hidden + ",.reply-symbol,.edited").forEach(node => node.remove());
    if (separateLists) copy?.querySelectorAll("ul,ol").forEach(node => node.remove());
    else copy?.querySelectorAll("li,p").forEach(node => { node.before(" "); node.after(" "); });
    copy?.querySelectorAll("br").forEach(node => node.replaceWith(" "));
    return clean(copy?.textContent);
  };
  const ids = new Map<string, number>();
  function identity(key: string) {
    const base = key.slice(0, 580);
    const n = (ids.get(base) ?? 0) + 1;
    ids.set(base, n);
    return n === 1 ? base : base + "#" + n;
  }

  // A profile popover can also contain a rich-text editor.
  const root = [...document.querySelectorAll(".tab-anchor:not(.js-comment-and-rating) .rich_text_show")]
    .find(el => visible(el) && !el.closest(".profile-module-box,.js-comment-and-rating") &&
      el.parentElement?.previousElementSibling?.matches("h2,h3,h4"));
  const blocks: Extract<GuideSource, { section: "description" }>["items"] = [];
  let partial = !!root?.querySelector('[aria-busy=true],[aria-expanded=false],img,iframe');
  for (const el of root?.querySelectorAll("h1,h2,h3,h4,h5,h6,p,li,tr,pre,figcaption,blockquote") ?? []) {
    if (!visible(el) || el.parentElement?.closest("tr") || (el.matches("p") && el.closest("li,blockquote"))) continue;
    if (blocks.length === 1500) { partial = true; break; }
    const text = el.matches("tr") ? [...el.children].map(cell => textOf(cell)).join(" | ") : textOf(el, true);
    if (!text) continue;
    const links = [];
    for (const anchor of el.querySelectorAll("a[href]")) {
      if (!visible(anchor)) continue;
      if (links.length >= 16) { partial = true; break; }
      try {
        const href = new URL(anchor.getAttribute("href")!, url);
        if (!/^https?:$/.test(href.protocol) || href.username || href.password) continue;
        const video = href.searchParams.get("v");
        const suffix = /^https:\/\/(?:(?:www|m)\.)?youtube\.com$/.test(href.origin) && href.pathname === "/watch"
          && video && /^[\w-]{11}$/.test(video) ? "?v=" + video : "";
        const target = href.origin + href.pathname + suffix;
        if (target.length <= 2048) links.push({ label: textOf(anchor).slice(0, 250) || "Link", url: target });
      } catch { /* Ignore invalid links. */ }
    }
    if (text.length > 4000) partial = true;
    const kind = /^H\d$/.test(el.tagName) ? "heading" : el.matches("tr") ? "row" :
      el.matches("li") ? el.parentElement?.matches("ol") ? "number" : "bullet" : "paragraph";
    blocks.push({ id: identity("block:" + (el.id || blocks.length)), kind, text: text.slice(0, 4000),
      links: links.length ? links : undefined });
  }

  // The narrow and wide layouts can both exist. Only read one profile list.
  const panels = [...document.querySelectorAll(".profile-module-box")].filter(visible);
  const panel = panels.find(el => el.getBoundingClientRect().height > 0) ?? panels[0];
  const profiles: Extract<SourceItem, { kind: "profile" }>[] = [];
  const total = Number(panel?.querySelector("h4")?.textContent?.match(/\((\d+)\)/)?.[1]);
  for (const card of panel?.querySelectorAll(".bordered") ?? []) {
    if (!visible(card) || profiles.length >= 500) continue;
    const details = card.firstElementChild?.lastElementChild;
    const title = textOf(details?.firstElementChild);
    if (!title || title.length > 4000) continue;
    // The author line follows the metrics; the final section lists materials.
    // Do not mistake a material label for a role or infer a role without an author.
    const byline = details?.children[2];
    const parts = byline ? [...byline.children] : [];
    const hasAuthor = parts[0]?.matches("img") && parts[1]?.matches("span") && !!textOf(parts[1]);
    const badges = hasAuthor ? parts.slice(2).map(part => textOf(part)) : [];
    const authorRole = badges.length === 1 && badges[0] === "Designer" ? "designer" :
      badges.length === 0 && hasAuthor ? "contributor" : "unknown";
    const plates = [...card.querySelectorAll("span")].map(span => textOf(span).match(/^(\d{1,4}) plates?$/i)?.[1]).find(Boolean);
    const profileId = card.getAttribute("data-profile-id")?.match(/^\d{1,24}$/)?.[0];
    // A selection hash belongs only to the active card. Do not use it to identify other profiles.
    const id = identity("profile:" + (profileId ? "id:" + profileId : authorRole + ":" + title));
    profiles.push({ id, kind: "profile", text: title, authorRole, profileId, plateCount: Number(plates) || undefined });
  }

  const account = (link?: Element | null) => {
    const href = link?.getAttribute("href");
    if (!href) return;
    try {
      const who = new URL(href, url);
      if (who.origin === page.origin) return who.pathname.match(/^\/(?:[\w-]+\/)?(@[^/]+)(?:\/upload)?\/?$/)?.[1];
    } catch { /* No reliable account. */ }
  };
  const comments = document.querySelector(".js-comment-and-rating");
  // Only trust the byline beside the model title. A missing byline must
  // not turn the first commenter or a related model into the designer.
  const byline = (a: Element) => {
    let node: Element | null = a;
    for (let i = 0; i < 7 && node; i++, node = node.parentElement) {
      const title = clean(node.previousElementSibling?.textContent);
      if (title && clean(document.title).startsWith(title + " - ")) return true;
    }
    return false;
  };
  const creators = new Set([...document.querySelectorAll(".person-wrap a.user_link")].filter(a =>
    visible(a) && !a.closest(".js-comment-and-rating,.profile-module-box,.rich_text_show") && byline(a)).map(account));
  const designer = creators.size === 1 ? [...creators][0] : undefined;
  const replies: Extract<SourceItem, { kind: "reply" }>[] = [];
  const message = (row: Element) => textOf(row.querySelector(".leftTime")?.parentElement?.previousElementSibling);
  for (const row of comments?.querySelectorAll(".reply_item") ?? []) {
    if (!designer || !visible(row) || replies.length >= 500 ||
        account(row.querySelector(".person-wrap a.user_link")) !== designer) continue;
    const text = message(row);
    if (!text || text.length > 4000) continue;
    const date = textOf(row.querySelector(".leftTime")).match(/^\d{4}-\d\d-\d\d \d\d:\d\d$/)?.[0];
    const reviewContext = /^(yes|no|yep|nope|correct|exactly|sure|right|indeed|it (is|does)|that works)\b/i.test(text) ||
      (text.split(" ").length <= 4 && !/^(thanks?|thank you|cheers)\b/i.test(text));
    const parent = row.parentElement?.previousElementSibling;
    let question: string | undefined;
    if (reviewContext && !row.previousElementSibling && !row.querySelector(".reply-symbol") &&
        parent && visible(parent) && !parent.querySelector(".reply_item") && parent.querySelector(".user_link")) {
      const context = message(parent);
      if (context.length <= 500 && /^[^?？]*[?？]$/.test(context)) question = context;
    }
    // Several replies can share a minute. Without a permalink, never overwrite
    // another reply just because it has the same timestamp.
    replies.push({ kind: "reply", id: identity("reply:" + (row.id || (date ?? "") + ":" + text)), text, date, reviewContext, question });
  }
  return [
    { section: "description", url, items: blocks, coverage: !blocks.length ? "unavailable" : partial ? "partial" : "complete" },
    { section: "profiles", url, items: profiles, coverage: !profiles.length ? "unavailable" : profiles.length === total ? "complete" : "partial" },
    { section: "replies", url, items: replies, coverage: designer && comments?.querySelector(".user_link") ? "partial" : "unavailable" },
  ];
}
