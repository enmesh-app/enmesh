// Some download hosts return a sign-in page with a model filename and a binary MIME type.
export function isCaptureWebPage(bytes: Uint8Array) {
  const prefix = new TextDecoder().decode(bytes.subarray(0, 4096));
  return /^\s*(?:(?:<!--[\s\S]*?-->|<\?xml[^>]*>)\s*)*<(?:!doctype\s+html|html|head|body|form|script|title|meta|div|input)\b/i.test(prefix);
}
