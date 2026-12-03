import { readRequestJson } from "./body.ts";
import { calendarDate } from "./jst.ts";
import { isObject, nullableNumber } from "./providers/json.ts";

export interface LocationUpdate {
  latitude: number;
  longitude: number;
  label?: string | null;
  observedAt: number;
}

export type Location = Omit<LocationUpdate, "label"> & { label: string | null };
export type LocationResult = "updated" | "unchanged" | "conflict";

const timestampPattern =
  /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
const allowedClockSkew = 5 * 60_000;

export function isCurrentLocation(location: Location, now: number) {
  return now - location.observedAt < 86_400_000;
}

export async function readLocation(
  request: Request,
  now: number,
): Promise<LocationUpdate | null> {
  const body = await readRequestJson(request, 1024);
  if (!isObject(body)) return null;
  const timestamp = body.observed_at;
  if (
    typeof timestamp !== "string" ||
    !timestampPattern.test(timestamp) ||
    !calendarDate(timestamp.slice(0, 10))
  )
    return null;
  const observedAt = Date.parse(timestamp);
  if (!Number.isFinite(observedAt) || observedAt > now + allowedClockSkew)
    return null;
  return locationFields(body, observedAt);
}

export function locationFields(
  body: Record<string, unknown>,
  observedAt: number,
): LocationUpdate | null {
  const latitude = nullableNumber(body.latitude, -90, 90);
  const longitude = nullableNumber(body.longitude, -180, 180);
  if (latitude === null || longitude === null) return null;
  const rawLabel = body.label;
  if (
    rawLabel !== undefined &&
    rawLabel !== null &&
    (typeof rawLabel !== "string" ||
      !rawLabel.isWellFormed() ||
      rawLabel.length > 80 ||
      /[\x00-\x1f\x7f]/.test(rawLabel))
  )
    return null;
  return {
    latitude: Number(latitude.toFixed(3)),
    longitude: Number(longitude.toFixed(3)),
    ...(rawLabel !== undefined
      ? {
          label:
            typeof rawLabel === "string" ? rawLabel.trim() || null : rawLabel,
        }
      : {}),
    observedAt,
  };
}
