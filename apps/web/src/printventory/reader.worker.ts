/// <reference types="vite/client" />
import initSqlJs from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm-browser.wasm?url";
import { MAX_BYTES, readBackup, readJson } from "./reader.js";
import { readCsv, type Mapping } from "./csv.js";

self.onmessage = async ({ data }: MessageEvent<{ file: File; mapping?: Mapping }>) => {
  try {
    const { file, mapping } = data;
    if (file.size > MAX_BYTES) throw Error();
    const bytes = new Uint8Array(await file.arrayBuffer());
    const decode = new TextDecoder("utf-8", { fatal: true });
    if (/\.csv$/i.test(file.name)) {
      self.postMessage(readCsv(decode.decode(bytes), mapping));
    } else if (new TextDecoder().decode(bytes.subarray(0, 16)) === "SQLite format 3\0") {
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
