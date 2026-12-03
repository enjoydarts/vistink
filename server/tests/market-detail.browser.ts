import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { stress } from "../fixtures/dashboard.ts";
import { detailFixtures } from "../fixtures/market-detail.ts";
import { openChromium } from "../src/render/local-chromium.ts";
import {
  marketDetailHtml,
  type MarketDetail,
} from "../src/render/market-detail.ts";
import { PlaywrightRenderer } from "../src/render/playwright.ts";

const fontDataBase64 = await readFile(
  new URL("../assets/fonts/NotoSansJP.woff2", import.meta.url),
  "base64",
);

test("all six market detail pages rasterize at 800×480 with inverse VIX color", async () => {
  const browser = await openChromium();
  try {
    const renderer = new PlaywrightRenderer(browser);
    for (const [index, detail] of detailFixtures.entries()) {
      const html = marketDetailHtml(detail, { fontDataBase64 });
      const { sixColorPng, colorIds } = await renderer.render(html);
      assert.equal(sixColorPng.readUInt32BE(16), 800);
      assert.equal(sixColorPng.readUInt32BE(20), 480);
      assert.ok(colorIds.every((id) => id <= 5));
      assert.equal(colorIds[8 * 800 + 8], 0, `${detail.id} header`);
      assert.equal(
        colorIds[65 * 800 + 775],
        [5, 5, 5, 2, 2, 5][index],
        `${detail.id} change card`,
      );
      assert.equal(colorIds[465 * 800 + 5], 1, `${detail.id} status bar`);
      assert.ok(
        colorIds
          .subarray(148 * 800 + 20, 148 * 800 + 510)
          .every((id) => id === 0),
        `${detail.id} price glyphs overlap the timestamp row`,
      );
      assert.ok(
        colorIds.subarray(190 * 800, 353 * 800).includes(4),
        `${detail.id} blue closing-price chart`,
      );
    }
  } finally {
    await browser.close();
  }
});

test("detail layout fits long values and distinguishes stale, closed and unavailable data", async () => {
  const browser = await openChromium();
  try {
    const page = await browser.newPage({
      viewport: { width: 800, height: 480 },
    });
    const vix = detailFixtures[4];
    assert.ok("items" in vix.quote && "items" in vix.history);
    const fixtures: MarketDetail[] = [
      {
        ...vix,
        location: stress.location,
        device: stress.device,
        quote: {
          status: "stale",
          items: {
            ...vix.quote.items,
            price: 123456789.12,
            previousClose: 987654321000.12,
            change: -864197531211,
            changePercent: -87.5,
            marketState: "closed",
          },
        },
        history: { status: "stale", items: vix.history.items },
      },
      {
        ...vix,
        quote: { status: "unavailable" },
        quoteFetchedAt: null,
        history: { status: "unconfigured" },
      },
    ];
    for (const detail of fixtures) {
      await page.setContent(marketDetailHtml(detail, { fontDataBase64 }));
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const overlaps = await page.evaluate(() => {
        const blocks = [
          ...document.querySelectorAll(
            ".summary, .quote-notes, figure, .stats, footer",
          ),
        ];
        const bounds = blocks.map((block) => block.getBoundingClientRect());
        return bounds.some(
          (box, index) => index > 0 && box.top < bounds[index - 1].bottom,
        );
      });
      assert.equal(overlaps, false, "detail sections overlap");
      const overflow = await page
        .locator(".latest strong, .change-card strong, .stats dd")
        .evaluateAll((values) =>
          values.some((value) => value.scrollWidth > value.clientWidth),
        );
      assert.equal(overflow, false, "numeric values overflow");
      assert.equal(await page.locator(".page-position").textContent(), "6 / 7");
      if (detail.quote.status === "stale") {
        assert.equal(await page.locator(".change-card.gain").count(), 1);
        assert.ok(
          await page.getByText("▼ −87.50%", { exact: true }).isVisible(),
        );
        assert.equal(await page.getByText("休場", { exact: true }).count(), 1);
        assert.equal(
          await page.getByText("古い情報", { exact: true }).count(),
          1,
        );
        assert.equal(
          await page.getByText("履歴 古い情報", { exact: true }).count(),
          1,
        );
        assert.ok(
          await page
            .locator("[data-field=ssid]")
            .evaluate((element) => element.scrollWidth > element.clientWidth),
        );
      } else {
        assert.equal(await page.locator(".latest strong").textContent(), "—");
        assert.equal(await page.locator(".empty-chart").textContent(), "—");
        assert.equal(
          await page.getByText("履歴 未設定", { exact: true }).count(),
          1,
        );
      }
    }
  } finally {
    await browser.close();
  }
});
