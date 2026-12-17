import { webUrl } from "./browser.js";
import { checkPatreonPosts, linkPatreonPost, type Connection } from "./client.js";
import type { PatreonPage, PatreonPost } from "./extractors/patreon.js";

const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const field = (id: string) => element<HTMLInputElement>(id);
const button = (id: string) => element<HTMLButtonElement>(id);
type SavedPost = Awaited<ReturnType<typeof checkPatreonPosts>>[number];

// Use relative dates only for local filtering. Never save a guessed day or year.
export function visibleDay(label: string | undefined, now: Date) {
  if (!label) return;
  const day = new Date(now);
  const relative = /^(\d+) (minute|hour|day)s? ago$/i.exec(label);
  const calendar = /^(?:([a-z]+) (\d{1,2})|(\d{1,2}) ([a-z]+))(?:,? (\d{4}))?$/i.exec(label);
  if (relative) {
    const n = Number(relative[1]);
    if (relative[2]?.toLowerCase() === "day") day.setDate(day.getDate() - n);
    else day.setTime(day.getTime() - n * (/hour/i.test(label) ? 3600000 : 60000));
  } else if (/^yesterday$/i.test(label)) day.setDate(day.getDate() - 1);
  else if (calendar) {
    const month = (calendar[1] || calendar[4]!).toLowerCase();
    const index = "january february march april may june july august september october november december"
      .split(" ").findIndex(name => name === month || name.slice(0, 3) === month);
    const date = Number(calendar[2] || calendar[3]);
    if (index === -1 || !date) return;
    day.setFullYear(Number(calendar[5] || now.getFullYear()), index, date);
    if (!calendar[5] && day > now) day.setFullYear(day.getFullYear() - 1);
    if (day.getMonth() !== index) return;
  } else if (!/^(today|just now)$/i.test(label)) return;
  if (Number.isNaN(day.getTime())) return;
  return [day.getFullYear(), String(day.getMonth() + 1).padStart(2, "0"), String(day.getDate()).padStart(2, "0")].join("-");
}

function modelUrl(connection: Connection, id: string) {
  const url = new URL("/models/" + id, connection.hub);
  url.searchParams.set("org_id", connection.workspaceId);
  return url.href;
}

function link(url: string, label: string) {
  const anchor = document.createElement("a");
  anchor.href = webUrl(url).href;
  anchor.textContent = label;
  anchor.target = "_blank";
  anchor.rel = "noreferrer";
  return anchor;
}

export function linkedRelease(connection: Connection) {
  const raw = field("patreon-link").value.trim();
  if (!raw) return;
  const url = webUrl(raw);
  const id = url.pathname.match(/^\/models\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\/?$/i)?.[1];
  const org = url.searchParams.get("org_id");
  if (url.origin !== connection.hub || !id || (org && org !== connection.workspaceId)) {
    throw new Error("Use the Model Set link from the selected Hub workspace.");
  }
  return id;
}

export function browsePatreon(page: PatreonPage, select: (post?: PatreonPost) => void) {
  const list = element("patreon-posts");
  const back = button("patreon-back");
  const check = button("patreon-check");
  const attach = button("patreon-attach");
  const status = element("patreon-status");
  const linkStatus = element("patreon-link-status");
  const release = field("patreon-link");
  const saved = new Map<string, SavedPost>();
  const opened = new Date();
  let connection: Connection | undefined;
  let active = page.single ? page.posts[0] : undefined;
  let generation = 0;
  let transferring = false;

  function filtered() {
    if (active) return [active];
    const creator = field("patreon-creator").value.trim().toLowerCase();
    const from = field("patreon-from").value;
    const to = field("patreon-to").value;
    return page.posts.filter(post => {
      const author = post.creator?.toLowerCase().replace(/\s/g, "");
      if (creator && !author?.includes(creator.replace(/\s/g, ""))) return false;
      if (!from && !to) return true;
      const date = post.date ?? visibleDay(post.dateLabel, opened);
      return date && (!from || date >= from) && (!to || date <= to);
    });
  }

  function savedLink(post: PatreonPost) {
    const match = saved.get(post.id);
    return match && connection ? link(modelUrl(connection, match.id), "Already saved") : undefined;
  }

  function row(post: PatreonPost) {
    const item = document.createElement("li");
    const info = document.createElement("div");
    const title = document.createElement("h3");
    title.textContent = post.title;
    const details = document.createElement("p");
    details.textContent = [post.creator, post.date ?? post.dateLabel ?? "Date unknown"].filter(Boolean).join(" · ");
    const state = document.createElement("span");
    state.textContent = post.locked ? "Locked" : post.files.length ? "Files · " + post.files.length : "Visit post";
    info.append(title, details, state);
    const existing = savedLink(post);
    if (existing) info.append(existing);
    item.append(info);
    if (!post.locked) {
      const review = document.createElement("button");
      review.type = "button";
      review.textContent = post.files.length ? "Review files" : "Review post";
      if (!post.files.length) review.className = "secondary";
      review.addEventListener("click", () => choose(post));
      item.append(review);
    } else {
      item.append(link(post.url, "Open post"));
    }
    return item;
  }

  function paint() {
    const visible = filtered();
    const canSearch = connection?.canFindCaptureProjects;
    element("patreon-link-label").hidden = !canSearch;
    element("patreon-limit").textContent = [
      page.partial && "Some posts did not fit. Narrow the feed on Patreon and reopen Capture.",
      page.posts.some(post => !post.date) && "Dates are approximate when Patreon omits the year or shows a relative time. Clear both dates to include unknown dates.",
    ].filter(Boolean).join(" ");
    check.hidden = !canSearch || !visible.length;
    check.disabled = transferring;
    element("patreon-privacy").textContent = !visible.length ? "" : canSearch
      ? "Only this check sends the listed post IDs to Hub. It saves no files."
      : "Pair a Capture key with project search to check saved posts.";
    list.replaceChildren(...(active ? [] : visible.map(row)));
    if (!visible.length) {
      status.textContent = !page.posts.length
        ? "No posts found. Sign in to Patreon, open Posts or an individual post, then select Capture again."
        : "No matching posts. Check the creator or clear the date range.";
    }
    if (!active) return;
    const existing = savedLink(active);
    element("patreon-saved").replaceChildren(...(existing ? [existing] : []));
    const target = saved.get(active.id)?.linkedModelSetId;
    attach.hidden = !existing || !canSearch || active.locked;
    if (target && connection && !release.value) release.value = modelUrl(connection, target);
  }

  function choose(post?: PatreonPost) {
    if (transferring) return;
    generation++;
    active = post;
    status.textContent = linkStatus.textContent = release.value = "";
    element("patreon-heading").textContent = post ? "Patreon post" : "Patreon posts";
    back.hidden = !post || page.single;
    element("patreon-filters").hidden = !!post || !page.posts.length;
    element("patreon-current").hidden = !post;
    if (post) {
      element<HTMLAnchorElement>("patreon-open").href = post.url;
      element("patreon-access").textContent = post.locked
        ? "This post is locked. Open it on Patreon to check access. Your earlier saves stay in Hub."
        : post.partial ? "Some attachments or links did not fit. Open the post to see them all, or choose Local files."
        : post.files.length ? "Review the attachments below. If access expires, reopen the post on Patreon."
        : "Open the post or a linked site to download the files. Then choose Local files below.";
      element("patreon-links").replaceChildren(...post.links.map(({ url, label }) => {
        const item = document.createElement("li");
        item.append(link(url, webUrl(url).host));
        if (label && !/^https?:/i.test(label)) item.append(" · " + label);
        return item;
      }));
      field("patreon-date").value = post.date ?? "";
      element("patreon-date-help").textContent = post.date ? "" :
        (post.dateLabel ? "Patreon shows “" + post.dateLabel + "”. " : "") + "Enter the date if you know it.";
    }
    select(post);
    paint();
  }

  for (const id of ["patreon-creator", "patreon-from", "patreon-to"]) {
    field(id).addEventListener("input", () => {
      generation++;
      status.textContent = "";
      paint();
    });
  }
  back.addEventListener("click", () => choose());
  check.addEventListener("click", async () => {
    if (!connection?.canFindCaptureProjects || transferring) return;
    const request = ++generation;
    const ids = filtered().map(post => post.id);
    check.disabled = true;
    status.textContent = "Checking this workspace…";
    try {
      const matches = await checkPatreonPosts(connection, ids);
      if (generation !== request) return;
      for (const id of ids) saved.delete(id);
      for (const match of matches) saved.set(match.postId, match);
      status.textContent = matches.length + " of " + ids.length + " posts saved in Hub.";
    } catch {
      if (generation === request) status.textContent = "Could not check saved posts. Check Hub and the project search permission.";
    } finally {
      if (generation === request) paint();
    }
  });
  attach.addEventListener("click", async () => {
    if (!active || !connection?.canFindCaptureProjects || transferring) return;
    const request = ++generation;
    attach.disabled = true;
    linkStatus.textContent = "Linking release…";
    try {
      const target = linkedRelease(connection);
      if (!target) throw new Error();
      await linkPatreonPost(connection, active.id, target);
      if (generation !== request) return;
      const match = saved.get(active.id);
      if (match) match.linkedModelSetId = target;
      linkStatus.textContent = "Release linked. No files changed.";
    } catch {
      if (generation === request) linkStatus.textContent = "Check the Hub link. Choose a release from another site in this workspace.";
    } finally {
      attach.disabled = false;
    }
  });

  return {
    workspace(next?: Connection) {
      connection = next;
      saved.clear();
      element("patreon-browser").hidden = !next;
      choose(active);
    },
    busy(value: boolean) {
      transferring = back.disabled = check.disabled = value;
      if (value) generation++;
    },
    saved(id: string, name: string, linkedModelSetId?: string) {
      if (!active) return;
      saved.set(active.id, { postId: active.id, id, name, linkedModelSetId });
      paint();
    },
  };
}
