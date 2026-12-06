import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  LocalStorageDriver,
  PathConfinementError,
  ReadOnlyStorageError,
} from "./index.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe("LocalStorageDriver", () => {
  it("strictly refuses writes and deletes on local_ro NAS sources", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "enmesh-ro-"));
    tempDirs.push(root);
    await fs.writeFile(path.join(root, "benchy.stl"), Buffer.from("solid benchy\nendsolid"));

    const driver = new LocalStorageDriver(root, "local_ro");
    expect(driver.isReadOnly).toBe(true);

    const bytes = await driver.readBytes("benchy.stl");
    expect(bytes.toString("utf8")).toContain("benchy");

    await expect(driver.writeBytes("sidecar.json", Buffer.from("{}"))).rejects.toThrow(
      ReadOnlyStorageError,
    );
    await expect(driver.deleteObject("benchy.stl")).rejects.toThrow(ReadOnlyStorageError);
  });

  it("blocks path traversal escapes outside the storage root", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "enmesh-confine-"));
    tempDirs.push(root);

    const driver = new LocalStorageDriver(root, "local_rw");
    expect(() => driver.resolveConfinedPath("../../etc/passwd")).toThrow(PathConfinementError);
  });

  it("writes and lists files cleanly on local_rw Managed Inbox", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "enmesh-rw-"));
    tempDirs.push(root);

    const driver = new LocalStorageDriver(root, "local_rw");
    await driver.writeBytes("uploads/part.stl", Buffer.from("solid part\nendsolid"));

    const listed: string[] = [];
    for await (const obj of driver.listObjects()) {
      listed.push(obj.relativePath);
    }
    expect(listed).toEqual(["uploads/part.stl"]);
  });
});
