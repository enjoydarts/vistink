import { launch } from "@cloudflare/playwright";
import dashboardFont from "../../assets/fonts/NotoSansJP.woff2";
import type { LogoMedia } from "../providers/logos.ts";
import { embedDashboardFont } from "./dashboard.ts";
import { rasterizeLogo } from "./logo.ts";
import { PlaywrightRenderer } from "./playwright.ts";
import { requestBrowser } from "./request-browser.ts";

export function cloudRenderer(binding: BrowserRun, signal: AbortSignal) {
  const session = requestBrowser(
    () =>
      launch(binding, {
        guardrails: { allowedDomains: [] },
        recording: false,
        keep_alive: 10_000,
      }),
    signal,
  );
  return {
    renderFrame: (html: string) =>
      session.use((browser) => {
        const font = Buffer.from(dashboardFont).toString("base64");
        return new PlaywrightRenderer(browser).renderColorIds(
          embedDashboardFont(html, font),
        );
      }),
    renderLogo: (bytes: Uint8Array, media: LogoMedia, deadline: AbortSignal) =>
      session.use(async (browser) => {
        const png = await rasterizeLogo(browser, bytes, media, deadline);
        if (!png) throw new Error("Logo rasterization failed");
        return png;
      }),
    close: session.close,
  };
}
