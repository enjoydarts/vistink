import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { demo, stress } from "../fixtures/dashboard.ts";
import { dashboardHtml } from "../src/render/dashboard.ts";
import { openChromium } from "../src/render/local-chromium.ts";
import { PlaywrightRenderer } from "../src/render/playwright.ts";

const output = resolve(process.argv[2] ?? "preview");
const fixtures = { demo, stress };
const font = await readFile(
  new URL("../assets/fonts/NotoSansJP.woff2", import.meta.url),
  "base64",
);
await mkdir(output, { recursive: true });

const browser = await openChromium();
try {
  const renderer = new PlaywrightRenderer(browser);
  for (const [name, fixture] of Object.entries(fixtures)) {
    const html = dashboardHtml(fixture, font);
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
