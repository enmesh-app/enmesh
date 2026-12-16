import { afterEach, expect, it, vi } from "vitest";
import { requestWorkspaceCaption } from "./workspace-captions.js";

afterEach(() => vi.unstubAllGlobals());

const image = Buffer.from("synthetic preview");
const text = JSON.stringify({ caption: "A rectangular block", tags: ["block"] });

it("keeps native OpenAI captions on the Responses endpoint with storage off", async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
    status: "completed", output: [{ type: "message", content: [{ type: "output_text", text }] }],
  }));
  vi.stubGlobal("fetch", send);
  expect(await requestWorkspaceCaption("openai", "gpt-4.1-mini", "fixture", image)).toEqual(JSON.parse(text));
  expect(send).toHaveBeenCalledTimes(1);
  const [url, init] = send.mock.calls[0]!;
  expect(url).toBe("https://api.openai.com/v1/responses");
  expect(init?.redirect).toBe("error");
  expect(JSON.parse(String(init?.body))).toMatchObject({
    model: "gpt-4.1-mini", store: false, text: { format: { type: "json_schema", strict: true } },
  });
});

it.each([
  { status: "incomplete", output: [{ type: "message", content: [{ type: "output_text", text }] }] },
  { status: "completed", output: [{ type: "message", content: [{ type: "refusal", refusal: "No" }] }] },
])("rejects partial and refused OpenAI outputs", async result => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(result)));
  await expect(requestWorkspaceCaption("openai", "fixture", "key", image)).rejects.toThrow();
});

it("rejects a Gemini response that hit its token limit even with parseable JSON", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
    candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ text }] } }],
  })));
  await expect(requestWorkspaceCaption("gemini", "fixture", "key", image)).rejects.toThrow();
});

it.each(["openai", "gemini"] as const)("does not switch credentials or providers after %s errors", async provider => {
  const send = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response("denied", { status: 403 }))
    .mockResolvedValueOnce(new Response("quota", { status: 429 }))
    .mockRejectedValueOnce(new DOMException("timed out", "TimeoutError"));
  vi.stubGlobal("fetch", send);
  for (let attempt = 1; attempt <= 3; attempt++) {
    await expect(requestWorkspaceCaption(provider, "fixture", "key", image)).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(attempt);
  }
  expect(new Set(send.mock.calls.map(([url]) => url)).size).toBe(1);
});
