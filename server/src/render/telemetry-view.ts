import { isObject } from "../providers/json.ts";
import { telemetryRanges, type Telemetry } from "../telemetry.ts";
import type { Dashboard } from "./model.ts";

type Metric = keyof typeof telemetryRanges;
export type TelemetrySteps = Readonly<Record<Metric, number>>;
const defaults: TelemetrySteps = {
  temperatureC: 0.5,
  humidityPercent: 2,
  rssiDbm: 5,
  batteryPercent: 5,
};

export function readTelemetrySteps(value: unknown): TelemetrySteps {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return defaults;
    }
  }
  if (!isObject(value)) return defaults;
  const fields = value;
  function step(metric: Metric, units = 1) {
    const configured = fields[metric];
    const [min, max] = telemetryRanges[metric];
    return typeof configured === "number" &&
      Number.isInteger(configured * units) &&
      configured >= 1 / units &&
      configured <= max - min
      ? configured
      : defaults[metric];
  }
  return {
    temperatureC: step("temperatureC", 10),
    humidityPercent: step("humidityPercent"),
    rssiDbm: step("rssiDbm"),
    batteryPercent: step("batteryPercent"),
  };
}

function rounded(
  value: number | null,
  step: number,
  [min, max]: readonly [number, number],
  units = 1,
) {
  if (value === null || value === max) return value;
  const stepUnits = step * units;
  const result = (Math.round((value * units) / stepUnits) * stepUnits) / units;
  return Math.max(min, Math.min(max, result));
}

export function telemetryDisplay(
  data: Telemetry,
  steps: TelemetrySteps = defaults,
): Pick<Dashboard, "inside" | "device"> {
  return {
    inside: {
      temperature: rounded(
        data.temperature_c,
        steps.temperatureC,
        telemetryRanges.temperatureC,
        10,
      ),
      humidity: rounded(
        data.humidity_percent,
        steps.humidityPercent,
        telemetryRanges.humidityPercent,
      ),
    },
    device: {
      version: data.firmware_version,
      ssid: data.wifi.ssid,
      ipv4: data.wifi.ipv4,
      rssi: rounded(data.wifi.rssi_dbm, steps.rssiDbm, telemetryRanges.rssiDbm),
      battery: rounded(
        data.battery_percent,
        steps.batteryPercent,
        telemetryRanges.batteryPercent,
      ),
    },
  };
}
