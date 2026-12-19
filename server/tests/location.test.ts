import assert from "node:assert/strict";
import { test } from "node:test";
import { readLocation } from "../src/location.ts";
import {
  emptyHome,
  renewLocation,
  reserveSources,
  finishSources,
} from "../src/storage/home.ts";
import { sha256 } from "../src/frame.ts";
import { frameApp, type FrameServices } from "../src/routes/frame.ts";
import { fixtureDashboard } from "../fixtures/frame.ts";

const now = new Date("2026-12-02T04:15:00Z").getTime();
const onlyWeather = { weather: true, cycrio: false };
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
  state.weatherOffice = { office: "120000", retryAt: now + 3_600_000 };
  const moved = {
    ...location,
    latitude: 36,
    label: null,
    observedAt: now + 1000,
  };
  assert.equal(renewLocation(state, moved), "updated");
  assert.equal(state.weatherOffice, undefined);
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

test("the saved location read requires an independent token and returns only the persisted observation", async () => {
  const deviceToken = "a".repeat(43);
  const writerToken = "b".repeat(43);
  const readerToken = "c".repeat(43);
  const pixovueReaderToken = "e".repeat(43);
  const deviceHash = await sha256(deviceToken);
  const writerHash = await sha256(writerToken);
  const readerHash = await sha256(readerToken);
  const pixovueReaderHash = await sha256(pixovueReaderToken);
  let stored = { ...location, label: null as string | null };
  let reads = 0;
  let allowed = true;
  const services: FrameServices = {
    deviceTokens: JSON.stringify({ device: deviceHash }),
    now: () => new Date(now),
    buildDashboard: async (data, date) => fixtureDashboard(data, date),
    allowed: async () => true,
    render: async () => new Uint8Array(),
    read: async () => null,
    write: async () => {},
    location: {
      tokenHash: writerHash,
      allowed: async () => true,
      write: async () => {
        throw new Error("unexpected location write");
      },
    },
  };
  const readService = {
    tokenHash: readerHash,
    additionalTokenHash: pixovueReaderHash,
    allowed: async () => allowed,
    read: async () => {
      reads++;
      return stored;
    },
  };
  const call = (token?: string, origin = "https://local") =>
    frameApp.request(
      origin + "/v1/location",
      { headers: token ? { authorization: "Bearer " + token } : undefined },
      services,
    );

  assert.equal((await call(readerToken)).status, 404);
  services.locationRead = readService;
  assert.equal((await call(readerToken, "http://local")).status, 403);
  for (const token of [undefined, writerToken, deviceToken, "d".repeat(43)])
    assert.equal((await call(token)).status, 401);
  services.locationRead.tokenHash = writerHash;
  assert.equal((await call(writerToken)).status, 401);
  services.locationRead.tokenHash = deviceHash;
  assert.equal((await call(deviceToken)).status, 401);
  services.locationRead.tokenHash = readerHash;
  allowed = false;
  assert.equal((await call(readerToken)).status, 429);
  allowed = true;
  assert.equal(reads, 0);

  const response = await call(readerToken);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control") ?? "", /no-store/);
  assert.deepEqual(await response.json(), {
    latitude: stored.latitude,
    longitude: stored.longitude,
    label: null,
    observedAt: new Date(stored.observedAt).toISOString(),
  });

  stored = {
    latitude: 1,
    longitude: -2,
    label: "synthetic",
    observedAt: now + 60_000,
  };
  assert.deepEqual(await (await call(readerToken)).json(), {
    ...stored,
    observedAt: new Date(stored.observedAt).toISOString(),
  });
  assert.equal(reads, 2);
  assert.equal((await call(pixovueReaderToken)).status, 200);

  services.locationRead.read = async () => null;
  const missing = await call(readerToken);
  assert.equal(missing.status, 404);
  assert.match(missing.headers.get("cache-control") ?? "", /no-store/);
});
