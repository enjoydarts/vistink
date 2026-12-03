import type { MarketView } from "./render/model.ts";

export const marketIndexIds = [
  "nikkei",
  "sp500",
  "nasdaq",
  "sox",
  "vix",
] as const;

export const marketIds = [...marketIndexIds, "usdJpy"] as const;

export type MarketId = (typeof marketIds)[number];

export const marketInstruments = {
  nikkei: { symbol: "N225.INDX", name: "日経平均", timeZone: "Asia/Tokyo" },
  sp500: { symbol: "GSPC.INDX", name: "S&P 500", timeZone: "America/New_York" },
  nasdaq: { symbol: "IXIC.INDX", name: "NASDAQ", timeZone: "America/New_York" },
  sox: { symbol: "SOX.INDX", name: "SOX", timeZone: "America/New_York" },
  vix: { symbol: "VIX.INDX", name: "VIX", timeZone: "America/Chicago" },
  usdJpy: {
    symbol: "USDJPY.FOREX",
    name: "USD/JPY",
    timeZone: "America/New_York",
  },
} as const satisfies Record<
  MarketId,
  {
    symbol: string;
    name: string;
    timeZone: string;
  }
>;

export interface MarketQuote {
  price: number;
  previousClose: number | null;
  change: number | null;
  changePercent: number | null;
  quoteAt: number;
  kind: "delayed" | "daily";
  marketState: "open" | "closed" | "unknown";
}
export function emptyMarketView(
  status: "unavailable" | "unconfigured",
): MarketView {
  return {
    nikkei: { status },
    sp500: { status },
    nasdaq: { status },
    sox: { status },
    vix: { status },
    usdJpy: { status },
  };
}
