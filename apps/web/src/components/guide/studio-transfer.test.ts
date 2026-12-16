import { afterEach, expect, it, vi } from "vitest";
import { requestStudioOffer, studioOrigin } from "./studio-transfer.js";

const origin = "https://studio.example.org";
const id = crypto.randomUUID();
const review = {
  format: "enmesh.studio.review.v1", project: "a".repeat(32), revision: "b".repeat(32),
  job: "c".repeat(32), sha256: "1".repeat(64), gcode: "2".repeat(64), name: "Case", variant: null,
  profile: "External · manual link", decision: "revise", findings: 1,
};
const offer = { review, latest: review.revision, manual: true };
const data = { type: "enmesh.review.offer.v1", id, offer };

function studioTab() {
  const frame = document.createElement("iframe");
  document.body.appendChild(frame);
  return frame.contentWindow!;
}

afterEach(() => {
  document.querySelectorAll("iframe").forEach(frame => frame.remove());
  vi.useRealTimers();
});

it("only uses an exact configured Studio origin", () => {
  expect(studioOrigin(origin)).toBe(origin);
  expect(studioOrigin("http://localhost:8765/")).toBe("http://localhost:8765");
  for (const bad of ["*", "http://example.org", origin + "/part", "https://maker@studio.example.org", "javascript:alert(1)"]) {
    expect(studioOrigin(bad)).toBeUndefined();
  }
});

it("sends no destination information and only accepts one response from the matching Studio tab", () => {
  const source = studioTab();
  const post = vi.spyOn(source, "postMessage").mockImplementation(() => {});
  const done = vi.fn();
  const cancel = requestStudioOffer(source, origin, id, done);
  try {
    expect(post.mock.calls).toEqual([[{ type: "enmesh.review.request.v1", id }, origin]]);
    const deliver = (changes = {}) => window.dispatchEvent(new MessageEvent("message", { data, source, origin, ...changes }));
    deliver({ origin: "https://wrong.example.org" });
    deliver({ source: studioTab() });
    deliver({ data: { ...data, id: crypto.randomUUID() } });
    expect(done).not.toHaveBeenCalled();
    deliver();
    deliver();
    expect(done.mock.calls).toEqual([[offer]]);
  } finally { cancel?.(); }
});

it("discards extra fields, stops on disconnect and ignores replies after cancel or timeout", () => {
  vi.useFakeTimers();
  const source = studioTab();
  vi.spyOn(source, "postMessage").mockImplementation(() => {});
  const done = vi.fn();
  const deliver = (payload: unknown) => window.dispatchEvent(new MessageEvent("message", { data: payload, source, origin }));
  requestStudioOffer(source, origin, id, done);
  deliver({ ...data, offer: { ...offer, model: "unexpected" } });
  expect(done).toHaveBeenLastCalledWith(undefined);
  requestStudioOffer(source, origin, id, done);
  deliver({ type: "enmesh.review.failed.v1", id });
  expect(done).toHaveBeenCalledTimes(2);
  requestStudioOffer(source, origin, id, done)?.();
  deliver(data);
  expect(done).toHaveBeenCalledTimes(2);
  requestStudioOffer(source, origin, id, done);
  vi.advanceTimersByTime(30000);
  deliver(data);
  expect(done).toHaveBeenCalledTimes(3);
  expect(done.mock.calls.every(([result]) => result === undefined)).toBe(true);
});
