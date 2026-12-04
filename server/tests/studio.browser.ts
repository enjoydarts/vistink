import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { test } from "node:test";
import { fixtureDashboard } from "../fixtures/frame.ts";
import { encodeFrame, sha256 } from "../src/frame.ts";
import type { LocationUpdate } from "../src/location.ts";
import { openChromium } from "../src/render/local-chromium.ts";
import { defaultPageConfig, type PageId } from "../src/pages.ts";
import { palette } from "../src/render/palette.ts";
import { frameApp, type FrameServices } from "../src/routes/frame.ts";

test("the protected Studio shows the exact six colors and submits a same-origin location form", async () => {
  const logoPng = await readFile(
    new URL("../assets/brand/logo-240.png", import.meta.url),
  );
  const pixels = new Uint8Array(384_000);
  pixels.set([0, 1, 2, 3, 4, 5]);
  const frame = encodeFrame(pixels).buffer;
  const digest = await sha256(frame);
  const device = "x".repeat(64);
  let location: LocationUpdate | undefined;
  let selection: PageId | undefined;
  const services: FrameServices = {
    deviceTokens: JSON.stringify({ [device]: "0".repeat(64) }),
    now: () => new Date("2026-12-02T11:00:00Z"),
    buildDashboard: async (telemetry, now) => fixtureDashboard(telemetry, now),
    allowed: async () => true,
    read: async () => ({
      bytes: frame,
      frameSha256: digest,
      semanticSha256: digest,
    }),
    write: async () => {},
    render: async () => {
      throw new Error("Preview should use the saved frame");
    },
  };
  const server = createServer(async (incoming, outgoing) => {
    try {
      if (incoming.url === "/brand/logo-240.png") {
        outgoing.writeHead(200, { "Content-Type": "image/png" }).end(logoPng);
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(chunk as Buffer);
      const headers = new Headers(
        Object.entries(incoming.headers).flatMap<[string, string]>(
          ([name, value]) =>
            value === undefined
              ? []
              : [[name, Array.isArray(value) ? value.join(", ") : value]],
        ),
      );
      headers.set("cf-access-jwt-assertion", "fixture-access");
      const body = Buffer.concat(chunks);
      const request = new Request(new URL(incoming.url ?? "/", origin), {
        headers,
        method: incoming.method,
        body: body.byteLength ? body : undefined,
      });
      const result = await frameApp.fetch(request, services);
      outgoing.writeHead(result.status, Object.fromEntries(result.headers));
      outgoing.end(await result.text());
    } catch {
      outgoing.writeHead(500).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = "http://127.0.0.1:" + address.port;
  services.studio = {
    origin,
    openMeteoEnabled: true,
    reverseGeocodingEnabled: true,
    verify: async (token) => token === "fixture-access",
    allowed: async () => true,
    locationObservedAt: async () => location?.observedAt ?? null,
    updateLocation: async (update) => {
      location = update;
    },
    requestRefresh: async () => {},
    pages: {
      read: async () => defaultPageConfig,
      update: async () => {},
      select: async (_id, page) => {
        selection = page;
      },
    },
  };
  try {
    const browser = await openChromium();
    try {
      const page = await browser.newPage({
        viewport: { width: 375, height: 812 },
        colorScheme: "light",
      });
      await page.goto(origin + "/v1/devices/" + device + "/preview");
      const navigation = page.getByRole("navigation", { name: "Studio" });
      assert.equal(
        await navigation
          .getByRole("link", { name: "画面プレビュー" })
          .getAttribute("href", { timeout: 1000 }),
        "#frame-heading",
      );
      const preview = page.getByRole("region", { name: "最新生成フレーム" });
      const locationPanel = page.getByRole("region", { name: "滞在先の変更" });
      for (const width of [320, 375, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth),
          width,
        );
        const frameBox = await preview.boundingBox();
        const locationBox = await locationPanel.boundingBox();
        assert.ok(frameBox && locationBox);
        assert.ok(
          width === 1440
            ? frameBox.x + frameBox.width < locationBox.x
            : frameBox.y + frameBox.height < locationBox.y,
          "keeps tools next to the preview on desktop and below it on mobile",
        );
      }
      await page.setViewportSize({ width: 375, height: 812 });
      const logo = page.getByRole("img", { name: "Vistink", exact: true });
      await logo.evaluate((image: HTMLImageElement) => image.decode());
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        const brand = await logo.evaluate((image: HTMLImageElement) => {
          const style = getComputedStyle(image);
          return {
            sourceWidth: image.naturalWidth,
            width: parseFloat(style.width),
            height: parseFloat(style.height),
            background: style.backgroundColor,
            wordmarkFilter: getComputedStyle(image.parentElement!, "::after")
              .filter,
            scheme: getComputedStyle(document.documentElement).colorScheme,
          };
        });
        assert.deepEqual(brand, {
          sourceWidth: 240,
          width: 120,
          height: 31.5,
          background: "rgba(0, 0, 0, 0)",
          wordmarkFilter: colorScheme === "dark" ? "invert(1)" : "none",
          scheme: colorScheme,
        });
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth),
          375,
        );
      }
      const drawn = await page
        .locator("canvas")
        .evaluate((canvas: HTMLCanvasElement) =>
          Array.from(canvas.getContext("2d")!.getImageData(0, 0, 6, 1).data),
        );
      assert.deepEqual(
        drawn,
        palette.flatMap((rgb) => [...rgb, 255]),
      );
      const source = page.getByRole("link", {
        name: "「位置参照情報ダウンロードサービス」（国土交通省）",
      });
      assert.equal(await source.count(), 1);
      assert.equal(
        await source.getAttribute("href"),
        "https://nlftp.mlit.go.jp/isj/",
      );
      assert.ok(
        await source.evaluate(
          (link) => parseFloat(getComputedStyle(link).fontSize) >= 16,
        ),
      );
      const imageBottom = await page
        .locator("canvas")
        .evaluate((canvas) => canvas.getBoundingClientRect().bottom);
      assert.ok(
        await source.evaluate(
          (link, bottom) => link.getBoundingClientRect().top >= bottom,
          imageBottom,
        ),
      );
      const weatherSource = page.getByRole("link", {
        name: "Open-Meteo",
        exact: true,
      });
      assert.equal(await weatherSource.count(), 1);
      assert.equal(
        await weatherSource.getAttribute("href"),
        "https://open-meteo.com/",
      );
      assert.ok(
        await weatherSource.evaluate(
          (link, bottom) =>
            link.getBoundingClientRect().top >= bottom &&
            parseFloat(getComputedStyle(link).fontSize) >= 16,
          imageBottom,
        ),
      );
      assert.equal(
        await page
          .getByRole("link", { name: "CC BY 4.0" })
          .getAttribute("href"),
        "https://creativecommons.org/licenses/by/4.0/",
      );
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth),
        375,
      );
      await navigation.getByRole("link", { name: "ページ設定" }).click();
      assert.equal(new URL(page.url()).hash, "#pages-heading");
      await page.getByLabel("プレビューするページ").selectOption("nikkei");
      await page.getByRole("button", { name: "保存済み画像を表示" }).click();
      assert.equal(new URL(page.url()).searchParams.get("page"), "nikkei");
      await page.getByRole("button", { name: /^次回通信で/ }).click();
      assert.equal(selection, "nikkei");
      assert.equal(
        await page.getByRole("status").textContent(),
        "端末の次回通信時に表示するページを指定しました。",
      );
      await page.getByLabel("緯度").fill("35.1234");
      await page.getByLabel("経度").fill("140.2345");
      await page.getByRole("button", { name: "地点を保存" }).click();
      assert.equal(
        await page.getByRole("status").textContent({ timeout: 5000 }),
        "地点を保存しました。",
      );
      assert.ok(location);
      assert.equal(location.latitude, 35.123);
      assert.equal(location.longitude, 140.234);
      assert.equal(
        await page
          .locator("#location-heading + p time")
          .getAttribute("datetime"),
        new Date(location.observedAt).toISOString(),
      );
    } finally {
      await browser.close();
    }
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
