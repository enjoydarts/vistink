import { timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { readBounded } from "../src/body.ts";
import { embedDashboardFont } from "../src/render/dashboard.ts";
import { openChromium, PlaywrightRenderer } from "../src/render/playwright.ts";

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
  new URL("../assets/fonts/NotoSansJP.ttf", import.meta.url),
  "base64",
);
const browser = await openChromium();
const renderer = new PlaywrightRenderer(browser);
let busy = false;

const http = createServer(
  { requestTimeout: 10_000 },
  async (request, response) => {
    response.setHeader("Cache-Control", "private, no-store, no-transform");
    const candidate = Buffer.from(request.headers.authorization ?? "");
    if (request.method !== "POST" || request.url !== "/render") {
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
    if (
      request.headers["content-type"] !== "text/html; charset=utf-8" ||
      request.headers.origin
    ) {
      response.writeHead(415).end();
      return;
    }
    if (busy) {
      response.writeHead(503).end();
      return;
    }
    busy = true;
    try {
      const bytes = await readBounded(Readable.toWeb(request), 64 * 1024);
      const html = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      const { colorIds } = await renderer.render(
        embedDashboardFont(html, font),
      );
      response.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Length": colorIds.byteLength,
      });
      response.end(colorIds);
    } catch {
      response.writeHead(503).end();
    } finally {
      busy = false;
    }
  },
);
http.listen(port, "127.0.0.1", () =>
  console.log(`Vistink fixture renderer on 127.0.0.1:${port}`),
);

function shutdown() {
  http.close();
  http.closeAllConnections();
  void browser.close().catch(() => {});
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
