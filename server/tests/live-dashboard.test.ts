import assert from "node:assert/strict";
import { test } from "node:test";
import { liveDashboard, type LiveSources } from "../src/live-dashboard.ts";
import { dashboardHtml } from "../src/render/dashboard.ts";
import {
  emptyHome,
  finishSources,
  renewLocation,
  reserveSources,
} from "../src/storage/home.ts";
import type { Telemetry } from "../src/telemetry.ts";

const start = Date.parse("2026-12-02T04:15:00Z");
const telemetry: Telemetry = {
  schema_version: 1,
  firmware_version: "0.1.0",
  temperature_c: 22.4,
  humidity_percent: null,
  battery_voltage: null,
  battery_percent: null,
  wifi: { ssid: null, ipv4: null, rssi_dbm: null },
  last_frame_sha256: null,
};
const quote = { date: "2026-12-01", base: "USD", quote: "JPY", rate: 158.418 };

function memory() {
  const state = emptyHome();
  const home: LiveSources["home"] = {
    async reserve(...params) {
      const { tickets } = reserveSources(state, ...params);
      return { home: structuredClone(state), tickets };
    },
    async finish(now, updates) {
      finishSources(state, now, updates);
      return structuredClone(state);
    },
  };
  const services: LiveSources = {
    home,
    openMeteoEnabled: false,
    logos: { read: async () => null, write: async () => {} },
    normalizeLogo: async () => {
      throw new Error("Unexpected logo");
    },
  };
  return { state, services };
}

test("live views show no fixture values, retain the reference day, and mark a failed refresh stale", async () => {
  const { services } = memory();
  let requests = 0;
  services.fetcher = async (url) => {
    assert.equal(url.hostname, "api.frankfurter.dev");
    return ++requests === 1
      ? Response.json(quote)
      : new Response(null, { status: 503 });
  };
  const at = (millis: number) =>
    liveDashboard(services, telemetry, new Date(millis));
  const first = await at(start);
  assert.deepEqual(first.weather, { status: "unconfigured" });
  assert.deepEqual(first.renewals, { status: "unconfigured" });
  assert.equal(first.location, null);
  assert.deepEqual(first.fx, {
    status: "ready",
    items: { rate: 158.418, observedAt: "2026-12-01" },
  });
  assert.doesNotMatch(dashboardHtml(first), /サンプル|一宮町|\$5\.00/);
  assert.match(dashboardHtml(first), /日次基準値 12\/01/);
  assert.equal((await at(start + 15 * 60_000)).fx.status, "ready");
  assert.equal(requests, 1);
  const stale = await at(start + 60 * 60_000);
  assert.match(dashboardHtml(stale), /古い情報/);
  assert.deepEqual(stale.fx, { ...first.fx, status: "stale" });
  assert.equal((await at(start + 61 * 60_000)).fx.status, "stale");
  assert.equal(requests, 2);
  assert.deepEqual((await at(start + 8 * 86_400_000)).fx, {
    status: "unavailable",
  });
});

test("live weather never publishes the old forecast after an intervening move", async () => {
  const { state, services } = memory();
  renewLocation(state, {
    latitude: 35,
    longitude: 140,
    label: "古い地点",
    observedAt: start,
  });
  services.openMeteoEnabled = true;
  services.fetcher = async (url) => {
    if (url.hostname === "api.frankfurter.dev") return Response.json(quote);
    assert.equal(url.searchParams.get("latitude"), "35");
    renewLocation(state, {
      latitude: 36,
      longitude: 140,
      label: "新しい地点",
      observedAt: start + 1,
    });
    return Response.json({
      timezone: "Asia/Tokyo",
      utc_offset_seconds: 32400,
      current: {
        time: "2026-12-02T13:15",
        temperature_2m: 13,
        weather_code: 0,
        wind_speed_10m: 3,
        is_day: 1,
      },
      hourly: { time: ["2026-12-02T14:00"], precipitation_probability: [5] },
      daily: {
        time: ["2026-12-02"],
        weather_code: [0],
        temperature_2m_max: [14],
        temperature_2m_min: [11],
      },
    });
  };
  const display = await liveDashboard(services, telemetry, new Date(start));
  assert.equal(display.location, "新しい地点");
  assert.deepEqual(display.weather, { status: "unavailable" });
});

test("a day-old location uses the last-stay label while retaining the forecast location", async () => {
  const { state, services } = memory();
  const update = { latitude: 35, longitude: 140, label: "登録した地点" };
  renewLocation(state, { ...update, observedAt: start });
  services.openMeteoEnabled = true;
  let weatherRequests = 0;
  services.fetcher = async (url) => {
    if (url.hostname === "api.frankfurter.dev") return Response.json(quote);
    assert.equal(url.searchParams.get("latitude"), "35");
    assert.equal(url.searchParams.get("longitude"), "140");
    weatherRequests++;
    return new Response(null, { status: 503 });
  };
  const at = (millis: number) =>
    liveDashboard(services, telemetry, new Date(millis));
  const staleAt = start + 24 * 60 * 60_000;
  assert.equal((await at(staleAt - 1)).location, "登録した地点");
  const stale = await at(staleAt);
  assert.equal(stale.location, "滞在先");
  assert.doesNotMatch(dashboardHtml(stale), /登録した地点/);
  assert.equal(state.location?.observedAt, start);
  assert.equal((await at(staleAt + 5 * 60_000)).location, "滞在先");
  assert.equal(weatherRequests, 2);
  renewLocation(state, { ...update, observedAt: staleAt + 5 * 60_000 });
  assert.equal((await at(staleAt + 5 * 60_000)).location, "登録した地点");
});

test("a fresh unnamed location gets a cached municipality without rasterized credits", async () => {
  const { state, services } = memory();
  renewLocation(state, { latitude: 35, longitude: 140, observedAt: start });
  services.fetcher = async () => Response.json(quote);
  let lookups = 0;
  services.reverseGeocode = async (location) => {
    lookups++;
    assert.equal(location.latitude, 35);
    assert.equal(location.longitude, 140);
    return "サンプル市";
  };
  const view = await liveDashboard(services, telemetry, new Date(start + 1));
  assert.equal(view.location, "サンプル市");
  assert.match(dashboardHtml(view), /サンプル市/);
  assert.equal(
    dashboardHtml(view).includes("位置参照情報ダウンロードサービス"),
    false,
  );
  assert.equal(state.location?.label, null);
  const next = await liveDashboard(
    services,
    telemetry,
    new Date(start + 600_000),
  );
  assert.equal(next.location, view.location);
  assert.equal(lookups, 1);
});

test("an intervening move discards the previous municipality and its in-flight response", async () => {
  const { state, services } = memory();
  renewLocation(state, { latitude: 35, longitude: 140, observedAt: start });
  services.fetcher = async () => Response.json(quote);
  services.reverseGeocode = async ({ latitude }) => {
    if (latitude === 36) return "新しい市";
    renewLocation(state, {
      latitude: 36,
      longitude: 141,
      observedAt: start + 1,
    });
    return "以前の市";
  };
  const at = (millis: number) =>
    liveDashboard(services, telemetry, new Date(millis));
  assert.equal((await at(start)).location, "滞在先");
  assert.equal((await at(start + 2)).location, "新しい市");
});

test("automatic place names preserve manual overrides and old-location handling", async () => {
  const { state, services } = memory();
  services.fetcher = async () => Response.json(quote);
  let lookups = 0;
  services.reverseGeocode = async () => {
    lookups++;
    return "サンプル市";
  };
  const coordinates = { latitude: 35, longitude: 140 };
  const at = (millis: number) =>
    liveDashboard(services, telemetry, new Date(millis));
  renewLocation(state, {
    ...coordinates,
    label: "指定した地点",
    observedAt: start,
  });
  assert.equal((await at(start)).location, "指定した地点");
  renewLocation(state, { ...coordinates, label: null, observedAt: start + 1 });
  assert.equal((await at(start + 1 + 86_400_000)).location, "滞在先");
  assert.equal(lookups, 0);
  services.reverseGeocode = async () => {
    throw new Error("Lookup unavailable");
  };
  assert.equal((await at(start + 1)).location, "滞在先");
});

test("Cycrio's decimal amount reaches the rendered view and a revoked token clears cached payments", async () => {
  const { services, state } = memory();
  services.cycrio = {
    origin: "https://api.cycrio.com",
    token: "unreal-fixture",
  };
  let status = 200;
  services.fetcher = async (url) => {
    if (url.hostname === "api.frankfurter.dev") return Response.json(quote);
    if (status !== 200)
      return Response.json({ code: "authentication_required" }, { status });
    return Response.json({
      timezone: "Asia/Tokyo",
      from: "2026-12-02",
      until: "2027-12-02",
      upcoming: [
        {
          subscription_id: "11111111-1111-4111-8111-111111111111",
          service: "例",
          display_name: null,
          date: "2026-12-03",
          amount: "123456789012345678901234.000000000005",
          currency: "USD",
          status: "unknown",
          logo_url: null,
        },
      ],
    });
  };
  const first = await liveDashboard(services, telemetry, new Date(start));
  assert.equal(first.renewals.status, "ready");
  assert.match(
    dashboardHtml(first),
    /\$123,456,789,012,345,678,901,234\.000000000005/,
  );
  status = 401;
  const rejected = await liveDashboard(
    services,
    telemetry,
    new Date(start + 3_600_001),
  );
  assert.deepEqual(rejected.renewals, { status: "unavailable" });
  assert.equal(state.sources.cycrio.value, null);
  assert.doesNotMatch(dashboardHtml(rejected), /901,234/);
});
