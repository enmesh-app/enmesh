import { execFile } from "node:child_process";

// Use pipes so an archive member never needs a path or a sidecar file.
// Bound decompressed output separately from the original document size.
export function extractPdfText(bytes: Buffer, maxBytes: number): Promise<Buffer> {
  if (bytes.length > maxBytes || bytes.toString("latin1", 0, 5) !== "%PDF-") {
    return Promise.reject(new Error("Invalid PDF input."));
  }
  const args = ["-enc", "UTF-8", "-eol", "unix", "-", "-"];
  const linux = process.platform === "linux";
  return new Promise((resolve, reject) => {
    const child = execFile(
      linux ? "prlimit" : "pdftotext",
      linux ? ["--as=268435456", "--", "pdftotext", ...args] : args,
      {
        encoding: "buffer", maxBuffer: maxBytes, timeout: 5000, killSignal: "SIGKILL",
        env: { PATH: process.env.PATH, LC_ALL: "C" },
      },
      (error, stdout, stderr) => {
        // Poppler can recover a damaged file and return only part of the text.
        if (error || stderr.length || !stdout.toString("utf8").trim()) {
          reject(new Error("Cannot extract PDF text."));
        } else {
          resolve(stdout);
        }
      },
    );
    // The parser can exit before the input pipe finishes (for example, a locked PDF).
    child.stdin?.on("error", reject);
    child.stdin?.end(bytes);
  });
}
