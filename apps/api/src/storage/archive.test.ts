import zlib from "node:zlib";
import { readFileSync } from "node:fs";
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
  it("reads libarchive's compressed RAR5 fixture when the helper is enabled", async () => {
    const rar = readFileSync(new URL("../../../../tests/fixtures/libarchive-rar5-compressed.rar", import.meta.url));
    const previous = process.env.ENMESH_EXTERNAL_ARCHIVES;
    try {
      delete process.env.ENMESH_EXTERNAL_ARCHIVES;
      await expect(openArchiveMemberFromBuffer("sample.rar", rar, "test.bin")).rejects.toThrow(/disabled/);
      if (process.env.ENMESH_TEST_EXTERNAL_ARCHIVES === "1") {
        process.env.ENMESH_EXTERNAL_ARCHIVES = "1";
        const member = await openArchiveMemberFromBuffer("sample.rar", rar, "test.bin");
        const chunks: Buffer[] = [];
        for await (const chunk of member) chunks.push(Buffer.from(chunk));
        expect(Buffer.concat(chunks)).toHaveLength(1200);
      }
    } finally {
      if (previous === undefined) delete process.env.ENMESH_EXTERNAL_ARCHIVES;
      else process.env.ENMESH_EXTERNAL_ARCHIVES = previous;
    }
  });
  it("keeps external archives opt-in and rejects a disguised ZIP even when enabled", async () => {
    // Genuine 7z archive with one model.stl member containing "fixture".
    const sevenZip = Buffer.from("N3q8ryccAAMEgHZ8EQAAAAAAAABqAAAAAAAAABdYXB8AMxpLeBPqtRo2oF///kXgAAEEBgABCREABwsBAAEjAwEBBV0AAIAADAcACAoB7kDlBQAABQERFQBtAG8AZABlAGwALgBzAHQAbAAAABQKAQC5eGKua5HdARIKAQC5eGKua5HdARMKAQAzkGOua5HdARUGAQAggKSBAAA=", "base64");
    const previous = process.env.ENMESH_EXTERNAL_ARCHIVES;
    try {
      delete process.env.ENMESH_EXTERNAL_ARCHIVES;
      await expect(openArchiveMemberFromBuffer("pack.7z", sevenZip, "model.stl")).rejects.toThrow(/disabled/);
      process.env.ENMESH_EXTERNAL_ARCHIVES = "1";
      await expect(openArchiveMemberFromBuffer("pack.rar", sevenZip, "model.stl")).rejects.toThrow(/contents do not match/);
      await expect(openArchiveMemberFromBuffer("pack.7z", Buffer.from("PK\\x03\\x04"), "model.stl")).rejects.toThrow(/contents do not match/);
      if (process.env.ENMESH_TEST_EXTERNAL_ARCHIVES === "1") {
        const member = await openArchiveMemberFromBuffer("pack.7z", sevenZip, "model.stl");
        expect(await readStreamToString(member)).toBe("fixture");
      }
    } finally {
      if (previous === undefined) delete process.env.ENMESH_EXTERNAL_ARCHIVES;
      else process.env.ENMESH_EXTERNAL_ARCHIVES = previous;
    }
  });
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

  it("parses multi-byte UTF-8 PAX record lengths as byte offsets", async () => {
    const paxPathRec = (() => {
      const body = " path=models/café.stl\n";
      const byteLen = Buffer.byteLength(body, "utf8");
      let total = byteLen + String(byteLen).length;
      if (String(total).length !== String(byteLen).length) {
        total = byteLen + String(total).length;
      }
      return `${total}${body}`;
    })();
    const paxMtimeRec = "15 mtime=12345\n";
    const paxPayload = Buffer.from(paxPathRec + paxMtimeRec, "utf8");

    const buildHeader = (name: string, size: number, typeFlag: string): Buffer => {
      const header = Buffer.alloc(512, 0);
      header.write(name, 0, Math.min(name.length, 100), "utf8");
      header.write("0000644\0", 100, "ascii");
      header.write("0000000\0", 108, "ascii");
      header.write("0000000\0", 116, "ascii");
      header.write(`${size.toString(8).padStart(11, "0")}\0`, 124, "ascii");
      header.write("00000000000\0", 136, "ascii");
      header.write("        ", 148, "ascii");
      header.write(typeFlag, 156, "ascii");
      header.write("ustar\0", 257, "ascii");
      header.write("00", 263, "ascii");
      let checksum = 0;
      for (let i = 0; i < 512; i++) checksum += header[i] ?? 0;
      header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
      return header;
    };

    const pad512 = (buf: Buffer) => {
      const rem = buf.length % 512;
      return rem === 0 ? buf : Buffer.concat([buf, Buffer.alloc(512 - rem, 0)]);
    };

    const stlContent = Buffer.from("solid cafe\nendsolid cafe\n", "utf8");
    const tarBytes = Buffer.concat([
      buildHeader("PaxHeaders/café", paxPayload.length, "x"),
      pad512(paxPayload),
      buildHeader("models/fallback.stl", stlContent.length, "0"),
      pad512(stlContent),
      Buffer.alloc(1024, 0),
    ]);

    const stream = await openArchiveMemberFromBuffer("utf8.tar", tarBytes, "models/café.stl");
    expect(await readStreamToString(stream)).toBe("solid cafe\nendsolid cafe\n");
  });
});
