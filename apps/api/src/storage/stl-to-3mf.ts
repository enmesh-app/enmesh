import zlib from "node:zlib";

export const MAX_STL_BYTES = 64 * 1024 * 1024;
export const MAX_STL_FACETS = 675_000;

export class StlConversionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StlConversionError";
  }
}

interface ParsedStl {
  vertices: number[]; // flat [x0, y0, z0, x1, y1, z1, ...]
  triangles: number[]; // flat [v0, v1, v2, ...]
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function parseStl(stlBytes: Buffer): ParsedStl {
  if (stlBytes.length === 0) {
    throw new StlConversionError("STL input is empty");
  }
  if (stlBytes.length > MAX_STL_BYTES) {
    throw new StlConversionError("STL input exceeds 64 MiB limit");
  }

  const vertices: number[] = [];
  const triangles: number[] = [];
  const vertexIndexMap = new Map<string, number>();

  const addVertex = (x: number, y: number, z: number): number => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new StlConversionError("STL contains non-finite vertex coordinates");
    }
    const nx = Object.is(x, -0) ? 0 : x;
    const ny = Object.is(y, -0) ? 0 : y;
    const nz = Object.is(z, -0) ? 0 : z;
    const key = `${nx},${ny},${nz}`;
    const existing = vertexIndexMap.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const idx = vertices.length / 3;
    vertexIndexMap.set(key, idx);
    vertices.push(nx, ny, nz);
    return idx;
  };

  if (stlBytes.length >= 84) {
    const triCount = stlBytes.readUInt32LE(80);
    if (triCount > 0 && stlBytes.length === 84 + triCount * 50) {
      if (triCount > MAX_STL_FACETS) {
        throw new StlConversionError(`STL exceeds ${MAX_STL_FACETS} facet limit`);
      }
      for (let i = 0; i < triCount; i++) {
        const offset = 84 + i * 50;
        const v0 = addVertex(
          stlBytes.readFloatLE(offset + 12),
          stlBytes.readFloatLE(offset + 16),
          stlBytes.readFloatLE(offset + 20),
        );
        const v1 = addVertex(
          stlBytes.readFloatLE(offset + 24),
          stlBytes.readFloatLE(offset + 28),
          stlBytes.readFloatLE(offset + 32),
        );
        const v2 = addVertex(
          stlBytes.readFloatLE(offset + 36),
          stlBytes.readFloatLE(offset + 40),
          stlBytes.readFloatLE(offset + 44),
        );
        triangles.push(v0, v1, v2);
      }
      return { vertices, triangles };
    }
  }

  const text = stlBytes.toString("utf8");
  if (!text.trimStart().startsWith("solid")) {
    throw new StlConversionError("Unrecognized or truncated STL file");
  }

  const currentTri: number[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed.toLowerCase().startsWith("vertex")) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length !== 4) {
      throw new StlConversionError("Invalid ASCII STL vertex line");
    }
    const x = Number(parts[1]);
    const y = Number(parts[2]);
    const z = Number(parts[3]);
    currentTri.push(addVertex(x, y, z));
    if (currentTri.length === 3) {
      if (triangles.length / 3 >= MAX_STL_FACETS) {
        throw new StlConversionError(`STL exceeds ${MAX_STL_FACETS} facet limit`);
      }
      triangles.push(currentTri[0]!, currentTri[1]!, currentTri[2]!);
      currentTri.length = 0;
    }
  }

  if (triangles.length === 0 || currentTri.length !== 0) {
    throw new StlConversionError("ASCII STL has incomplete or empty triangle data");
  }

  return { vertices, triangles };
}

interface ZipEntryInput {
  name: string;
  data: Buffer;
}

export function buildZipArchive(entries: ZipEntryInput[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, "utf8");
    const uncompressed = entry.data;
    const compressed = zlib.deflateRawSync(uncompressed);
    const useDeflate = compressed.length < uncompressed.length;
    const payload = useDeflate ? compressed : uncompressed;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(uncompressed);

    const localHeader = Buffer.alloc(30 + nameBytes.length);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filenames
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28);
    nameBytes.copy(localHeader, 30);

    localParts.push(localHeader, payload);

    const centralHeader = Buffer.alloc(46 + nameBytes.length);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    nameBytes.copy(centralHeader, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function buildModelXml(parsed: ParsedStl, modelName: string): string {
  const safeName = escapeXml(modelName.trim() || "Model");
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">',
    `  <metadata name="Title">${safeName}</metadata>`,
    "  <resources>",
    `    <object id="1" type="model" name="${safeName}">`,
    "      <mesh>",
    "        <vertices>",
  ];

  for (let i = 0; i < parsed.vertices.length; i += 3) {
    lines.push(
      `          <vertex x="${parsed.vertices[i]}" y="${parsed.vertices[i + 1]}" z="${parsed.vertices[i + 2]}"/>`,
    );
  }

  lines.push("        </vertices>", "        <triangles>");
  for (let i = 0; i < parsed.triangles.length; i += 3) {
    lines.push(
      `          <triangle v1="${parsed.triangles[i]}" v2="${parsed.triangles[i + 1]}" v3="${parsed.triangles[i + 2]}"/>`,
    );
  }

  lines.push(
    "        </triangles>",
    "      </mesh>",
    "    </object>",
    "  </resources>",
    "  <build>",
    '    <item objectid="1"/>',
    "  </build>",
    "</model>",
  );

  return lines.join("\n");
}

const CONTENT_TYPES_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
  '  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
  '  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>',
  "</Types>",
].join("\n");

const ROOT_RELS_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
  '  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>',
  "</Relationships>",
].join("\n");

/**
 * Wraps a binary or ASCII STL payload into an uncompressed/deflated 3MF archive buffer
 * on the fly without touching disk.
 */
export function convertStlTo3mf(stlBytes: Buffer, modelName: string): Buffer {
  const parsed = parseStl(stlBytes);
  const modelXml = buildModelXml(parsed, modelName);
  return buildZipArchive([
    { name: "[Content_Types].xml", data: Buffer.from(CONTENT_TYPES_XML, "utf8") },
    { name: "_rels/.rels", data: Buffer.from(ROOT_RELS_XML, "utf8") },
    { name: "3D/3dmodel.model", data: Buffer.from(modelXml, "utf8") },
  ]);
}
