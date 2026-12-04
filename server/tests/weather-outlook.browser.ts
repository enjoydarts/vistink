import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fixtureWeatherOutlook } from "../fixtures/weather-outlook.ts";
import { openChromium } from "../src/render/local-chromium.ts";
import { PlaywrightRenderer } from "../src/render/playwright.ts";
import {
  weatherOutlookHtml,
  weatherOutlookParts,
} from "../src/render/weather-outlook.ts";

const font = await readFile(
  new URL("../assets/fonts/NotoSansJP.woff2", import.meta.url),
  "base64",
);
const timestamp = new Date("2026-12-04T02:00:00Z");

test("weather outlook rasterizes at 800×480 and keeps the chart black and white", async () => {
  const browser = await openChromium();
  try {
    const model = fixtureWeatherOutlook(timestamp);
    const html = weatherOutlookHtml(model, weatherOutlookParts(model), 1, font);
    const { sixColorPng, colorIds } = await new PlaywrightRenderer(
      browser,
    ).render(html);
    assert.equal(sixColorPng.readUInt32BE(16), 800);
    assert.equal(sixColorPng.readUInt32BE(20), 480);
    assert.ok(colorIds.every((id) => id === 0 || id === 1));
    let mapInk = 0;
    for (let y = 90; y < 407; y++) {
      for (let x = 414; x < 784; x++) mapInk += colorIds[y * 800 + x];
    }
    assert.ok(mapInk > 3500 && mapInk < 20000, `unexpected map ink: ${mapInk}`);
  } finally {
    await browser.close();
  }
});

test("long and failed weather data stay within 800×480 without hiding the paragraph or chart", async () => {
  const browser = await openChromium();
  try {
    const page = await browser.newPage({
      viewport: { width: 800, height: 480 },
    });
    let requests = 0;
    await page.route("**/*", (route) => {
      requests++;
      return route.abort();
    });
    const long = fixtureWeatherOutlook(timestamp, 2, 8, true);
    const longUnbroken = {
      ...long,
      overview: {
        ...long.overview,
        value: { ...long.overview.value!, body: "雪が降り続きます".repeat(30) },
      },
    };
    const failed = {
      ...long,
      overview: { ...long.overview, failed: true, stale: true },
      map: { ...long.map, failed: true, stale: true },
    };
    for (const model of [long, longUnbroken, failed]) {
      const parts = weatherOutlookParts(model);
      assert.ok(parts.length > 1);
      for (const [index, part] of parts.entries()) {
        await page.setContent(
          weatherOutlookHtml(model, parts, index + 1, font),
        );
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        const body = page.locator(".overview-body");
        assert.equal(
          await body.textContent(),
          part.replace(/^[\r\n]+|[\r\n]+$/g, ""),
        );
        assert.equal(
          await body.evaluate(
            (text) =>
              text.scrollHeight <= text.clientHeight &&
              text.scrollWidth <= text.clientWidth,
          ),
          true,
        );
        assert.equal(
          await page.locator(".overview .detail").textContent(),
          `${index + 1} / ${parts.length}`,
        );
        assert.equal(
          await page
            .locator(".map img")
            .evaluate(
              (image: HTMLImageElement) =>
                image.complete &&
                image.naturalWidth === 600 &&
                image.naturalHeight === 581 &&
                getComputedStyle(image).objectFit === "contain",
            ),
          true,
        );
        assert.deepEqual(await page.locator("footer").boundingBox(), {
          x: 16,
          y: 440,
          width: 768,
          height: 40,
        });
        const image = (await page.locator(".map img").boundingBox())!;
        const observation = (await page
          .locator(".map figcaption")
          .boundingBox())!;
        assert.ok(
          image.y + image.height <= observation.y,
          "image overlaps observation time",
        );
        assert.ok(
          observation.y + observation.height <= 440,
          "observation time extends into the footer",
        );
        assert.equal(
          await page
            .locator(".status")
            .evaluate((status) => status.getBoundingClientRect().right <= 784),
          true,
        );
      }
    }
    assert.equal(requests, 0);
  } finally {
    await browser.close();
  }
});
