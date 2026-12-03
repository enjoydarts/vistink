import type { RasterBrowser } from "./playwright.ts";
import {
  maxLogoSourceBytes,
  pngDimensions,
  type LogoMedia,
} from "../providers/logos.ts";

export async function rasterizeLogo(
  browser: RasterBrowser,
  bytes: Uint8Array,
  media: LogoMedia,
  signal?: AbortSignal,
): Promise<Buffer | null> {
  signal?.throwIfAborted();
  if (bytes.length === 0 || bytes.length > maxLogoSourceBytes) return null;
  if (media === "image/png") {
    const dimensions = pngDimensions(bytes);
    if (!dimensions || dimensions.width > 1024 || dimensions.height > 1024)
      return null;
  }
  const context = await browser.newContext({
    javaScriptEnabled: false,
    serviceWorkers: "block",
  });
  let closing: Promise<void> | undefined;
  const close = () => (closing ??= context.close().catch(() => {}));
  signal?.addEventListener("abort", close, { once: true });
  try {
    signal?.throwIfAborted();
    const page = await context.newPage();
    await page.route("**/*", (route) => route.abort());
    await page.setContent(
      `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:">`,
    );
    const base64 = Buffer.from(bytes).toString("base64");
    const result = await page.evaluate(
      async ({ media, base64 }) => {
        let { width, height } = { width: 0, height: 0 };
        let imageSource = `data:${media};base64,${base64}`;
        if (media === "image/svg+xml") {
          const raw = new TextDecoder("utf-8", { fatal: true }).decode(
            Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)),
          );
          if (/<!\s*(?:DOCTYPE|ENTITY)/i.test(raw)) return null;
          const root = new DOMParser().parseFromString(
            raw,
            "image/svg+xml",
          ).documentElement;
          const svgNamespace = "http://www.w3.org/2000/svg";
          if (root.localName !== "svg" || root.namespaceURI !== svgNamespace)
            return null;

          const tags = new Set([
            "svg",
            "path",
            "g",
            "title",
            "desc",
            "rect",
            "circle",
            "ellipse",
            "line",
            "polygon",
            "polyline",
            "defs",
            "linearGradient",
            "radialGradient",
            "stop",
            "clipPath",
            "mask",
          ]);
          const elements = [root, ...root.querySelectorAll("*")];
          if (elements.length > 256) return null;
          for (const element of elements) {
            if (
              element.namespaceURI !== svgNamespace ||
              !tags.has(element.localName)
            )
              return null;
            for (const attr of element.attributes) {
              if (
                /^on/i.test(attr.localName) ||
                attr.localName === "href" ||
                attr.localName === "src" ||
                attr.localName === "base" ||
                attr.localName === "style" ||
                attr.value.length > 32_000 ||
                (/url\s*\(/i.test(attr.value) &&
                  !/^url\(#[a-zA-Z0-9_.:-]+\)$/.test(attr.value))
              )
                return null;
            }
          }
          const viewBox = root
            .getAttribute("viewBox")
            ?.trim()
            .split(/[ ,]+/)
            .map(Number);
          const rawWidth = root.getAttribute("width");
          const rawHeight = root.getAttribute("height");
          if (
            viewBox &&
            (viewBox.length !== 4 ||
              !viewBox.every(Number.isFinite) ||
              viewBox[2] <= 0 ||
              viewBox[3] <= 0 ||
              viewBox[2] > 1024 ||
              viewBox[3] > 1024)
          )
            return null;
          const length = (attr: string | null, fallback: number | undefined) =>
            attr === null
              ? (fallback ?? 0)
              : /^\d+(?:\.\d+)?(?:px)?$/.test(attr)
                ? Number.parseFloat(attr)
                : 0;
          width = length(rawWidth, viewBox?.[2] ?? 300);
          height = length(rawHeight, viewBox?.[3] ?? 150);
          if (width <= 0 || height <= 0 || width > 1024 || height > 1024)
            return null;
          root.setAttribute("width", String(width));
          root.setAttribute("height", String(height));
          imageSource =
            "data:image/svg+xml," +
            encodeURIComponent(new XMLSerializer().serializeToString(root));
        }

        const image = new Image();
        image.src = imageSource;
        await image.decode();
        if (
          !image.naturalWidth ||
          !image.naturalHeight ||
          image.naturalWidth > 1024 ||
          image.naturalHeight > 1024
        )
          return null;
        width ||= image.naturalWidth;
        height ||= image.naturalHeight;
        const scale = Math.min(56 / width, 56 / height);
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 56;
        const ctx = canvas.getContext("2d")!;
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, 56, 56);
        ctx.drawImage(
          image,
          (56 - width * scale) / 2,
          (56 - height * scale) / 2,
          width * scale,
          height * scale,
        );
        return canvas.toDataURL("image/png").split(",")[1];
      },
      { media, base64 },
    );
    signal?.throwIfAborted();
    return result ? Buffer.from(result, "base64") : null;
  } catch {
    return null;
  } finally {
    signal?.removeEventListener("abort", close);
    await close();
  }
}
