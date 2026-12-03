import type { Dashboard, MarketView } from "../src/render/model.ts";

const renderedAt = "2026-12-02T10:30:00Z";

export function mockMarketAt(timestamp: Date) {
  const quoteAt = timestamp.getTime() - 900_000;
  const quote = (
    price: number,
    previousClose: number,
    change: number,
    changePercent: number,
  ) => ({
    status: "ready" as const,
    items: {
      price,
      previousClose,
      change,
      changePercent,
      quoteAt,
      kind: "delayed" as const,
      marketState: "unknown" as const,
    },
  });
  return {
    nikkei: quote(51240, 50823, 417, 0.82),
    sp500: quote(7182.4, 7157.35, 25.05, 0.35),
    nasdaq: quote(23458.2, 23198.38, 259.82, 1.12),
    sox: quote(6782.5, 6815.21, -32.71, -0.48),
    vix: quote(18.42, 17.6, 0.82, 4.66),
    usdJpy: quote(158.42, 158.24, 0.18, 0.11),
  } satisfies MarketView;
}

const market = mockMarketAt(new Date(renderedAt));

export const demo: Dashboard = {
  renderedAt,
  location: "サンプル地点",
  weather: {
    status: "ready",
    items: {
      icon: "sun",
      description: "晴れ",
      outside: 14,
      high: 16,
      low: 7,
      rainChance: 10,
      wind: 3.2,
    },
  },
  inside: { temperature: 22.4, humidity: 48 },
  market,
  renewals: {
    status: "ready",
    items: [
      {
        date: "2026-12-03",
        initials: "CF",
        badgeColor: "red",
        amountMinor: 500,
        currency: "USD",
      },
      {
        date: "2026-12-05",
        initials: "K",
        badgeColor: "blue",
        amountMinor: 2500,
        currency: "USD",
      },
      {
        date: "2026-12-08",
        initials: "FM",
        badgeColor: "blue",
        amountMinor: 500,
        currency: "USD",
      },
      {
        date: "2026-12-10",
        initials: "AI",
        badgeColor: "green",
        amountMinor: 33600,
        currency: "JPY",
      },
      {
        date: "2026-12-12",
        initials: "GH",
        badgeColor: "black",
        amountMinor: 400,
        currency: "USD",
      },
    ],
  },
  device: {
    ssid: "Sample-network",
    ipv4: "192.0.2.1",
    rssi: -48,
    battery: 86,
    version: "0.1.0",
  },
};

export const stress: Dashboard = {
  ...demo,
  location:
    "都道府県名が長い場合の表示と市区町村名が長い場合の表示を確認する合成地点",
  weather:
    demo.weather.status === "ready"
      ? {
          status: "stale",
          items: {
            ...demo.weather.items,
            icon: "snow",
            description: "雪",
            outside: -18,
            high: -12,
            low: -22,
            rainChance: null,
            wind: 150,
          },
        }
      : demo.weather,
  inside: { temperature: null, humidity: null },
  market: {
    nikkei: {
      status: "ready",
      items: {
        ...market.nikkei.items,
        price: 123456789.01,
        previousClose: 123456789.01,
        change: 0,
        changePercent: 0,
      },
    },
    sp500: { status: "unavailable" },
    nasdaq: {
      status: "stale",
      items: {
        ...market.nasdaq.items,
        kind: "daily",
        marketState: "closed",
        change: null,
        changePercent: null,
        previousClose: null,
      },
    },
    sox: market.sox,
    vix: {
      status: "ready",
      items: {
        ...market.vix.items,
        price: 17.6,
        previousClose: 18.42,
        change: -0.82,
        changePercent: -4.45,
      },
    },
    usdJpy: { status: "unconfigured" },
  },
  renewals: {
    status: "ready",
    items: [
      {
        date: "2026-12-02",
        initials: "合成",
        badgeColor: "black",
        amountMinor: 123456789,
        currency: "EUR",
      },
      {
        date: "2026-12-10",
        initials: "例",
        badgeColor: "blue",
        amountMinor: Number.MAX_SAFE_INTEGER,
        currency: "XAF",
      },
      {
        date: "2026-12-12",
        initials: "欠測",
        badgeColor: "black",
        amountMinor: null,
        currency: "JPY",
      },
    ],
  },
  device: {
    ssid: "Synthetic-network-name-long-1234",
    ipv4: "192.0.2.245",
    rssi: -105,
    battery: 0,
    version: "0.1.0-development.123456789",
  },
};
