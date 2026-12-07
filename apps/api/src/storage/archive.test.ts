import zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import { openArchiveMemberFromBuffer, sanitizeArchiveInnerPath } from "./index.js";

function buildUstarArchive(entries: Array<{ name: string; content: Buffer }>): Buffer {
  const chunks: Buffer[] = [];
  for (const entry of entries) {
    const header = Buffer.alloc(512, 0);
    header.write(entry.name, 0, Math.min(entry.name.length, 100), "utf8");
    header.write("0000644\0", 100, "ascii");
    header.write("0000000\0", 108, "ascii");
    header.write("0000000\0", 116, "ascii");
    header.write(`${entry.content.length.toString(8).padStart(11, "0")}\0`, 124, "ascii");
    header.write("00000000000\0", 136, "ascii");
    header.write("        ", 148, "ascii");
    header.write("0", 156, "ascii");
    header.write("ustar\0", 257, "ascii");
    header.write("00", 263, "ascii");

    let checksum = 0;
    for (let i = 0; i < 512; i++) {
      checksum += header[i] ?? 0;
    }
    header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
    chunks.push(header);

    chunks.push(entry.content);
    const remainder = entry.content.length % 512;
    if (remainder !== 0) {
      chunks.push(Buffer.alloc(512 - remainder, 0));
    }
  }
  chunks.push(Buffer.alloc(1024, 0));
  return Buffer.concat(chunks);
}

async function readStreamToString(stream: NodeJS.ReadableStream): Promise<string> {
  const parts: Buffer[] = [];
  for await (const chunk of stream) {
    parts.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(parts).toString("utf8");
}

describe("openArchiveMemberFromBuffer", () => {
  it("extracts a member from TAR and TAR.GZ archives", async () => {
    const payload = "solid box\nendsolid box\n";
    const tarBytes = buildUstarArchive([
      { name: "models/bracket.stl", content: Buffer.from(payload, "utf8") },
    ]);

    const fromTar = await openArchiveMemberFromBuffer(
      "pack.tar",
      tarBytes,
      "models/bracket.stl",
    );
    expect(await readStreamToString(fromTar)).toBe(payload);

    const tgzBytes = zlib.gzipSync(tarBytes);
    const fromTgz = await openArchiveMemberFromBuffer(
      "pack.tar.gz",
      tgzBytes,
      "models/bracket.stl",
    );
    expect(await readStreamToString(fromTgz)).toBe(payload);
  });

  it("rejects zip-slip path traversal attempts", async () => {
    expect(() => sanitizeArchiveInnerPath("../etc/passwd")).toThrow(/traversal/i);
    expect(() => sanitizeArchiveInnerPath("models/../../secret.stl")).toThrow(/traversal/i);
    expect(() => sanitizeArchiveInnerPath("C:/Windows/win.ini")).toThrow(/drive prefix/i);
  });
});
