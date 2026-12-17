// Chrome and Firefox inject this function alone into the open page.
export interface PatreonPost {
  id: string;
  url: string;
  title: string;
  creator?: string;
  date?: string;
  dateLabel?: string;
  locked: boolean;
  partial?: boolean;
  files: Array<{ url: string; name: string; size?: string }>;
  links: Array<{ url: string; label: string }>;
  licenses: string[];
  merchantLabels: string[];
}
export interface PatreonPage { single: boolean; posts: PatreonPost[]; partial?: boolean }

export function readPatreon(expected: string): PatreonPage {
  const empty: PatreonPage = { single: false, posts: [] };
  let page: URL;
  try { page = new URL(location.href); } catch { return empty; }
  if (page.href !== expected || page.protocol !== "https:" ||
      !/^(?:www\.)?patreon\.com$/.test(page.hostname)) return empty;
  const clean = (raw?: string | null, limit = 200) => (raw ?? "").replace(/\s+/g, " ").trim().slice(0, limit);
  const shown = new WeakMap<Element, boolean>();
  const visible = (el: Element) => {
    if (el.closest('[hidden],[inert],[aria-hidden="true"],script,template,style')) return false;
    for (let node: Element | null = el; node; node = node.parentElement) {
      if (!shown.has(node)) {
        const style = getComputedStyle(node);
        shown.set(node, style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0");
      }
      if (!shown.get(node)) return false;
    }
    return true;
  };
  const postId = (url: URL) => {
    if (url.protocol !== "https:" || !/^(?:www\.)?patreon\.com$/.test(url.hostname)) return;
    return /^\/(?:cw\/)?(?:[^/]+\/)?posts\/(?:[^/]*-)?([1-9][0-9]{0,23})\/?$/.exec(url.pathname)?.[1];
  };
  const current = postId(page);
  const single = Boolean(current);
  const safeLink = (anchor: Element) => {
    const raw = anchor.getAttribute("href");
    if (!raw) return;
    try {
      const url = new URL(raw, page);
      if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.href.length > 2048) return;
      return url;
    } catch { return; }
  };
  const filePattern = /\.(?:stl|3mf|obj|ply|glb|gltf|step|stp|iges|igs|f3d|f3z|3dm|fbx|fcstd|sc|zip|7z|rar|tar(?:\.gz)?|tgz)$/i;
  const fileName = (anchor: Element) => clean(anchor.getAttribute("download") ||
    anchor.getAttribute("data-filename") || anchor.querySelector('[data-tag="attachment-name"]')?.textContent ||
    anchor.textContent, 255).replace(/[?#].*$/, "").replace(/\s*\(?\d+(?:[.,]\d+)?\s*[KMG]i?B\)?$/i, "");
  const inContent = '[data-tag="post-content"],[data-tag="post-content-content"],[data-tag="comments"],' +
    '[data-testid="comments"],[data-tag="content-card-comment-thread-container"],[data-tag="comment-row"],aside,nav,footer';
  const dateOf = (root: Element) => {
    const stamp = [...root.querySelectorAll('time[datetime],[data-tag="post-published-at"],[data-tag="post-date"]')]
      .find(el => visible(el) && !el.closest(inContent) && el.hasAttribute("datetime"));
    const raw = stamp?.getAttribute("datetime") ||
      (single ? document.querySelector('meta[property="article:published_time"]')?.getAttribute("content") : null);
    if (!raw || !/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(raw)) return;
    const day = raw.slice(0, 10);
    return Number.isNaN(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day ? undefined : day;
  };
  const makePost = (id: string, root: Element): PatreonPost | undefined => {
    const title = clean([...root.querySelectorAll('[data-tag="post-title"], [data-testid="post-title"], h1, h2, h3')]
      .find(el => visible(el) && !el.closest(inContent))?.textContent);
    if (!title) return;
    const canonical = [...root.querySelectorAll('a[data-tag="post-published-at"],a:has([data-tag="post-title"])')]
      .map(safeLink).find(url => url && postId(url) === id);
    const creatorSlug = /^\/(?:cw\/)?([^/]+)\/posts\//.exec(canonical?.pathname ?? page.pathname)?.[1];
    const account = [...root.querySelectorAll('a[href]')].find(anchor => {
      const link = safeLink(anchor);
      return creatorSlug && visible(anchor) && !anchor.closest(inContent) && link && /^(?:www\.)?patreon\.com$/.test(link.hostname) &&
        link.pathname.replace(/^\/cw\//, "/").toLowerCase() === "/" + creatorSlug.toLowerCase() && clean(anchor.textContent);
    });
    const named = [...root.querySelectorAll('[data-tag="creator-name"], [data-testid="creator-name"], [rel="author"]')]
      .find(el => visible(el) && !el.closest(inContent));
    const feedCreator = !single && page.pathname.startsWith("/cw/") ?
      [...document.querySelectorAll('[data-tag="creator-info-desktop"] a, [data-tag="creator-info-mobile"] a, header h1, main h1')]
        .find(el => visible(el) && clean(el.textContent) && !el.closest('article,[data-tag="post-card"]')) : undefined;
    const creator = clean(named?.textContent, 160) || clean(feedCreator?.textContent, 160) ||
      clean(account?.textContent, 160) || clean(creatorSlug, 160) || undefined;
    const locked = [...root.querySelectorAll('[data-tag="locked-post"],[data-testid="locked-post"],[data-locked="true"],[data-tag="locked-badge-button"],[data-tag="join-button"],[data-tag="buy-now-button"],.paywall-blur,a[href*="/join/"]')]
      .some(el => visible(el) && !el.closest(inContent));
    const dateLabel = clean([...root.querySelectorAll('[data-tag="post-published-at"],[data-tag="post-date"]')]
      .find(el => visible(el) && !el.closest(inContent))?.textContent, 80) || undefined;
    let partial = false;
    const files: PatreonPost["files"] = [];
    const links: PatreonPost["links"] = [];
    const licenses: string[] = [];
    const merchantLabels: string[] = [];
    for (const el of root.querySelectorAll('[data-tag="membership-tier"],[data-tag="post-tier"]')) {
      if (visible(el) && !el.closest(inContent)) { const label = clean(el.textContent, 160); if (label && merchantLabels.length < 6) merchantLabels.push(label); }
    }
    for (const el of root.querySelectorAll('[data-tag="post-license"],a[rel~="license"]')) {
      if (!visible(el) || el.closest(inContent)) continue;
      const href = safeLink(el);
      const value = href ? href.origin + href.pathname : clean(el.textContent, 240);
      if (value && licenses.length < 8 && !licenses.includes(value)) licenses.push(value);
    }
    for (const anchor of root.querySelectorAll('a[href]')) {
      if (!visible(anchor) || anchor.closest('[data-tag="comments"],[data-testid="comments"],[data-tag="content-card-comment-thread-container"],[data-tag="comment-row"],aside,nav,footer')) continue;
      const url = safeLink(anchor);
      if (!url || postId(url)) continue;
      const name = fileName(anchor);
      const isAttachment = anchor.matches('a[data-tag="attachment"],a[data-tag="post-attachment-link"],a[download],a[data-testid="attachment"]');
      const firstParty = /^(?:www\.)?patreon\.com$/.test(url.hostname) || /(?:^|\.)patreonusercontent\.com$/.test(url.hostname);
      const isModel = filePattern.test(name) || filePattern.test(url.pathname);
      if (!locked && isAttachment && firstParty && isModel && url.protocol === "https:" && !url.port) {
        if (files.length >= (single ? 200 : 32)) { partial = true; continue; }
        const size = clean(anchor.getAttribute("data-size") || anchor.querySelector('[data-tag="attachment-size"]')?.textContent, 40) || undefined;
        if (!files.some(file => file.url === url.href)) files.push({ url: url.href, name: filePattern.test(name) ? name : url.pathname.split('/').pop() || "Model file", size });
      } else if (!firstParty && !anchor.matches('[rel~="license"]')) {
        if (links.length >= 24) { partial = true; continue; }
        // The review tab needs the whole link to open it. Hub receives only the permanent post link.
        const target = url.href;
        if (!links.some(link => link.url === target)) links.push({ url: target, label: clean(anchor.textContent, 160) || url.hostname });
      }
    }
    return { id, url: `https://www.patreon.com/posts/${id}`, title, creator, date: dateOf(root), dateLabel, locked,
      files, links, licenses, merchantLabels, ...(partial ? { partial } : {}) };
  };
  if (single) {
    const title = [...document.querySelectorAll('[data-tag="post-title"],[data-testid="post-title"],main h1')]
      .find(el => visible(el) && !el.closest('aside,[data-tag="recommendations"],[data-tag="comments"]'));
    const root = title?.closest('article,[data-tag="post-card"],[data-tag="post-container"],#full-post-wrapper,main');
    const post = root && makePost(current!, root);
    return { single: true, posts: post ? [post] : [] };
  }
  const posts: PatreonPost[] = [];
  let remaining = 3 * 1024 * 1024;
  for (const root of document.querySelectorAll('article,[data-tag="post-card"],[data-testid="post-card"]')) {
    if (!visible(root) || root.closest('aside,nav,footer,[data-tag="recommendations"]')) continue;
    const identityLinks = [...root.querySelectorAll('[data-tag="post-title"] a[href],[data-testid="post-title"] a[href],a[data-tag="post-title"][href],a[data-tag="post-published-at"][href],a[data-tag="post-attachment-preview"][href]')]
      .filter(el => visible(el) && !el.closest(inContent));
    for (const title of root.querySelectorAll('[data-tag="post-title"],[data-testid="post-title"]')) {
      const anchor = title.closest("a[href]");
      if (anchor && visible(title) && !anchor.closest(inContent)) identityLinks.push(anchor);
    }
    const ids = new Set(identityLinks.map(el => safeLink(el)).map(url => url && postId(url)).filter((id): id is string => !!id));
    if (ids.size !== 1) continue;
    const id = [...ids][0]!;
    if (posts.some(post => post.id === id)) continue;
    const post = makePost(id, root);
    if (!post) continue;
    remaining -= new TextEncoder().encode(JSON.stringify(post)).byteLength;
    if (posts.length >= 100 || remaining < 0) return { single: false, posts, partial: true };
    posts.push(post);
  }
  return { single: false, posts };
}
