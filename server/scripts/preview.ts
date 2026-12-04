import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { demo, stress } from "../fixtures/dashboard.ts";
import { detailFixtures } from "../fixtures/market-detail.ts";
import { fixtureWeatherOutlook } from "../fixtures/weather-outlook.ts";
import { dashboardHtml } from "../src/render/dashboard.ts";
import { openChromium } from "../src/render/local-chromium.ts";
import { marketDetailHtml } from "../src/render/market-detail.ts";
import { PlaywrightRenderer } from "../src/render/playwright.ts";
import {
  weatherOutlookHtml,
  weatherOutlookParts,
} from "../src/render/weather-outlook.ts";

const output = resolve(process.argv[2] ?? "preview");
const font = await readFile(
  new URL("../assets/fonts/NotoSansJP.woff2", import.meta.url),
  "base64",
);
await mkdir(output, { recursive: true });

const browser = await openChromium();
try {
  const renderer = new PlaywrightRenderer(browser);
  const weather = fixtureWeatherOutlook(new Date(demo.renderedAt));
  const longWeather = fixtureWeatherOutlook(
    new Date(demo.renderedAt),
    2,
    8,
    true,
  );
  const previews = [
    ["demo", dashboardHtml(demo, font)],
    ["stress", dashboardHtml(stress, font)],
    ...detailFixtures.map((detail) => [
      detail.id.toLowerCase(),
      marketDetailHtml(detail, { fontDataBase64: font }),
    ]),
    [
      "weather",
      weatherOutlookHtml(weather, weatherOutlookParts(weather), 1, font),
    ],
    ...weatherOutlookParts(longWeather).map((_, index, parts) => [
      `weather-long-${index + 1}`,
      weatherOutlookHtml(longWeather, parts, index + 1, font),
    ]),
  ];
  for (const [name, html] of previews) {
    const { png, sixColorPng } = await renderer.render(html);
    await Promise.all([
      writeFile(resolve(output, name + ".html"), html),
      writeFile(resolve(output, name + ".png"), png),
      writeFile(resolve(output, name + "-6color.png"), sixColorPng),
    ]);
  }
  const license = await readFile(
    new URL("../assets/fonts/OFL.txt", import.meta.url),
  );
  await writeFile(resolve(output, "OFL.txt"), license);
  console.log(output);
} finally {
  await browser.close();
}
