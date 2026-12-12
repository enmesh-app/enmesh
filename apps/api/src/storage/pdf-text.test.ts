import { describe, expect, it, vi } from "vitest";
import { licensePdf } from "../test/license-pdf.js";
import { extractPdfText } from "./pdf-text.js";

describe("PDF license text", () => {
  it("extracts compressed text on later pages without sending PDF metadata", async () => {
    const bytes = licensePdf("Assembly instructions", "Personal use only.");
    expect(bytes.includes("Personal use only.")).toBe(false);
    const text = (await extractPdfText(bytes, 4096)).toString();
    expect(text).toContain("Assembly instructions");
    expect(text).toContain("Personal use only.");
    expect(text).not.toContain("%PDF");
  });

  it("rejects missing text, malformed data and oversized input", async () => {
    for (const bytes of [licensePdf(""), Buffer.from("not a PDF"), Buffer.from("%PDF-1.7\njunk")]) {
      await expect(extractPdfText(bytes, 4096)).rejects.toThrow();
    }
    await expect(extractPdfText(licensePdf("Text"), 100)).rejects.toThrow();
  });

  it("rejects the entire result if the text exceeds the output limit", async () => {
    // Use a smaller PDF with many repetitions of the same text inside one stream.
    const commands = "A long repeated line of text) Tj 0 -10 Td (".repeat(60);
    const dense = licensePdf("sample) Tj 0 -10 Td (" + commands + "sample");
    const limit = dense.length;
    expect((await extractPdfText(dense, 4096)).length).toBeGreaterThan(limit);
    await expect(extractPdfText(dense, limit)).rejects.toThrow();
  });

  it("fails cleanly when Poppler is unavailable", async () => {
    vi.stubEnv("PATH", "/missing-pdf-tools");
    try {
      await expect(extractPdfText(licensePdf("Personal use only."), 4096)).rejects.toThrow();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
