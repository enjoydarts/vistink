import { timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { readBounded } from "../src/body.ts";
import { isLogoMedia } from "../src/providers/logo-media.ts";
import { maxLogoSourceBytes } from "../src/providers/logos.ts";
import { embedDashboardFont } from "../src/render/dashboard.ts";
import { rasterizeLogo } from "../src/render/logo.ts";
import { openChromium } from "../src/render/local-chromium.ts";
import { PlaywrightRenderer } from "../src/render/playwright.ts";

const token = process.env.VISTINK_RENDERER_TOKEN;
const port = Number(process.env.VISTINK_RENDERER_PORT ?? "8788");
if (!Number.isInteger(port) || port < 1024 || port > 65535)
  throw new Error("Invalid renderer port");
if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
  throw new Error(
    "Set VISTINK_RENDERER_TOKEN to an independent 32-byte random base64url credential",
  );
}
const authorization = Buffer.from("Bearer " + token);
const font = await readFile(
  new URL("../assets/fonts/NotoSansJP.woff2", import.meta.url),
  "base64",
);
const browser = await openChromium();
const renderer = new PlaywrightRenderer(browser);
let busy = false;
let logoJobs = 0;
let logoBrowser:
  Promise<Awaited<ReturnType<typeof openChromium>> | null> | undefined;

const http = createServer(
  { requestTimeout: 10_000 },
  async (request, response) => {
    response.setHeader("Cache-Control", "private, no-store, no-transform");
    const candidate = Buffer.from(request.headers.authorization ?? "");
    if (
      request.method !== "POST" ||
      (request.url !== "/render" && request.url !== "/logo")
    ) {
      response.writeHead(404).end();
      return;
    }
    if (
      candidate.length !== authorization.length ||
      !timingSafeEqual(candidate, authorization)
    ) {
      response.writeHead(401).end();
      return;
    }
    const media = request.headers["content-type"];
    if (request.headers.origin) {
      response.writeHead(415).end();
      return;
    }

    if (request.url === "/logo") {
      if (!isLogoMedia(media)) {
        response.writeHead(415).end();
        return;
      }
      if (logoJobs >= 5) {
        response.writeHead(503).end();
        return;
      }
      logoJobs++;
      try {
        const bytes = await readBounded(
          Readable.toWeb(request),
          maxLogoSourceBytes,
        );
        logoBrowser ??= openChromium(true).catch(() => null);
        const isolated = await logoBrowser;
        const png = isolated
          ? await rasterizeLogo(isolated, bytes, media)
          : null;
        if (png) {
          response
            .writeHead(200, {
              "Content-Type": "image/png",
              "Content-Length": png.byteLength,
            })
            .end(png);
        } else {
          response.writeHead(422).end();
        }
      } catch {
        response.writeHead(422).end();
      } finally {
        logoJobs--;
      }
      return;
    }

    if (media !== "text/html; charset=utf-8") {
      response.writeHead(415).end();
      return;
    }
    if (busy) {
      response.writeHead(503).end();
      return;
    }
    busy = true;
    try {
      const bytes = await readBounded(Readable.toWeb(request), 128 * 1024);
      const html = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      const colorIds = await renderer.renderColorIds(
        embedDashboardFont(html, font),
      );
      response
        .writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": colorIds.byteLength,
        })
        .end(colorIds);
    } catch {
      response.writeHead(503).end();
    } finally {
      busy = false;
    }
  },
);
http.listen(port, "127.0.0.1", () =>
  console.log(`Vistink local renderer on 127.0.0.1:${port}`),
);

function shutdown() {
  http.close();
  http.closeAllConnections();
  void browser.close().catch(() => {});
  void logoBrowser?.then((instance) => instance?.close()).catch(() => {});
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
