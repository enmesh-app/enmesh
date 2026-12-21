import { afterEach, describe, expect, it } from "vitest";
import { cameraSources, readCamera } from "./workshop-cameras.js";

const orgId = "11111111-1111-4111-8111-111111111111";
const printerId = "22222222-2222-4222-8222-222222222222";
const original = process.env.ENMESH_CAMERA_SOURCES;
afterEach(() => { if (original === undefined) delete process.env.ENMESH_CAMERA_SOURCES;
  else process.env.ENMESH_CAMERA_SOURCES = original; });

describe("administrator approved camera sources", () => {
  it("starts with no network source and ignores malformed configuration", () => {
    delete process.env.ENMESH_CAMERA_SOURCES;
    expect(cameraSources()).toEqual([]);
    process.env.ENMESH_CAMERA_SOURCES = "{";
    expect(cameraSources()).toEqual([]);
  });

  it("accepts only literal private image endpoints without credentials", () => {
    const urls = [
      "http://192.168.1.20/snapshot.jpg", "http://10.0.1.2/image", "http://172.20.1.5:8080/frame",
      "http://127.0.0.1/frame", "http://169.254.169.254/latest/meta-data", "http://8.8.8.8/frame",
      "https://192.168.1.20/frame", "http://user:pass@192.168.1.20/frame", "http://camera.local/frame",
    ];
    process.env.ENMESH_CAMERA_SOURCES = JSON.stringify(urls.map(url => ({ orgId, printerId, url })));
    expect(cameraSources().map(source => source.url)).toEqual(urls.slice(0, 3));
  });

  it("refuses direct reads of unapproved addresses", async () => {
    process.env.ENMESH_CAMERA_SOURCES = "[]";
    await expect(readCamera("http://169.254.169.254/latest/meta-data")).rejects.toThrow("not approved");
  });
});
