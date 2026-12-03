import { marketIds, type MarketId } from "../src/market.ts";
import { historyWindow } from "../src/providers/eodhd.ts";
import type { MarketDetail } from "../src/render/market-detail.ts";
import type { Dashboard } from "../src/render/model.ts";
import { demo, mockMarketAt } from "./dashboard.ts";

const dayMs = 86_400_000;
const closeRange = {
  nikkei: [42725.32, 50823],
  sp500: [6395.5, 7157.35],
  nasdaq: [20622.6, 23198.38],
  sox: [7103.8, 6815.21],
  vix: [15.29, 17.6],
  usdJpy: [131.1, 158.24],
} as const satisfies Record<MarketId, readonly [number, number]>;

function sampleHistory(id: MarketId, timestamp: Date) {
  const { from, to, settledThrough } = historyWindow(id, timestamp.getTime());
  const start = Date.parse(from);
  const [firstClose, lastClose] = closeRange[id];
  const days = (Date.parse(settledThrough) - start) / dayMs;
  const points: { date: string; close: number }[] = [];
  for (let index = 0; index <= days; index++) {
    const at = new Date(start + index * dayMs);
    if (at.getUTCDay() === 0 || at.getUTCDay() === 6) continue;
    const trend = firstClose + ((lastClose - firstClose) * index) / days;
    const wave =
      firstClose *
      (Math.sin(index * 0.42) * 0.016 + Math.sin(index * 1.17) * 0.009);
    points.push({
      date: at.toISOString().slice(0, 10),
      close: Number((trend + wave).toFixed(2)),
    });
  }
  points.at(-1)!.close = lastClose;
  return { from, to, points, fetchedAt: timestamp.getTime() - 5 * 3_600_000 };
}

export function fixtureMarketDetail(
  dashboard: Pick<Dashboard, "renderedAt" | "location" | "device" | "market">,
  id: MarketId,
  position: number,
): MarketDetail {
  const timestamp = new Date(dashboard.renderedAt);
  return {
    id,
    position,
    renderedAt: dashboard.renderedAt,
    location: dashboard.location,
    device: dashboard.device,
    quote: dashboard.market[id],
    quoteFetchedAt: timestamp.getTime() - 10 * 60_000,
    history: { status: "ready", items: sampleHistory(id, timestamp) },
  };
}

const previewTime = new Date("2026-12-03T07:00:00Z");
const previewDashboard = {
  ...demo,
  renderedAt: previewTime.toISOString(),
  market: mockMarketAt(previewTime),
};
export const detailFixtures = marketIds.map((id, index) =>
  fixtureMarketDetail(previewDashboard, id, index + 2),
);
