import assert from "node:assert/strict";
import { test } from "node:test";
import { readLocation } from "../src/location.ts";
import {
  emptyHome,
  renewLocation,
  reserveSources,
  finishSources,
  presentCache,
} from "../src/storage/home.ts";
import { sha256 } from "../src/frame.ts";
import { frameApp, type FrameServices } from "../src/routes/frame.ts";
import { fixtureDashboard } from "../fixtures/frame.ts";

const now = new Date("2026-12-02T04:15:00Z").getTime();
const onlyWeather = { weather: true, fx: false, cycrio: false };
const location = {
  latitude: 35.37,
  longitude: 140.37,
  label: "試験地点",
  observedAt: now,
};
const read = (body: object) =>
  readLocation(
    new Request("https://local/v1/location", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    now,
  );

test("location requires a timezone and finite coordinates, rounds precision, and rejects future events", async () => {
  const valid = {
    latitude: 35.37124,
    longitude: 140.36951,
    label: " 地点 ",
    observed_at: "2026-12-02T13:15:00+09:00",
  };
  assert.deepEqual(await read(valid), {
    ...location,
    latitude: 35.371,
    label: "地点",
  });
  assert.equal(await read({ ...valid, latitude: 90.01 }), null);
  assert.equal(await read({ ...valid, longitude: "140" }), null);
  assert.equal(
    await read({ ...valid, observed_at: "2026-12-02T04:15:00" }),
    null,
  );
  assert.equal(
    await read({ ...valid, observed_at: "2026-02-31T04:15:00Z" }),
    null,
  );
  assert.equal(
    await read({ ...valid, observed_at: "2026-12-02T04:21:00Z" }),
    null,
  );
});

test("location updates are idempotent; stale or conflicting events and old weather are discarded", () => {
  const state = emptyHome();
  assert.equal(renewLocation(state, location), "updated");
  assert.equal(renewLocation(state, location), "unchanged");
  const codes = reserveSources(state, now, onlyWeather);
  assert.ok(codes.tickets.weather);
  const moved = {
    ...location,
    latitude: 36,
    label: null,
    observedAt: now + 1000,
  };
  assert.equal(renewLocation(state, moved), "updated");
  assert.equal(renewLocation(state, location), "conflict");
  assert.equal(renewLocation(state, { ...moved, label: "違う" }), "conflict");
  finishSources(state, now, {
    weather: {
      ticket: codes.tickets.weather,
      value: {
        current: {
          observedAt: now,
          code: 0,
          isDay: 1,
          temperature: 14,
          wind: 3,
        },
        hourly: [],
        daily: [],
      },
    },
  });
  assert.equal(state.sources.weather.value, null);
  assert.equal(state.location?.latitude, 36);
  assert.ok(reserveSources(state, now + 1000, onlyWeather).tickets.weather);
});

test("freshness limits attempts, preserves a holiday reference rate on failure, and expires stale values", () => {
  const state = emptyHome();
  const enabled = { weather: false, fx: true, cycrio: false };
  const { tickets } = reserveSources(state, now, enabled);
  assert.ok(tickets.fx);
  assert.equal(
    reserveSources(state, now + 5_000, enabled).tickets.fx,
    undefined,
  );
  const rate = {
    rate: 158.42,
    observedAt: "2026-11-27",
    source: "Frankfurter",
    kind: "daily-reference",
  } as const;
  finishSources(state, now, { fx: { ticket: tickets.fx, value: rate } });
  assert.equal(
    presentCache(state.sources.fx, "fx", now + 3_599_999).status,
    "ready",
  );
  assert.equal(
    reserveSources(state, now + 3_599_999, enabled).tickets.fx,
    undefined,
  );
  assert.ok(reserveSources(state, now + 3_600_000, enabled).tickets.fx);
  assert.deepEqual(presentCache(state.sources.fx, "fx", now + 3_600_000), {
    status: "stale",
    items: rate,
  });
  assert.equal(
    presentCache(state.sources.fx, "fx", now + 7 * 86_400_000 + 1).status,
    "unavailable",
  );
});

test("the live location route accepts only its dedicated token and never echoes coordinates", async () => {
  const state = emptyHome();
  const deviceToken = "a".repeat(43),
    locationToken = "b".repeat(43);
  let writes = 0;
  const service: FrameServices = {
    deviceTokens: JSON.stringify({ device: await sha256(deviceToken) }),
    now: () => new Date(now),
    buildDashboard: async (data, date) => fixtureDashboard(data, date),
    allowed: async () => true,
    render: async () => new Uint8Array(),
    read: async () => null,
    write: async () => {},
    location: {
      tokenHash: await sha256(locationToken),
      allowed: async () => true,
      write: async (value) => {
        writes++;
        return renewLocation(state, value);
      },
    },
  };
  const body = JSON.stringify({
    latitude: 35.37,
    longitude: 140.37,
    observed_at: "2026-12-02T04:15:00Z",
  });
  const call = (token: string, json = body) =>
    frameApp.request(
      "https://local/v1/location",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer " + token,
        },
        body: json,
      },
      service,
    );
  assert.equal((await call(deviceToken)).status, 401);
  assert.equal((await call(locationToken, "{}")).status, 422);
  const result = await call(locationToken);
  assert.equal(result.status, 204);
  assert.equal(await result.text(), "");
  assert.match(result.headers.get("cache-control") ?? "", /no-store/);
  assert.equal(writes, 1);
});
