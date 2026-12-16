import { StudioOfferSchema, type StudioOffer, type StudioReview } from "@enmesh/shared";

export function reviewRequestId() {
  return /^#studio-review=([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/.exec(window.location.hash)?.[1];
}

export function studioOrigin(value?: string) {
  if (!value || !/^https?:\/\/[^/?#@\\\s]+\/?$/i.test(value)) return;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) return url.origin;
  } catch { return; }
}

export function studioRevisionUrl(studio: string | undefined, review: Pick<StudioReview, "project" | "revision">) {
  const origin = studioOrigin(studio);
  if (!origin) return;
  const url = new URL("/", origin);
  url.searchParams.set("design", review.project);
  url.searchParams.set("rev", review.revision);
  return url.href;
}

// Send only the one-time ID. The workspace, project and part stay in Hub.
export function requestStudioOffer(source: Window | null, origin: string, id: string, done: (offer?: StudioOffer) => void) {
  if (!source || source.closed || source === window) return done();
  const timer = window.setTimeout(() => finish(), 30000);
  function cancel() {
    window.removeEventListener("message", receive);
    window.clearTimeout(timer);
  }
  function finish(offer?: StudioOffer) {
    cancel();
    done(offer);
  }
  function receive(event: MessageEvent) {
    if (event.source !== source || event.origin !== origin || event.data?.id !== id) return;
    if (event.data.type === "enmesh.review.failed.v1") return finish();
    if (event.data.type !== "enmesh.review.offer.v1") return;
    const result = StudioOfferSchema.safeParse(event.data.offer);
    finish(result.success ? result.data : undefined);
  }
  window.addEventListener("message", receive);
  source.postMessage({ type: "enmesh.review.request.v1", id }, origin);
  return cancel;
}
