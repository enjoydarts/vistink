import { readRequestJson } from "./body.ts";
import { hashPattern } from "./frame.ts";

export interface Telemetry {
  schema_version: 1;
  firmware_version: string;
  temperature_c: number | null;
  humidity_percent: number | null;
  battery_voltage: number | null;
  battery_percent: number | null;
  wifi: { ssid: string | null; ipv4: string | null; rssi_dbm: number | null };
  last_frame_sha256: string | null;
}

export const telemetryRanges = {
  temperatureC: [-45, 130],
  humidityPercent: [0, 100],
  rssiDbm: [-127, 0],
  batteryPercent: [0, 100],
} as const;

const maxRequestSize = 2_048;
const ipv4Pattern = /^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/;
const versionPattern =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function number(
  value: unknown,
  min: number,
  max: number,
): value is number | null {
  return (
    value === null ||
    (typeof value === "number" &&
      Number.isFinite(value) &&
      value >= min &&
      value <= max)
  );
}

function valid(value: unknown): value is Telemetry {
  if (!object(value) || !object(value.wifi) || value.schema_version !== 1)
    return false;
  const { ssid, ipv4, rssi_dbm: rssi } = value.wifi;
  return (
    typeof value.firmware_version === "string" &&
    value.firmware_version.length <= 64 &&
    versionPattern.test(value.firmware_version) &&
    number(value.temperature_c, ...telemetryRanges.temperatureC) &&
    number(value.humidity_percent, ...telemetryRanges.humidityPercent) &&
    number(value.battery_voltage, 2.5, 4.5) &&
    number(value.battery_percent, ...telemetryRanges.batteryPercent) &&
    number(rssi, ...telemetryRanges.rssiDbm) &&
    (ssid === null ||
      (typeof ssid === "string" &&
        ssid.isWellFormed() &&
        !/[\x00-\x1f\x7f]/.test(ssid) &&
        ssid.length > 0 &&
        new TextEncoder().encode(ssid).length <= 32)) &&
    (ipv4 === null ||
      (typeof ipv4 === "string" &&
        ipv4Pattern.test(ipv4) &&
        ipv4.split(".").every((octet) => Number(octet) <= 255))) &&
    (value.last_frame_sha256 === null ||
      (typeof value.last_frame_sha256 === "string" &&
        hashPattern.test(value.last_frame_sha256)))
  );
}

export async function readTelemetry(
  request: Request,
): Promise<Telemetry | null> {
  const decoded = await readRequestJson(request, maxRequestSize);
  return valid(decoded) ? decoded : null;
}
