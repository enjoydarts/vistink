import { readBounded } from "../body.ts";
import { sha256 } from "../frame.ts";
import {
  logoMedia,
  pngDimensions,
  validRasterLogo,
  type LogoMedia,
} from "./logo-media.ts";

export { pngDimensions } from "./logo-media.ts";
export type { LogoMedia } from "./logo-media.ts";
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
export type LogoOutcome =
  | "cached"
  | "converted"
  | "rejected_url"
  | `http_${number}`
  | "invalid_source"
  | "fetch_failure"
  | "fetch_deadline"
  | "conversion_failure"
  | "conversion_deadline";

const day = 86_400_000;
function approvedUrl(raw: string) {
  try {
    const url = new URL(raw);
    if (
      url.origin === "https://cycrio.com" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    ) {
      const path =
        /^\/(?:service-logos|brand\/services)\/[a-z0-9_-]{1,100}\.(svg|png|jpg|webp|ico)$/.exec(
          url.pathname,
        );
      if (path)
        return { url, expected: logoMedia[path[1] as keyof typeof logoMedia] };
    }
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
  report?: (outcome: LogoOutcome) => void,
): Promise<string | undefined> {
  const result = (outcome: LogoOutcome, png?: string) => {
    report?.(outcome);
    return png;
  };
  const approved = approvedUrl(raw);
  if (!approved) return result("rejected_url");
  const { url, expected } = approved;
  const key = await sha256("cycrio-logo/v1\n" + url.toString());
  const stored = await cache.read(key).catch(() => null);
  const previous = stored && now - stored.checkedAt < 2 * day ? stored : null;
  if (previous && now - previous.checkedAt < day)
    return result("cached", previous.png);
  const signal = AbortSignal.timeout(5000);
  let conversionDeadline: AbortSignal | undefined;
  try {
    const response = await fetcher(url, {
      redirect: "manual",
      signal,
      headers: previous?.etag ? { "If-None-Match": previous.etag } : {},
    });
    if (response.status === 304 && previous?.etag) {
      await cache.write(key, { ...previous, checkedAt: now }).catch(() => {});
      return result("cached", previous.png);
    }
    if (response.status !== 200) {
      await response.body?.cancel();
      return result(`http_${response.status}`, previous?.png);
    }
    const media = response.headers.get("content-type")?.split(";")[0].trim();
    const declared = response.headers.get("content-length");
    if (
      (media !== expected &&
        !(
          expected === "image/x-icon" && media === "image/vnd.microsoft.icon"
        )) ||
      (declared !== null &&
        (!/^\d+$/.test(declared) || Number(declared) > maxLogoSourceBytes))
    ) {
      await response.body?.cancel();
      return result("invalid_source", previous?.png);
    }
    const input = await readBounded(response.body, maxLogoSourceBytes);
    if (input.length === 0) return result("invalid_source", previous?.png);
    if (expected !== "image/svg+xml" && !validRasterLogo(input, expected))
      return result("invalid_source", previous?.png);
    conversionDeadline = AbortSignal.timeout(5000);
    const png = await normalize(input, expected, conversionDeadline);
    conversionDeadline.throwIfAborted();
    const dimensions = pngDimensions(png);
    if (
      !dimensions ||
      dimensions.width !== 56 ||
      dimensions.height !== 56 ||
      png.length > maxLogoPngBytes
    )
      return result("conversion_failure", previous?.png);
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
    return result("converted", logo.png);
  } catch {
    const outcome = conversionDeadline
      ? conversionDeadline.aborted
        ? "conversion_deadline"
        : "conversion_failure"
      : signal.aborted
        ? "fetch_deadline"
        : "fetch_failure";
    return result(outcome, previous?.png);
  }
}
