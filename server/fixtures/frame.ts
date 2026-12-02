import { demo } from "./dashboard.ts";
import type { Dashboard } from "../src/render/model.ts";
import type { Telemetry } from "../src/telemetry.ts";

const dayMs = 86_400_000;
const jstMs = 9 * 3_600_000;

export function jstDate(date: Date, offset = 0): string {
  return new Date(date.getTime() + jstMs + offset * dayMs)
    .toISOString()
    .slice(0, 10);
}

function rounded(value: number | null, step: number) {
  return value === null ? null : Math.round(value / step) * step;
}

export function fixtureDashboard(data: Telemetry, timestamp: Date): Dashboard {
  const weather = demo.weather;
  const renewals = demo.renewals;
  return {
    ...demo,
    location: "サンプル · サンプル地点",
    renderedAt: timestamp.toISOString(),
    weather:
      "items" in weather
        ? {
            ...weather,
            items: {
              ...weather.items,
              forecast: weather.items.forecast.map((day, index) => ({
                ...day,
                date: jstDate(timestamp, index + 1),
              })),
            },
          }
        : weather,
    renewals:
      "items" in renewals
        ? {
            ...renewals,
            items: renewals.items.map((renewal) => ({
              ...renewal,
              date: jstDate(timestamp, Number(renewal.date.slice(8)) - 2),
            })),
          }
        : renewals,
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
