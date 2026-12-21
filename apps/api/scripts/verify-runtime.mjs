import { deflateSync } from "node:zlib";
import { openArchiveMemberFromBuffer, collectStreamToBuffer } from "../dist/storage/index.js";
import { extractPdfText } from "../dist/storage/pdf-text.js";

// Offline production-path smoke check. No database, listeners, volumes or
// network are required. Keep the fixtures small enough for CI and container use.
function pdf(text) {
  const stream = deflateSync(`BT /F1 10 Tf 25 700 Td (${text}) Tj ET`).toString("latin1");
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [4 0 R] >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>",
    `<< /Length ${stream.length} /Filter /FlateDecode >>\nstream\n${stream}\nendstream`];
  let output = "%PDF-1.4\n";
  const offsets = ["0000000000 65535 f "];
  for (const [index, object] of objects.entries()) {
    offsets.push(`${String(output.length).padStart(10, "0")} 00000 n `);
    output += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const start = output.length;
  output += `xref\n0 ${offsets.length}\n${offsets.join("\n")}\ntrailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(output, "latin1");
}
async function member(name, bytes) {
  return (await collectStreamToBuffer(await openArchiveMemberFromBuffer(name, bytes, "model.stl"), 100)).toString();
}
const zip = Buffer.from("UEsDBBQAAAAIAKxWlV3uQOUFCQAAAAcAAAAJAAAAbW9kZWwuc3RsS8usKCktSgUAUEsBAhQDFAAAAAgArFaVXe5A5QUJAAAABwAAAAkAAAAAAAAAAAAAAIABAAAAAG1vZGVsLnN0bFBLBQYAAAAAAQABADcAAAAwAAAAAAA=", "base64");
const sevenZip = Buffer.from("N3q8ryccAAMEgHZ8EQAAAAAAAABqAAAAAAAAABdYXB8AMxpLeBPqtRo2oF///kXgAAEEBgABCREABwsBAAEjAwEBBV0AAIAADAcACAoB7kDlBQAABQERFQBtAG8AZABlAGwALgBzAHQAbAAAABQKAQC5eGKua5HdARIKAQC5eGKua5HdARMKAQAzkGOua5HdARUGAQAggKSBAAA=", "base64");
const assert = (condition, message) => { if (!condition) throw Error(message); };
assert((await extractPdfText(pdf("PDF smoke token"), 4096)).toString().includes("PDF smoke token"), "PDF text unavailable");
assert(await member("model.zip", zip) === "fixture", "native ZIP unavailable");
assert(await member("model.3mf", zip) === "fixture", "native 3MF ZIP unavailable");
const external = process.argv.includes("--external");
if (external) {
  assert(process.env.ENMESH_EXTERNAL_ARCHIVES === "1", "set ENMESH_EXTERNAL_ARCHIVES=1");
  assert(await member("model.7z", sevenZip) === "fixture", "external 7z unavailable");
} else {
  delete process.env.ENMESH_EXTERNAL_ARCHIVES;
  let rejected = false;
  try { await member("model.7z", sevenZip); } catch (error) { rejected = String(error).includes("disabled"); }
  assert(rejected, "7z must be disabled by default");
}
let disguised = false;
try { await member("model.7z", zip); } catch (error) {
  disguised = String(error).includes(external ? "contents do not match" : "disabled");
}
assert(disguised, "disguised ZIP was accepted");
console.log("Hub PDF, ZIP and archive policy passed" + (external ? " with external 7z" : ""));
