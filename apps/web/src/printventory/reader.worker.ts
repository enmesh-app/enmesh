/// <reference types="vite/client" />
import initSqlJs from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm-browser.wasm?url";
import { MAX_BYTES, readBackup, readJson } from "./reader.js";

self.onmessage = async ({ data }: MessageEvent<File>) => {
  try {
    if (data.size > MAX_BYTES) throw Error();
    const bytes = new Uint8Array(await data.arrayBuffer());
    const decode = new TextDecoder("utf-8", { fatal: true });
    if (decode.decode(bytes.subarray(0, 16)) === "SQLite format 3\0") {
      const SQL = await initSqlJs({ locateFile: () => wasmUrl });
      const db = new SQL.Database(bytes);
      try { self.postMessage(readBackup(db)); } finally { db.close(); }
    } else {
      self.postMessage(readJson(decode.decode(bytes)));
    }
  } catch {
    self.postMessage(null);
  }
};
