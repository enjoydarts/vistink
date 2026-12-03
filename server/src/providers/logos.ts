import { readBounded } from "../body.ts";
import { sha256 } from "../frame.ts";

export type LogoMedia = "image/svg+xml" | "image/png";
export const maxLogoSourceBytes = 1024 * 1024;
export const maxLogoPngBytes = 15_000;

export interface CachedLogo {
  png: string;
  etag: string | null;
  checkedAt: number;
}
export interface LogoCache {
  read(id: string): Promise<CachedLogo | null>;
  write(id: string, logo: CachedLogo): Promise<void>;
}
export type NormalizeLogo = (
  bytes: Uint8Array<ArrayBuffer>,
  type: LogoMedia,
  signal: AbortSignal,
) => Promise<Uint8Array>;

const day = 86_400_000;
const signature = [
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
];

export function pngDimensions(bytes: Uint8Array) {
  if (
    bytes.length < 24 ||
    !signature.every((byte, index) => bytes[index] === byte)
  )
    return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  return width && height ? { width, height } : null;
}

function approvedUrl(raw: string) {
  try {
    const url = new URL(raw);
    if (
      url.origin === "https://cycrio.com" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      /^\/service-logos\/[a-z0-9_-]{1,100}\.(svg|png)$/.test(url.pathname)
    )
      return url;
  } catch {
    return null;
  }
  return null;
}

export async function getLogo(
  raw: string,
  now: number,
  cache: LogoCache,
  normalize: NormalizeLogo,
  fetcher: (url: URL, init?: RequestInit) => Promise<Response> = fetch,
): Promise<string | undefined> {
  const url = approvedUrl(raw);
  if (!url) return undefined;
  const key = await sha256("cycrio-logo/v1\n" + url.toString());
  const stored = await cache.read(key).catch(() => null);
  const previous = stored && now - stored.checkedAt < 2 * day ? stored : null;
  if (previous && now - previous.checkedAt < day) return previous.png;
  try {
    const signal = AbortSignal.timeout(5000);
    const response = await fetcher(url, {
      redirect: "manual",
      signal,
      headers: previous?.etag ? { "If-None-Match": previous.etag } : {},
    });
    if (response.status === 304 && previous?.etag) {
      await cache.write(key, { ...previous, checkedAt: now }).catch(() => {});
      return previous.png;
    }
    const media = response.headers.get("content-type")?.split(";")[0].trim();
    const declared = response.headers.get("content-length");
    const expected = url.pathname.endsWith(".svg")
      ? "image/svg+xml"
      : "image/png";
    if (
      response.status !== 200 ||
      media !== expected ||
      (declared !== null &&
        (!/^\d+$/.test(declared) || Number(declared) > maxLogoSourceBytes))
    ) {
      await response.body?.cancel();
      return previous?.png;
    }
    const input = await readBounded(response.body, maxLogoSourceBytes);
    if (input.length === 0) return previous?.png;
    if (media === "image/png") {
      const dimensions = pngDimensions(input);
      if (!dimensions || dimensions.width > 1024 || dimensions.height > 1024)
        return previous?.png;
    }
    const conversionDeadline = AbortSignal.timeout(5000);
    const png = await normalize(input, media, conversionDeadline);
    conversionDeadline.throwIfAborted();
    const dimensions = pngDimensions(png);
    if (
      !dimensions ||
      dimensions.width !== 56 ||
      dimensions.height !== 56 ||
      png.length > maxLogoPngBytes
    )
      return previous?.png;
    const etag = response.headers.get("etag");
    const logo = {
      png: Buffer.from(png).toString("base64"),
      etag:
        etag && etag.length <= 200 && /^(?:W\/)?"[^"\x00-\x1f]+"$/.test(etag)
          ? etag
          : null,
      checkedAt: now,
    };
    await cache.write(key, logo).catch(() => {});
    return logo.png;
  } catch {
    return previous?.png;
  }
}
