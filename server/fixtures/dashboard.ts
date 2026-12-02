import type { Dashboard } from "../src/render/model.ts";

export const demo: Dashboard = {
  renderedAt: "2026-12-02T10:30:00Z",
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
      forecast: [
        { date: "2026-12-03", icon: "sun", high: 15, low: 6 },
        { date: "2026-12-04", icon: "sun", high: 16, low: 7 },
        { date: "2026-12-05", icon: "partly-cloudy", high: 14, low: 8 },
        { date: "2026-12-06", icon: "rain", high: 11, low: 5 },
        { date: "2026-12-07", icon: "sun", high: 13, low: 4 },
        { date: "2026-12-08", icon: "sun", high: 14, low: 6 },
        { date: "2026-12-09", icon: "rain", high: 15, low: 7 },
      ],
    },
  },
  inside: { temperature: 22.4, humidity: 48 },
  fx: { status: "ready", items: { rate: 158.42 } },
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
            forecast: demo.weather.items.forecast.map((day) => ({
              ...day,
              high: -10,
              low: -22,
            })),
          },
        }
      : demo.weather,
  inside: { temperature: null, humidity: null },
  fx: { status: "unavailable" },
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
