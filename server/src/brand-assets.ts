import appleTouchIcon from "../assets/brand/apple-touch-icon.png";
import favicon from "../assets/brand/favicon.ico";
import icon192 from "../assets/brand/icon-192.png";
import icon32 from "../assets/brand/icon-32.png";
import icon512 from "../assets/brand/icon-512.png";
import logo from "../assets/brand/logo-240.png";
import socialImage from "../assets/brand/og-image-1200x630.png";
import { brandPath, studioTitle, tagline } from "./brand.ts";

const manifest = JSON.stringify({
  id: "/",
  name: studioTitle,
  short_name: "Vistink",
  description: tagline,
  lang: "ja",
  start_url: "/",
  scope: "/",
  display: "standalone",
  background_color: "#FEFEFE",
  icons: [
    { src: brandPath.icon192, sizes: "192x192", type: "image/png" },
    { src: brandPath.icon512, sizes: "512x512", type: "image/png" },
  ],
});

const publicAssets = new Map<
  string,
  { content: ArrayBuffer | string; mime: string }
>([
  [brandPath.logo, { content: logo, mime: "image/png" }],
  [brandPath.icon, { content: icon32, mime: "image/png" }],
  [brandPath.icon192, { content: icon192, mime: "image/png" }],
  [brandPath.icon512, { content: icon512, mime: "image/png" }],
  [brandPath.favicon, { content: favicon, mime: "image/x-icon" }],
  [brandPath.appleTouchIcon, { content: appleTouchIcon, mime: "image/png" }],
  [brandPath.socialImage, { content: socialImage, mime: "image/png" }],
  [
    brandPath.manifest,
    { content: manifest, mime: "application/manifest+json" },
  ],
]);

export function publicBrandResponse(request: Request) {
  if (request.method !== "GET" && request.method !== "HEAD") return undefined;
  const asset = publicAssets.get(new URL(request.url).pathname);
  if (!asset) return undefined;
  return new Response(request.method === "HEAD" ? null : asset.content, {
    headers: {
      "Cache-Control": "public, max-age=86400",
      "Content-Type": asset.mime,
      "X-Content-Type-Options": "nosniff",
    },
  });
}
