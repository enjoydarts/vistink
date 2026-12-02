import assert from "node:assert/strict";
import { test } from "node:test";
import { pngDimensions } from "../src/providers/logos.ts";
import { rasterizeLogo } from "../src/render/logo.ts";
import { openChromium } from "../src/render/local-chromium.ts";

test("normalizes safe SVG to 56×56 and refuses scripts, external resources and excessive dimensions", async () => {
  const browser = await openChromium();
  const svg = (value: string, size = "24 12") =>
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size}">${value}</svg>`,
    );
  try {
    const format = "image/svg+xml";
    const png = await rasterizeLogo(
      browser,
      svg('<rect width="24" height="12" fill="#e00"/>'),
      format,
    );
    assert.ok(png);
    assert.deepEqual(pngDimensions(png), { width: 56, height: 56 });
    const page = await browser.newPage();
    try {
      const samples = await page.evaluate(async (base64) => {
        const image = new Image();
        image.src = "data:image/png;base64," + base64;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 56;
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(image, 0, 0);
        return [0, 28].map((y) =>
          Array.from(ctx.getImageData(20, y, 1, 1).data),
        );
      }, png.toString("base64"));
      assert.deepEqual(samples, [
        [255, 255, 255, 255],
        [238, 0, 0, 255],
      ]);
    } finally {
      await page.close();
    }
    for (const bad of [
      svg('<script>alert("no")</script>'),
      svg('<use href="https://outside.invalid/icon.svg#icon"/>'),
      svg('<path d="M0 0" fill="url(https://outside.invalid)"/>'),
      svg("<rect/>", "1025 10"),
      Buffer.from("broken"),
    ])
      assert.equal(await rasterizeLogo(browser, bad, format), null);
  } finally {
    await browser.close();
  }
});
