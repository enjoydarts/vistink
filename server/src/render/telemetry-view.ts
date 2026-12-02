import type { Telemetry } from "../telemetry.ts";
import type { Dashboard } from "./model.ts";

function rounded(value: number | null, step: number) {
  return value === null ? null : Math.round(value / step) * step;
}

export function telemetryDisplay(
  data: Telemetry,
): Pick<Dashboard, "inside" | "device"> {
  return {
    inside: {
      temperature: rounded(data.temperature_c, 0.5),
      humidity: rounded(data.humidity_percent, 2),
    },
    device: {
      version: data.firmware_version,
      ssid: data.wifi.ssid,
      ipv4: data.wifi.ipv4,
      rssi: rounded(data.wifi.rssi_dbm, 5),
      battery: rounded(data.battery_percent, 5),
    },
  };
}
