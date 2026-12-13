import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { zipSync, strToU8 } from "three/addons/libs/fflate.module.js";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const directory = process.env.ENMESH_VISUAL_FIXTURES;
const gear = readFileSync(new URL("../../../docs/assets/enmesh-gear.stl", import.meta.url));
const big = Buffer.concat([gear, ...Array(5).fill(gear.subarray(84))]);
big.writeUInt32LE(gear.readUInt32LE(80) * 6, 80);
const boxes = [0, 1].map((i) => {
  const vertices = Array.from(
    { length: 8 },
    (_, j) => `<vertex x="${(j & 1) * 20 + i * 25}" y="${(j & 2) * 10}" z="${(j & 4) * 5}"/>`,
  ).join("");
  const sides = [
    [0, 2, 3, 1],
    [4, 5, 7, 6],
    [0, 1, 5, 4],
    [2, 6, 7, 3],
    [0, 4, 6, 2],
    [1, 3, 7, 5],
  ];
  const triangles = sides
    .flatMap(([a, b, c, d]) => [
      [a, b, c],
      [a, c, d],
    ])
    .map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}" pid="1" p1="${i}" p2="${i}" p3="${i}"/>`)
    .join("");
  return `<object id="${i + 2}" type="model" pid="1" pindex="${i}"><mesh><vertices>${vertices}</vertices><triangles>${triangles}</triangles></mesh></object>`;
});
const colors = zipSync({
  "_rels/.rels": strToU8(
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>',
  ),
  "3D/3dmodel.model": strToU8(
    `<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><basematerials id="1"><base name="Orange" displaycolor="#FF7200"/><base name="Blue" displaycolor="#4080FF"/></basematerials>${boxes.join("")}</resources><build><item objectid="2"/><item objectid="3"/></build></model>`,
  ),
});
const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
const errors = [];

try {
  for (const width of [760, 340]) {
    const page = await browser.newPage({ viewport: { width, height: 650 }, hasTouch: width === 340 });
    page.setDefaultTimeout(10000);
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    page.on("requestfailed", (r) => errors.push(r.url()));
    page.on("response", (r) => {
      if (r.status() >= 400) errors.push(r.url());
    });
    await page.route("**/fixtures/*", (r) =>
      r.fulfill({
        body: r.request().url().endsWith("3mf")
          ? Buffer.from(colors)
          : r.request().url().endsWith("large.stl")
            ? big
            : gear,
      }),
    );
    await page.route("**/fixtures/thumbnail.png", (r) =>
      r.fulfill({ path: join(directory, "gear.png"), contentType: "image/png" }),
    );
    await page.route("**/gcode-preview?*", (r) =>
      r.fulfill({ path: join(directory, "layers.json"), contentType: "application/json" }),
    );
    const shot = (name) =>
      page.locator("#root").screenshot({ path: join(directory, width + "-" + name + ".png") });
    for (const file of ["gear.stl", "colors.3mf", "large.stl", "layers"]) {
      const start = Date.now();
      await page.goto("http://127.0.0.1:15423/tests/preview.html?file=" + file);
      const canvas = page.locator("canvas").first();
      await (
        file === "layers"
          ? page.locator("input[type=range]")
          : page.getByRole("button", { name: "Measure", exact: true })
      ).waitFor();
      const ready = Date.now() - start;
      await shot(file);
      // Broad pixel bands tolerate differences between hardware and software WebGL.
      if (file !== "layers") {
        const colors = await canvas.evaluate((c) => {
          const copy = document.createElement("canvas");
          copy.width = c.width;
          copy.height = c.height;
          const ctx = copy.getContext("2d");
          ctx.drawImage(c, 0, 0);
          const pixels = ctx.getImageData(0, 0, c.width, c.height).data;
          let teal = 0,
            orange = 0,
            blue = 0;
          for (let i = 0; i < pixels.length; i += 4) {
            const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
            if (g > 70 && g > r + 35 && g > b) teal++;
            if (r > 110 && r > g + 40 && g > b + 25) orange++;
            if (b > 100 && b > g + 35 && g > r + 15) blue++;
          }
          return [teal, orange, blue].map((n) => n / (c.width * c.height));
        });
        if (file === "colors.3mf") assert(colors[1] > 0.01 && colors[2] > 0.01, colors);
        else assert(colors[0] > 0.1 && colors[0] < 0.5, colors);
      }
      const elapsed = await page.evaluate(async () => {
        const start = performance.now();
        const canvas = document.querySelector("canvas");
        for (let i = 0; i < 6; i++) {
          canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
        canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
        return Math.round((performance.now() - start) / 6);
      });
      console.log(width, file, ready, "ms to controls", elapsed, "ms/frame");
      if (file === "gear.stl") {
        await page.getByRole("button", { name: "Wire", exact: true }).click();
        await shot("wire");
        await page.getByRole("button", { name: "X-Ray", exact: true }).click();
        await page.getByRole("button", { name: "Solid", exact: true }).click();
        await page.getByRole("button", { name: "Bounds", exact: true }).click();
        const label = page.getByTestId("model-label");
        await label.getByText("83.964 × 83.964 × 24.8 mm", { exact: true }).waitFor();
        const position = await label.boundingBox({ timeout: 1000 }).catch(() => null);
        await canvas.focus();
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("+");
        await shot("bounds");
        {
          assert.notDeepEqual(await label.boundingBox(), position);
          await page.setViewportSize({ width: width - 20, height: 620 });
          await page.waitForFunction(() => document.querySelector("canvas").clientWidth <= innerWidth);
          const box = await label.boundingBox();
          assert(box.x >= 0 && box.x + box.width <= width - 20);
          await page.setViewportSize({ width, height: 650 });
        }
        await page.getByRole("button", { name: "Reset camera" }).click();
      }
      if (file === "layers") {
        await page.locator("input").press("ArrowLeft");
        await page.getByRole("button", { name: "2D" }).click();
        await shot("2d");
      }
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    {
      await page.addInitScript(() => {
        HTMLCanvasElement.prototype.getContext = () => null;
      });

      await page.goto("http://127.0.0.1:15423/tests/preview.html");
      await page.getByAltText("Saved model preview").waitFor();
      await shot("fallback");
    }
    await page.close();
  }
  console.log({ errors });
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
