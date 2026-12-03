import { demo } from "./dashboard.ts";
import type { Dashboard } from "../src/render/model.ts";
import type { Telemetry } from "../src/telemetry.ts";

import { jstDate } from "../src/jst.ts";

import {
  telemetryDisplay,
  type TelemetrySteps,
} from "../src/render/telemetry-view.ts";

export function fixtureDashboard(
  data: Telemetry,
  timestamp: Date,
  steps?: TelemetrySteps,
): Dashboard {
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
    ...telemetryDisplay(data, steps),
  };
}
