import { launch } from "@cloudflare/playwright";
import dashboardFont from "../../assets/fonts/NotoSansJP.woff2";
import type { LogoMedia } from "../providers/logos.ts";
import { embedDashboardFont } from "./dashboard.ts";
import { rasterizeLogo } from "./logo.ts";
import { PlaywrightRenderer } from "./playwright.ts";

async function withBrowser<T>(
  binding: BrowserRun,
  signal: AbortSignal,
  run: (browser: Awaited<ReturnType<typeof launch>>) => Promise<T>,
) {
  signal.throwIfAborted();
  const browser = await launch(binding, {
    guardrails: { allowedDomains: [] },
    recording: false,
    keep_alive: 10_000,
  });
  let closing: Promise<void> | undefined;
  const close = () => (closing ??= browser.close().catch(() => {}));
  signal.addEventListener("abort", close, { once: true });
  try {
    signal.throwIfAborted();
    const result = await run(browser);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener("abort", close);
    await close();
  }
}

export function renderCloudFrame(
  binding: BrowserRun,
  html: string,
  signal: AbortSignal,
) {
  return withBrowser(binding, signal, async (browser) => {
    const font = Buffer.from(dashboardFont).toString("base64");
    return new PlaywrightRenderer(browser).renderColorIds(
      embedDashboardFont(html, font),
    );
  });
}

export function renderCloudLogo(
  binding: BrowserRun,
  bytes: Uint8Array,
  media: LogoMedia,
  signal: AbortSignal,
) {
  return withBrowser(binding, signal, async (browser) => {
    const png = await rasterizeLogo(browser, bytes, media);
    if (!png) throw new Error("Logo rasterization failed");
    return png;
  });
}
