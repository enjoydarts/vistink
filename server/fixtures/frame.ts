import { demo, mockMarketAt } from "./dashboard.ts";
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
  const renewals = demo.renewals;
  return {
    ...demo,
    location: "サンプル地点",
    renderedAt: timestamp.toISOString(),
    market: mockMarketAt(timestamp),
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
