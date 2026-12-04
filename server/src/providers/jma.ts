import { readBounded } from "../body.ts";
import { calendarDate } from "../jst.ts";
import { jmaPrefectures } from "./jma-areas.ts";
import { isObject, ProviderResponseError, type FetchJson } from "./json.ts";
import { pngDimensions } from "./logo-media.ts";

const jma = "https://www.jma.go.jp";
const overviewBase = "/bosai/forecast/data/overview_forecast/";
const mapBase = "/bosai/weather_map/data/";
const maxMapBytes = 512 * 1024;
const maxMapDimension = 1024;

interface Validators {
  etag?: string;
  lastModified?: string;
}

export interface WeatherOverview extends Validators {
  areaCode: string;
  areaName: string;
  publishingOffice: string;
  reportedAt: string;
  headline: string;
  body: string;
  sourceUrl: string;
}

export interface SurfaceWeatherMap extends Validators {
  observedAt: string;
  imageUrl: string;
  sourceId: string;
  pngBase64: string;
}

const municipalities = new Map<string, Map<string, string | null>>();
const officeCodes = new Set<string>();
for (const [prefecture, offices] of Object.entries(jmaPrefectures)) {
  const places = new Map<string, string | null>();
  for (const [office, names] of Object.entries(offices)) {
    officeCodes.add(office);
    for (const name of names.split(" ")) {
      places.set(
        name,
        !places.has(name) || places.get(name) === office ? office : null,
      );
    }
  }
  municipalities.set(prefecture, places);
}

export function jmaOfficeForMunicipality(label: string | null): string | null {
  const [, prefecture, city] = label?.trim().match(/^(\S+)\s+(\S+)$/u) ?? [];
  const places = municipalities.get(prefecture);
  if (!places) return null;
  if (places.has(city)) return places.get(city) ?? null;

  // HeartRails may include a county prefix or an ordinance-designated city ward.
  const town = city.match(/^.+郡(.+[町村])$/u)?.[1];
  if (town) return places.get(town) ?? null;
  const parentCity = city.endsWith("市")
    ? city
    : city.match(/^(.+市)[^市区]+区$/u)?.[1];
  if (!parentCity) return null;
  if (places.has(parentCity)) return places.get(parentCity) ?? null;

  // JMA lists some designated cities by their individual wards only.
  const offices = new Set(
    [...places]
      .filter(([name]) => name.startsWith(parentCity) && name.endsWith("区"))
      .map(([, office]) => office),
  );
  return offices.size === 1 ? ([...offices][0] ?? null) : null;
}

function validators(headers: Headers): Validators {
  const etag = headers.get("etag");
  const lastModified = headers.get("last-modified");
  return {
    etag:
      etag && etag.length <= 256 && /^(?:W\/)?"[\x21\x23-\x7e]*"$/.test(etag)
        ? etag
        : undefined,
    lastModified:
      lastModified &&
      lastModified.length <= 64 &&
      Number.isFinite(Date.parse(lastModified))
        ? lastModified
        : undefined,
  };
}

async function download(
  fetcher: FetchJson,
  url: URL,
  type: string,
  maximum: number,
  previous?: Validators,
) {
  const headers = new Headers({ Accept: type });
  const etag = previous?.etag;
  const lastModified = previous?.lastModified;
  if (etag) headers.set("If-None-Match", etag);
  else if (lastModified) headers.set("If-Modified-Since", lastModified);
  const response = await fetcher(url, {
    headers,
    // Workerd supports manual redirects. The status checks below reject them.
    redirect: "manual",
    signal: AbortSignal.timeout(5_000),
  });
  if (response.status === 304 && (etag || lastModified)) {
    await response.body?.cancel();
    return null;
  }
  const contentLength = response.headers.get("content-length");
  if (
    response.status !== 200 ||
    response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
      type ||
    (contentLength !== null &&
      (!/^\d+$/.test(contentLength) || Number(contentLength) > maximum))
  ) {
    await response.body?.cancel();
    throw new ProviderResponseError(response.status);
  }
  return {
    bytes: await readBounded(response.body, maximum),
    ...validators(response.headers),
  };
}

function json(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

function timestamp(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(
      value,
    ) ||
    !calendarDate(value.slice(0, 10))
  )
    return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function valueText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.isWellFormed() &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)
  );
}

function labelText(value: unknown): value is string {
  return (
    valueText(value) &&
    value.length <= 64 &&
    value.trim().length > 0 &&
    !/[\t\r\n]/u.test(value)
  );
}

export async function getWeatherOverview(
  areaCode: string,
  fetcher: FetchJson = fetch,
  previous?: WeatherOverview,
): Promise<WeatherOverview> {
  if (!officeCodes.has(areaCode)) throw new Error("Unknown JMA office");
  const source = new URL(overviewBase + areaCode + ".json", jma);
  const cached = previous?.areaCode === areaCode ? previous : undefined;
  const result = await download(
    fetcher,
    source,
    "application/json",
    48 * 1024,
    cached,
  );
  if (!result && cached) return cached;
  if (!result) throw new Error("Unexpected JMA overview response");
  const { bytes, ...httpValidators } = result;
  const overview = json(bytes);
  if (!isObject(overview)) throw new Error("Invalid JMA overview");
  const { publishingOffice, targetArea, headlineText, text } = overview;
  const reportedAt = timestamp(overview.reportDatetime);
  if (
    !reportedAt ||
    (cached && reportedAt < cached.reportedAt) ||
    !labelText(publishingOffice) ||
    !labelText(targetArea) ||
    !valueText(headlineText) ||
    !valueText(text) ||
    headlineText.length + text.length > 8192 ||
    ((headlineText + text).match(/\r\n|\r|\n/gu)?.length ?? 0) > 1024
  )
    throw new Error("Invalid JMA overview");
  return {
    areaCode,
    areaName: targetArea,
    publishingOffice,
    reportedAt,
    headline: headlineText,
    body: text,
    sourceUrl: source.href,
    ...httpValidators,
  };
}

// The weather-map site's parser reads the UTC observation time embedded after
// the area identifier. Limit names to the verified Japan-nearby monochrome chart.
const observationName =
  /^(\d{14})_\d+_Z__C_010000_(\d{14})_MET_CHT_JCIspas_JCP([1-9]\d{0,3})x([1-9]\d{0,3})_JRjmahp_image\.png$/;

function compactUtc(value: string) {
  return timestamp(
    value.replace(
      /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/,
      "$1-$2-$3T$4:$5:$6Z",
    ),
  );
}

function mapObservation(value: unknown) {
  if (typeof value !== "string" || value.length > 128) return null;
  const match = value.match(observationName);
  if (!match) return null;
  const [, created, observed, nativeWidth, nativeHeight] = match;
  const observedAt = compactUtc(observed);
  const width = Number(nativeWidth);
  const height = Number(nativeHeight);
  if (
    !observedAt ||
    !compactUtc(created) ||
    width > maxMapDimension ||
    height > maxMapDimension
  )
    return null;
  return { sourceId: value, observedAt, width, height };
}

function latestObservation(list: unknown) {
  const candidates =
    isObject(list) && isObject(list.near_monochrome)
      ? list.near_monochrome.now
      : null;
  if (
    !Array.isArray(candidates) ||
    !candidates.length ||
    candidates.length > 128
  )
    throw new Error("Invalid JMA map list");
  let latest: ReturnType<typeof mapObservation> = null;
  for (const candidate of candidates) {
    const observation = mapObservation(candidate);
    if (!observation) continue;
    if (
      !latest ||
      observation.observedAt > latest.observedAt ||
      (observation.observedAt === latest.observedAt &&
        observation.sourceId > latest.sourceId)
    )
      latest = observation;
  }
  if (!latest) throw new Error("Invalid JMA observation");
  return latest;
}

function completePng(bytes: Uint8Array, width: number, height: number) {
  const dimensions = pngDimensions(bytes);
  if (dimensions?.width !== width || dimensions.height !== height) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let imageData = false;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = view.getUint32(offset);
    const type = view.getUint32(offset + 4);
    offset += length + 12;
    if (offset > bytes.length) return false;
    if (type === 0x49444154 && length > 0) imageData = true; // IDAT
    if (type === 0x49454e44)
      return imageData && length === 0 && offset === bytes.length; // IEND
  }
  return false;
}

export async function getSurfaceWeatherMap(
  fetcher: FetchJson = fetch,
  previous?: SurfaceWeatherMap,
): Promise<SurfaceWeatherMap> {
  const result = await download(
    fetcher,
    new URL(mapBase + "list.json", jma),
    "application/json",
    128 * 1024,
    previous,
  );
  if (!result && previous) return previous;
  if (!result) throw new Error("Unexpected JMA map list response");
  const { bytes, ...httpValidators } = result;
  const { sourceId, observedAt, width, height } = latestObservation(
    json(bytes),
  );
  if (previous?.sourceId === sourceId)
    return { ...previous, ...httpValidators };
  if (previous && observedAt < previous.observedAt)
    throw new Error("Older JMA observation");
  const source = new URL(mapBase + "png/" + sourceId, jma);
  const image = await download(fetcher, source, "image/png", maxMapBytes);
  if (!image || !completePng(image.bytes, width, height))
    throw new Error("Invalid JMA map PNG");
  return {
    sourceId,
    observedAt,
    imageUrl: source.href,
    pngBase64: Buffer.from(image.bytes).toString("base64"),
    ...httpValidators,
  };
}
