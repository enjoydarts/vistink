import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { demo, stress } from "../fixtures/dashboard.ts";
import { openChromium } from "../src/render/local-chromium.ts";
import { PlaywrightRenderer } from "../src/render/playwright.ts";
import { dashboardHtml } from "../src/render/dashboard.ts";

const font = await readFile(
  new URL("../assets/fonts/NotoSansJP.woff2", import.meta.url),
  "base64",
);

test("800×480 Japanese fixture is rasterized and the reference landmarks retain their colors", async () => {
  const browser = await openChromium();
  try {
    const renderer = new PlaywrightRenderer(browser);
    const html = dashboardHtml(demo, font);
    const { png, sixColorPng, colorIds } = await renderer.render(html);
    assert.deepEqual(await renderer.renderColorIds(html), colorIds);
    for (const buffer of [png, sixColorPng]) {
      assert.equal(buffer.subarray(1, 4).toString(), "PNG");
      assert.equal(buffer.readUInt32BE(16), 800);
      assert.equal(buffer.readUInt32BE(20), 480);
    }
    assert.equal(colorIds.length, 384_000);
    assert.deepEqual([...new Set(colorIds)].sort(), [0, 1, 2, 3, 4, 5]);
    const landmarks = [
      [5, 5, 0], // White background
      [69, 119, 3], // Sun
      [81, 365, 2], // First badge
      [238, 364, 4], // Second badge
      [539, 365, 5], // Fourth badge
      [5, 465, 1], // Status bar
    ];
    for (const [x, y, id] of landmarks)
      assert.equal(colorIds[y * 800 + x], id, `pixel (${x}, ${y})`);
    assert.deepEqual(
      [...new Set(colorIds.subarray(0, 800 * 48))].sort(),
      [0, 1],
    );

    // Chromium's font hinting differs between Linux and macOS.
    const goldenPath =
      process.platform === "linux"
        ? "golden/demo-6color-linux.png"
        : "golden/demo-6color.png";
    const golden = await readFile(
      new URL(goldenPath, import.meta.url),
      "base64",
    );
    const page = await browser.newPage();
    try {
      const actual = Buffer.from(sixColorPng).toString("base64");
      const regions = await page.evaluate(
        async ({ actual, golden }) => {
          async function pixels(png: string) {
            const image = new Image();
            image.src = "data:image/png;base64," + png;
            await image.decode();
            const canvas = document.createElement("canvas");
            canvas.width = image.width;
            canvas.height = image.height;
            const context = canvas.getContext("2d")!;
            context.drawImage(image, 0, 0);
            return new Uint32Array(
              context.getImageData(0, 0, image.width, image.height).data.buffer,
            );
          }
          const [result, baseline] = await Promise.all([
            pixels(actual),
            pixels(golden),
          ]);
          const deltas = [];
          // Compare small regions so missing text is visible amid white space.
          for (let top = 0; top < 480; top += 40) {
            for (let left = 0; left < 800; left += 40) {
              let changed = 0;
              for (let y = top; y < top + 40; y++) {
                for (let x = left; x < left + 40; x++) {
                  const index = y * 800 + x;
                  if (result[index] !== baseline[index]) changed++;
                }
              }
              if (changed > 80) deltas.push({ left, top, changed });
            }
          }
          return deltas;
        },
        { actual, golden },
      );
      assert.deepEqual(
        regions,
        [],
        "rendered output differs from the golden PNG",
      );
    } finally {
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test("long synthetic values stay within their allocated areas and load the embedded Japanese font", async () => {
  const browser = await openChromium();
  try {
    const page = await browser.newPage({
      viewport: { width: 800, height: 480 },
    });
    await page.route("**/*", (route) => route.abort());
    await page.setContent(dashboardHtml(stress, font));
    const layout = await page.evaluate(async () => {
      await document.fonts.ready;
      const clipped = [
        ...document.querySelectorAll(".location, [data-field=ssid], .version"),
      ].map((element) => element.scrollWidth > element.clientWidth);
      const overlaps = [
        ...document.querySelectorAll(
          ".amount, .day p, [data-field=outside], .extrema, .details, header h1",
        ),
      ].map((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const container = element.matches(".amount, .day p")
          ? element.parentElement!
          : element;
        return (
          range.getBoundingClientRect().width >
          container.getBoundingClientRect().width
        );
      });
      const addresses = [...document.querySelectorAll("[data-field=ipv4]")].map(
        (element) => element.textContent,
      );
      return {
        fontLoaded: [...document.fonts].some(
          (face) => face.family === "Vistink Noto" && face.status === "loaded",
        ),
        clipped,
        overlaps,
        addresses,
      };
    });
    assert.equal(layout.fontLoaded, true);
    assert.deepEqual(layout.clipped, [true, true, true]);
    assert.ok(
      layout.overlaps.every((value) => !value),
      JSON.stringify(layout.overlaps),
    );
    assert.deepEqual(layout.addresses, ["192.0.2.245"]);
  } finally {
    await browser.close();
  }
});

test("USD/JPY aligns with the weather rows and keeps the reference date above the rate", async () => {
  const browser = await openChromium();
  try {
    const page = await browser.newPage({
      viewport: { width: 800, height: 480 },
    });
    const datedRate = { rate: 158.4, observedAt: "2026-12-01" };
    const cases = [
      {
        fx: { status: "ready", items: datedRate },
        rate: "158.40",
        reference: "日次基準値 12/01",
        statusLabel: "",
      },
      {
        fx: { status: "stale", items: datedRate },
        rate: "158.40",
        reference: "日次基準値 12/01",
        statusLabel: "古い情報",
      },
      { fx: demo.fx, rate: "158.42", reference: "日次基準値", statusLabel: "" },
      {
        fx: { status: "unavailable" },
        rate: "--",
        reference: "",
        statusLabel: "取得不可",
      },
      {
        fx: { status: "unconfigured" },
        rate: "--",
        reference: "",
        statusLabel: "未設定",
      },
    ] as const;
    for (const { fx, rate, reference, statusLabel } of cases) {
      await page.setContent(dashboardHtml({ ...demo, fx }, font));
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const panel = page.locator(".fx");
      const value = panel.getByText(rate, { exact: true });
      const captionBox = (await panel.getByText("USD/JPY").boundingBox())!;
      const rateBox = (await value.boundingBox())!;
      const weatherLabel = (await page
        .locator(".details dt")
        .first()
        .boundingBox())!;
      const weatherValue = (await page
        .locator(".details dd")
        .first()
        .boundingBox())!;
      const forecastBox = (await page.locator(".forecast").boundingBox())!;
      assert.ok(
        captionBox.y + captionBox.height <= rateBox.y,
        "USD/JPY caption must be above the rate",
      );
      assert.equal(rateBox.x, captionBox.x);
      assert.equal(captionBox.y, weatherLabel.y);
      assert.equal(rateBox.y, weatherValue.y);
      assert.ok(
        rateBox.y + rateBox.height < forecastBox.y,
        "rate overlaps the forecast",
      );
      assert.ok(
        await value.evaluate(
          (element) => parseFloat(getComputedStyle(element).fontSize) >= 26,
        ),
      );
      const dateLabel = panel.getByText(/日次基準値/);
      if (reference) {
        assert.equal(await dateLabel.textContent(), reference);
        const dateBox = (await dateLabel.boundingBox())!;
        assert.equal(dateBox.y, captionBox.y);
        assert.ok(dateBox.x > captionBox.x + captionBox.width);
        assert.ok(
          await dateLabel.evaluate(
            (element) => parseFloat(getComputedStyle(element).fontSize) >= 14,
          ),
        );
      } else {
        assert.equal(await dateLabel.count(), 0);
      }
      if ("items" in fx && fx.items.observedAt) {
        assert.equal(await dateLabel.getAttribute("datetime"), "2026-12-01");
      }

      const status = panel.getByText(/^(古い情報|取得不可|未設定)$/);
      if (statusLabel) {
        assert.equal(await status.textContent(), statusLabel);
        const statusBox = (await status.boundingBox())!;
        assert.ok(statusBox.x > rateBox.x + rateBox.width);
        assert.ok(statusBox.y >= rateBox.y);
        assert.ok(statusBox.y + statusBox.height <= rateBox.y + rateBox.height);
      } else {
        assert.equal(await status.count(), 0);
      }
    }
  } finally {
    await browser.close();
  }
});

test("weather values are legible under their labels at the largest supported readings", async () => {
  assert.ok("items" in stress.weather);
  const browser = await openChromium();
  try {
    const page = await browser.newPage({
      viewport: { width: 800, height: 480 },
    });
    await page.setContent(
      dashboardHtml(
        {
          ...stress,
          weather: {
            ...stress.weather,
            items: {
              ...stress.weather.items,
              source: "Open-Meteo",
              rainChance: 100,
              wind: 150,
            },
          },
        },
        font,
      ),
    );
    await page.evaluate(() => document.fonts.ready.then(() => undefined));

    const details = page.locator(".details");
    const values = details.getByText(/100%|150\.0m\/s/);
    const fontSizes = await values.evaluateAll((elements) =>
      elements.map((element) => parseFloat(getComputedStyle(element).fontSize)),
    );
    assert.deepEqual(
      fontSizes.map((size) => size >= 22),
      [true, true],
    );

    const labels = details.getByText(/^(降水確率（現在の時間帯）|風速)$/);
    assert.equal(await labels.count(), 2);
    const extrema = (await page.locator(".extrema").boundingBox())!;
    const forecast = (await page.locator(".forecast").boundingBox())!;
    const indoor = (await page.locator(".metrics").boundingBox())!;
    const windLabel = (await labels.nth(1).boundingBox())!;
    for (const index of [0, 1]) {
      const label = (await labels.nth(index).boundingBox())!;
      const value = (await values.nth(index).boundingBox())!;
      const rightEdge = index === 0 ? windLabel.x : indoor.x;
      assert.ok(extrema.y + extrema.height <= label.y);
      assert.ok(label.y + label.height <= value.y);
      assert.ok(value.y + value.height < forecast.y);
      assert.equal(label.x, value.x);
      for (const element of [labels.nth(index), values.nth(index)]) {
        const textRight = await element.evaluate((node) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          return range.getBoundingClientRect().right;
        });
        assert.ok(textRight <= rightEdge, "adjacent columns overlap");
      }
    }
  } finally {
    await browser.close();
  }
});
