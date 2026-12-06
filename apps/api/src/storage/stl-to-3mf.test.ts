import { describe, expect, it } from "vitest";
import { openZipMemberFromBuffer } from "./index.js";
import { StlConversionError, convertStlTo3mf } from "./stl-to-3mf.js";

function readStreamText(stream: NodeJS.ReadableStream): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    stream.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    stream.on("error", reject);
  });
}

function makeBinaryTriangleStl(): Buffer {
  const buf = Buffer.alloc(84 + 50);
  buf.write("binary_test", 0, "ascii");
  buf.writeUInt32LE(1, 80);
  // normal (0,0,1)
  buf.writeFloatLE(0, 84);
  buf.writeFloatLE(0, 88);
  buf.writeFloatLE(1, 92);
  // v0 (0,0,0)
  buf.writeFloatLE(0, 96);
  buf.writeFloatLE(0, 100);
  buf.writeFloatLE(0, 104);
  // v1 (10,0,0)
  buf.writeFloatLE(10, 108);
  buf.writeFloatLE(0, 112);
  buf.writeFloatLE(0, 116);
  // v2 (0,10,0)
  buf.writeFloatLE(0, 120);
  buf.writeFloatLE(10, 124);
  buf.writeFloatLE(0, 128);
  buf.writeUInt16LE(0, 132);
  return buf;
}

describe("convertStlTo3mf", () => {
  it("converts binary STL into a valid 3MF archive parseable by yauzl", async () => {
    const threemf = convertStlTo3mf(makeBinaryTriangleStl(), 'Bracket <v1> & "Test"');

    const contentTypes = await readStreamText(
      await openZipMemberFromBuffer(threemf, "[Content_Types].xml"),
    );
    const rels = await readStreamText(await openZipMemberFromBuffer(threemf, "_rels/.rels"));
    const model = await readStreamText(await openZipMemberFromBuffer(threemf, "3D/3dmodel.model"));

    expect(contentTypes).toContain("application/vnd.ms-package.3dmanufacturing-3dmodel+xml");
    expect(rels).toContain('Target="/3D/3dmodel.model"');
    expect(model).toContain("<metadata name=\"Title\">Bracket &lt;v1&gt; &amp; &quot;Test&quot;</metadata>");
    expect(model).toContain('<vertex x="10" y="0" z="0"/>');
    expect(model).toContain('<triangle v1="0" v2="1" v3="2"/>');
  });

  it("converts ASCII STL and deduplicates shared vertices", async () => {
    const asciiStl = Buffer.from(
      [
        "solid wedge",
        "facet normal 0 0 1",
        "  outer loop",
        "    vertex 0 0 0",
        "    vertex 10 0 0",
        "    vertex 10 10 0",
        "  endloop",
        "endfacet",
        "facet normal 0 0 1",
        "  outer loop",
        "    vertex 0 0 0",
        "    vertex 10 10 0",
        "    vertex 0 10 0",
        "  endloop",
        "endfacet",
        "endsolid wedge",
      ].join("\n"),
      "utf8",
    );

    const threemf = convertStlTo3mf(asciiStl, "Wedge");
    const model = await readStreamText(await openZipMemberFromBuffer(threemf, "3D/3dmodel.model"));
    const vertexMatches = model.match(/<vertex /g) ?? [];
    const triMatches = model.match(/<triangle /g) ?? [];

    expect(vertexMatches).toHaveLength(4);
    expect(triMatches).toHaveLength(2);
  });

  it("rejects empty, corrupt, and non-finite STL inputs", () => {
    expect(() => convertStlTo3mf(Buffer.alloc(0), "empty")).toThrow(StlConversionError);
    expect(() => convertStlTo3mf(Buffer.from("not an stl"), "bad")).toThrow(StlConversionError);

    const nanStl = makeBinaryTriangleStl();
    nanStl.writeFloatLE(Number.NaN, 96);
    expect(() => convertStlTo3mf(nanStl, "nan")).toThrow(StlConversionError);
  });
});
