import type { BrowserContextOptions, Page } from "playwright";
import { width, height } from "./dashboard.ts";
import { quantize } from "./palette.ts";
import type { Renderer } from "./renderer.ts";

export interface RasterBrowser {
  newContext(options: BrowserContextOptions): Promise<{
    newPage(): Promise<RasterPage>;
    close(): Promise<void>;
  }>;
}

interface RasterPage extends Pick<
  Page,
  "evaluate" | "screenshot" | "setContent"
> {
  route(
    url: string,
    handler: (route: { abort(): Promise<void> }) => Promise<void>,
  ): Promise<unknown>;
}

export class PlaywrightRenderer implements Renderer {
  private readonly browser: RasterBrowser;

  constructor(browser: RasterBrowser) {
    this.browser = browser;
  }

  async render(html: string) {
    return this.capture(html, async (page, png, indexed) => {
      const encoded = await page.evaluate(
        ({ width, height, data }) => {
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const canvasPixels = Uint8ClampedArray.from(atob(data), (byte) =>
            byte.charCodeAt(0),
          );
          canvas
            .getContext("2d")!
            .putImageData(new ImageData(canvasPixels, width, height), 0, 0);
          return canvas.toDataURL("image/png").split(",")[1];
        },
        { width, height, data: Buffer.from(indexed.rgba).toString("base64") },
      );
      return {
        png,
        sixColorPng: Buffer.from(encoded, "base64"),
        colorIds: indexed.ids,
      };
    });
  }

  async renderColorIds(html: string) {
    return this.capture(html, (_page, _png, { ids }) => ids);
  }

  private async capture<T>(
    html: string,
    read: (
      page: RasterPage,
      png: Buffer,
      indexed: ReturnType<typeof quantize>,
    ) => T | Promise<T>,
  ): Promise<T> {
    const context = await this.browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
      serviceWorkers: "block",
      javaScriptEnabled: false,
    });
    try {
      const page = await context.newPage();
      await page.route("**/*", (route) => route.abort());
      await page.setContent(html);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const png = await page.screenshot({ type: "png" });

      const rgba = await page.evaluate(async (base64) => {
        const image = new Image();
        image.src = "data:image/png;base64," + base64;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(image, 0, 0);
        const pixels = ctx.getImageData(0, 0, image.width, image.height).data;
        // Chunk the conversion to stay within V8's argument limit.
        let binary = "";
        for (let index = 0; index < pixels.length; index += 16_384) {
          binary += String.fromCharCode(
            ...pixels.subarray(index, index + 16_384),
          );
        }
        return btoa(binary);
      }, png.toString("base64"));

      const indexed = quantize({
        width,
        height,
        rgba: Buffer.from(rgba, "base64"),
      });
      return await read(page, png, indexed);
    } finally {
      await context.close();
    }
  }
}
