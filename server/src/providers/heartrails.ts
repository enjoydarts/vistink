import type { Location } from "../location.ts";
import {
  isObject,
  nullableNumber,
  providerJson,
  type FetchJson,
} from "./json.ts";

const maxMatchDistanceKm = 10;

function coordinate(value: unknown, limit: number) {
  return nullableNumber(
    typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value)
      ? Number(value)
      : value,
    -limit,
    limit,
  );
}

function placeName(value: unknown) {
  if (
    typeof value !== "string" ||
    value.length > 40 ||
    !value.isWellFormed() ||
    /[\x00-\x1f\x7f]/.test(value)
  )
    return null;
  return value.trim() || null;
}

export async function getMunicipality(
  { latitude, longitude }: Pick<Location, "latitude" | "longitude">,
  fetcher: FetchJson = fetch,
): Promise<string | null> {
  // Rough bounds of the provider's Japan-only coverage. Also avoid forwarding
  // coordinates from other regions.
  if (latitude < 20 || latitude > 46 || longitude < 122 || longitude > 154)
    return null;

  const url = new URL("https://geoapi.heartrails.com/api/json");
  url.search = new URLSearchParams({
    method: "searchByGeoLocation",
    x: String(longitude),
    y: String(latitude),
  }).toString();
  const result = await providerJson(fetcher, url, 16 * 1024);
  if (!isObject(result) || !isObject(result.response))
    throw new Error("Invalid HeartRails response");
  const candidates: unknown = result.response.location;
  if (!Array.isArray(candidates)) return null;

  const longitudeScale = Math.cos((latitude * Math.PI) / 180);
  let bestDistance = maxMatchDistanceKm;
  let bestLabel: string | null = null;
  for (const candidate of candidates) {
    if (!isObject(candidate)) continue;
    const prefecture = placeName(candidate.prefecture);
    const city = placeName(candidate.city);
    const x = coordinate(candidate.x, 180);
    const y = coordinate(candidate.y, 90);
    if (!prefecture || !city || x === null || y === null) continue;
    // The bounded distance is local, so a planar approximation suffices.
    const distance =
      111 * Math.hypot((x - longitude) * longitudeScale, y - latitude);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestLabel = prefecture + " " + city;
    }
  }
  return bestLabel;
}
