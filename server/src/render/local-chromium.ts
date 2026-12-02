import { chromium } from "playwright";

export function openChromium(chromiumSandbox = false) {
  return chromium.launch({
    channel: process.env.VISTINK_BROWSER_CHANNEL,
    chromiumSandbox,
    // LCD subpixels create RGB fringes that the e-paper palette would keep.
    args: ["--disable-lcd-text"],
  });
}
