// Some download hosts return a sign-in page with a model filename and a binary MIME type.
export function isCaptureWebPage(bytes: Uint8Array) {
  const prefix = new TextDecoder().decode(bytes.subarray(0, 4096)).toLowerCase();
  let offset = 0;
  for (;;) {
    while (offset < prefix.length && /\s/.test(prefix[offset]!)) offset++;
    const comment = prefix.startsWith("<!--", offset);
    if (!comment && !prefix.startsWith("<?xml", offset)) break;
    const delimiter = comment ? "-->" : "?>";
    const end = prefix.indexOf(delimiter, offset + (comment ? 4 : 5));
    if (end === -1) return true;
    offset = end + delimiter.length;
  }
  return /^<(?:!doctype\s+html|html|head|body|form|script|title|meta|div|input)\b/.test(prefix.slice(offset));
}
