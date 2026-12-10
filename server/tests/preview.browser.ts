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
      [24, 62, 3], // Sunny weather card
      [77, 119, 0], // Sun
      [528, 163, 4], // USD/JPY card
      [24, 232, 5], // Nikkei heading
      [489, 232, 2], // SOX heading
      [644, 232, 2], // Rising VIX heading
      [77, 385, 2], // First badge
      [230, 386, 4], // Second badge
      [536, 386, 5], // Fourth badge
      [5, 465, 1], // Status bar
    ];
    for (const [x, y, id] of landmarks)
      assert.equal(colorIds[y * 800 + x], id, `pixel (${x}, ${y})`);
    assert.deepEqual(
      [...new Set(colorIds.subarray(0, 800 * 45))].sort(),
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
          ".amount, [data-field=outside], .extrema, .details, .quote p, header h1",
        ),
      ].map((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const container = element.matches(".amount")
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
      const heading = document
        .querySelector("header h1")!
        .getBoundingClientRect();
      const place = document
        .querySelector("header .location")!
        .getBoundingClientRect();
      const centeredIndoor = [
        ...document.querySelectorAll(".indoor > div"),
      ].map((cell) => {
        const box = cell.getBoundingClientRect();
        const label = document.createRange();
        label.selectNode(cell.firstChild!);
        const labelBox = label.getBoundingClientRect();
        const value = cell.querySelector("strong")!.getBoundingClientRect();
        const center = (box.left + box.right) / 2;
        return (
          Math.abs((labelBox.left + labelBox.right) / 2 - center) <= 1 &&
          Math.abs((value.left + value.right) / 2 - center) <= 1 &&
          Math.abs(
            (labelBox.top + value.bottom) / 2 - (box.top + box.bottom) / 2,
          ) <= 3
        );
      });
      return {
        fontLoaded: [...document.fonts].some(
          (face) => face.family === "Vistink Noto" && face.status === "loaded",
        ),
        clipped,
        overlaps,
        addresses,
        headerOverlap: heading.right > place.left,
        centeredIndoor,
      };
    });
    assert.equal(layout.fontLoaded, true);
    assert.deepEqual(layout.clipped, [true, true, true]);
    assert.ok(
      layout.overlaps.every((value) => !value),
      JSON.stringify(layout.overlaps),
    );
    assert.deepEqual(layout.addresses, ["192.0.2.245"]);
    assert.equal(layout.headerOverlap, false);
    assert.deepEqual(layout.centeredIndoor, [true, true]);
  } finally {
    await browser.close();
  }
});

test("market cards show direction, do not displace adjacent sections and keep prices black", async () => {
  const browser = await openChromium();
  try {
    const page = await browser.newPage({
      viewport: { width: 800, height: 480 },
    });
    for (const fixture of [demo, stress]) {
      await page.setContent(dashboardHtml(fixture, font));
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const cards = page.locator(".quote");
      const colors = await cards
        .locator("h3")
        .evaluateAll((headings) =>
          headings.map((heading) => getComputedStyle(heading).backgroundColor),
        );
      const green = "rgb(0, 128, 0)";
      const red = "rgb(192, 0, 0)";
      const black = "rgb(0, 0, 0)";
      assert.deepEqual(
        colors,
        fixture === demo
          ? [green, green, green, red, red]
          : [black, black, black, red, green],
      );
      assert.deepEqual(
        await cards
          .locator(".quote-price")
          .evaluateAll((prices) =>
            prices.map((price) => getComputedStyle(price).color),
          ),
        Array(5).fill(black),
      );
      const current = (await page.locator(".current").boundingBox())!;
      const quotes = (await page.locator(".quotes").boundingBox())!;
      const subscriptions = (await page
        .locator(".subscriptions")
        .boundingBox())!;
      const footer = (await page.locator("footer").boundingBox())!;
      assert.equal(current.y, 56);
      assert.equal(current.y + current.height, 188);
      assert.equal(quotes.y, 224);
      assert.equal(quotes.y + quotes.height, 328);
      assert.ok(subscriptions.y > quotes.y + quotes.height);
      assert.ok(subscriptions.y + subscriptions.height <= footer.y);
      assert.equal(footer.y, 452);
    }
    assert.deepEqual(await page.locator(".quote-percent").allTextContents(), [
      "→ 0.00%",
      "—",
      "—",
      "▼ −0.48%",
      "▼ −4.45%",
    ]);
    assert.equal(await page.locator(".quote-price").nth(1).textContent(), "—");
    assert.equal(await page.locator(".quote-change").nth(2).textContent(), "—");
    assert.match(
      (await page.locator(".quote-note").textContent()) ?? "",
      /日次 12\/02・古い情報/,
    );
  } finally {
    await browser.close();
  }
});

test("USD/JPY shows two decimals and any daily or stale note in its blue strip", async () => {
  const browser = await openChromium();
  try {
    const page = await browser.newPage({
      viewport: { width: 800, height: 480 },
    });
    assert.ok("items" in demo.market.usdJpy);
    const items = { ...demo.market.usdJpy.items, price: 158.4 };
    const cases = [
      { fx: { status: "ready", items }, rate: "158.40", notes: [] },
      {
        fx: { status: "stale", items: { ...items, kind: "daily" } },
        rate: "158.40",
        notes: ["日次 12/02", "古い情報"],
      },
      { fx: { status: "unavailable" }, rate: "—", notes: [] },
    ] as const;
    for (const { fx, rate, notes } of cases) {
      await page.setContent(
        dashboardHtml(
          { ...demo, market: { ...demo.market, usdJpy: fx } },
          font,
        ),
      );
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const panel = page.locator(".fx");
      assert.equal(
        await panel.evaluate(
          (element) => getComputedStyle(element).backgroundColor,
        ),
        "rgb(0, 0, 192)",
      );
      assert.deepEqual(
        await panel.locator("small span").allTextContents(),
        notes,
      );
      const rateBox = (await panel
        .getByText(rate, { exact: true })
        .boundingBox())!;
      const labelBox = (await panel
        .getByText("USD/JPY", { exact: true })
        .boundingBox())!;
      const strip = (await panel.boundingBox())!;
      const noteBox = (await panel.locator("small").count())
        ? (await panel.locator("small").boundingBox())!
        : labelBox;
      assert.ok(labelBox.x + labelBox.width <= noteBox.x || !notes.length);
      assert.ok(noteBox.x + noteBox.width < rateBox.x);
      assert.ok(rateBox.x + rateBox.width <= strip.x + strip.width);
      assert.ok(
        rateBox.y >= strip.y &&
          rateBox.y + rateBox.height <= strip.y + strip.height,
      );
    }
  } finally {
    await browser.close();
  }
});

test("weather elements are vertically centered and outdoor temperature is centered in its space", async () => {
  const browser = await openChromium();
  try {
    const page = await browser.newPage({
      viewport: { width: 800, height: 480 },
    });
    for (const [name, fixture] of Object.entries({ demo, stress })) {
      await page.setContent(dashboardHtml(fixture, font));
      const offsets = await page
        .locator(".weather-card")
        .evaluate(async (card) => {
          await document.fonts.ready;
          const centerX = (box: DOMRect) => box.left + box.width / 2;
          const centerY = (box: DOMRect) => box.top + box.height / 2;
          const cardCenter = centerY(card.getBoundingClientRect());
          const icon = card.querySelector("svg")!.getBoundingClientRect();
          const details = card
            .querySelector(".weather")!
            .getBoundingClientRect();
          const outside = card.querySelector("[data-field=outside]")!;
          const temperature = outside.getBoundingClientRect();
          const text = document.createRange();
          text.selectNodeContents(outside);
          return {
            iconY: centerY(icon) - cardCenter,
            temperatureY: centerY(temperature) - cardCenter,
            detailsY: centerY(details) - cardCenter,
            temperatureTextX:
              centerX(text.getBoundingClientRect()) - centerX(temperature),
          };
        });
      assert.ok(
        Object.values(offsets).every((offset) => Math.abs(offset) <= 1),
        `${name} weather center offsets in pixels: ${JSON.stringify(offsets)}`,
      );
    }
  } finally {
    await browser.close();
  }
});

test("daily extremes stay prominent and all weather readings fit", async () => {
  assert.ok("items" in stress.weather);
  const browser = await openChromium();
  try {
    const page = await browser.newPage({
      viewport: { width: 800, height: 480 },
    });
    const conditions = [
      ["sun", "rgb(255, 255, 0)", "rgb(0, 0, 0)"],
      ["rain", "rgb(0, 0, 192)", "rgb(255, 255, 255)"],
      ["cloud", "rgb(255, 255, 255)", "rgb(0, 0, 0)"],
      ["snow", "rgb(255, 255, 255)", "rgb(0, 0, 0)"],
      ["moon", "rgb(255, 255, 255)", "rgb(0, 0, 0)"],
    ] as const;
    for (const [icon, background, color] of conditions) {
      await page.setContent(
        dashboardHtml(
          {
            ...stress,
            weather: {
              ...stress.weather,
              items: {
                ...stress.weather.items,
                icon,
                high: -99,
                low: -100,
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
      const weather = page.locator(".weather-card");
      assert.deepEqual(
        await weather.evaluate((element) => {
          const style = getComputedStyle(element);
          return [style.backgroundColor, style.color];
        }),
        [background, color],
      );
      const extrema = await weather
        .locator(".extrema strong")
        .evaluateAll((values) =>
          values.map((value) => {
            const style = getComputedStyle(value);
            return [
              value.textContent,
              style.color,
              parseFloat(style.fontSize) >= 21,
              Number(style.fontWeight) >= 700,
            ];
          }),
        );
      assert.deepEqual(extrema, [
        ["−99°", color, true, true],
        ["−100°", color, true, true],
      ]);
      const extremaBox = (await weather.locator(".extrema").boundingBox())!;
      const high = (await weather.getByText("最高 −99°").boundingBox())!;
      const low = (await weather.getByText("最低 −100°").boundingBox())!;
      const precipitation = (await weather
        .getByText("降水確率（現在の時間帯）", { exact: true })
        .boundingBox())!;
      const chance = (await weather
        .getByText("100%", { exact: true })
        .boundingBox())!;
      const wind = (await weather
        .getByText("風速", { exact: true })
        .boundingBox())!;
      const speed = (await weather
        .getByText("150.0m/s", { exact: true })
        .boundingBox())!;
      const card = (await weather.boundingBox())!;
      assert.ok(high.x + high.width < low.x);
      assert.ok(low.x + low.width <= extremaBox.x + extremaBox.width);
      assert.ok(extremaBox.y + extremaBox.height <= precipitation.y);
      assert.ok(precipitation.x + precipitation.width <= chance.x);
      assert.ok(wind.x + wind.width <= speed.x);
      assert.ok(precipitation.y + precipitation.height <= wind.y);
      assert.ok(chance.y + chance.height <= speed.y);
      assert.ok(speed.y + speed.height <= card.y + card.height);
      assert.ok(speed.x + speed.width < card.x + card.width);
    }
  } finally {
    await browser.close();
  }
});
