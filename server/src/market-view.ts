import {
  emptyMarketView,
  marketIds,
  marketInstruments,
  type MarketId,
  type MarketQuote,
} from "./market.ts";
import type { MarketSnapshot } from "./market-refresh.ts";
import type { MarketView } from "./render/model.ts";

// JPX market holidays and NYSE/Nasdaq closure calendars for 2026 and 2027.
// The sources and the behavior outside the published range are in ADR 0002.
const japaneseHolidays: Partial<Record<string, readonly string[]>> = {
  "2026": [
    "01-01",
    "01-02",
    "01-12",
    "02-11",
    "02-23",
    "03-20",
    "04-29",
    "05-04",
    "05-05",
    "05-06",
    "07-20",
    "08-11",
    "09-21",
    "09-22",
    "09-23",
    "10-12",
    "11-03",
    "11-23",
    "12-31",
  ],
  "2027": [
    "01-01",
    "01-11",
    "02-11",
    "02-23",
    "03-22",
    "04-29",
    "05-03",
    "05-04",
    "05-05",
    "07-19",
    "08-11",
    "09-20",
    "09-23",
    "10-11",
    "11-03",
    "11-23",
    "12-31",
  ],
};
const usHolidays: Partial<Record<string, readonly string[]>> = {
  "2026": [
    "01-01",
    "01-19",
    "02-16",
    "04-03",
    "05-25",
    "06-19",
    "07-03",
    "09-07",
    "11-26",
    "12-25",
  ],
  "2027": [
    "01-01",
    "01-18",
    "02-15",
    "03-26",
    "05-31",
    "06-18",
    "07-05",
    "09-06",
    "11-25",
    "12-24",
  ],
};
const usEarlyCloses = new Set(["2026-11-27", "2026-12-24", "2027-11-26"]);
const hourMs = 3_600_000;

const calendars = new Map(
  ["Asia/Tokyo", "America/New_York"].map((timeZone) => [
    timeZone,
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }),
  ]),
);

export function marketSession(
  id: MarketId,
  now: number,
): MarketQuote["marketState"] {
  // OTC FX has no single exchange. VIX uses its own dissemination sessions.
  if (id === "usdJpy" || id === "vix") return "unknown";
  const parts = Object.fromEntries(
    calendars
      .get(marketInstruments[id].timeZone)!
      .formatToParts(now)
      .map(({ type, value }) => [type, value]),
  );
  if (parts.weekday === "Sat" || parts.weekday === "Sun") return "closed";
  const japan = id === "nikkei";
  const holidays = (japan ? japaneseHolidays : usHolidays)[parts.year];
  if (!holidays) return "unknown";
  if (holidays.includes(parts.month + "-" + parts.day)) return "closed";
  const minutes = 60 * Number(parts.hour) + Number(parts.minute);
  if (japan) {
    return (minutes >= 540 && minutes < 690) ||
      (minutes >= 750 && minutes < 930)
      ? "open"
      : "closed";
  }
  const early = usEarlyCloses.has(
    parts.year + "-" + parts.month + "-" + parts.day,
  );
  if (minutes < 570) return "closed";
  if (id === "sp500") return minutes < (early ? 780 : 960) ? "open" : "closed";
  if (minutes >= 1036) return "closed";
  if (early && minutes >= 780) return "unknown";
  return "open";
}

export function presentMarket(
  snapshot: MarketSnapshot | null,
  now: number,
): MarketView {
  const view = emptyMarketView("unavailable");
  if (!snapshot) return view;
  for (const id of marketIds) {
    const { quote, fetchedAt, status } = snapshot.quotes[id];
    if (!quote || fetchedAt === null) continue;
    const marketState =
      quote.marketState === "unknown"
        ? marketSession(id, now)
        : quote.marketState;
    const oldWhileOpen =
      quote.kind === "delayed" &&
      now - quote.quoteAt > 2 * hourMs &&
      marketState === "open" &&
      marketSession(id, now - hourMs) === "open";
    view[id] = {
      status:
        status === "stale" ||
        now - snapshot.refreshedAt > 2 * hourMs ||
        oldWhileOpen
          ? "stale"
          : "ready",
      items: { ...quote, marketState },
    };
  }
  return view;
}
