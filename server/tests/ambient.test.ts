import assert from "node:assert/strict";
import { test } from "node:test";
import { frameApp, type FrameServices } from "../src/routes/frame.ts";
import { sha256 } from "../src/frame.ts";
import { fixtureDashboard } from "../fixtures/frame.ts";

test("ambient observations are available only to the dedicated reader", async () => {
  const deviceToken = "a".repeat(43);
  const writerToken = "b".repeat(43);
  const previousReader = "c".repeat(43);
  const reader = "d".repeat(43);
  const now = new Date("2026-12-20T08:00:00Z");
  const sample = {
    temperatureC: 21.5,
    humidityPct: 45,
    observedAt: now.toISOString(),
    history: [],
  };
  let reads = 0;
  let available = true;
  let allowed = true;
  const service: FrameServices = {
    deviceTokens: JSON.stringify({ device: await sha256(deviceToken) }),
    now: () => now,
    buildDashboard: async (telemetry, date) =>
      fixtureDashboard(telemetry, date),
    allowed: async () => true,
    read: async () => null,
    write: async () => {},
    render: async () => new Uint8Array(),
    location: {
      tokenHash: await sha256(writerToken),
      allowed: async () => true,
      write: async () => "updated",
    },
    locationRead: {
      tokenHash: await sha256(previousReader),
      ambientTokenHash: await sha256(reader),
      allowed: async () => true,
      read: async () => ({
        latitude: 35,
        longitude: 139,
        label: null,
        observedAt: now.getTime(),
      }),
    },
    ambientRead: {
      tokenHash: await sha256(reader),
      allowed: async () => allowed,
      read: async () => {
        reads++;
        return available ? sample : null;
      },
    },
  };
  const call = (path: string, token?: string) =>
    frameApp.fetch(
      new Request(`https://local${path}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      }),
      service,
    );
  for (const token of [undefined, deviceToken, writerToken, previousReader])
    assert.equal((await call("/v1/ambient", token)).status, 401);
  assert.equal(reads, 0);
  const result = await call("/v1/ambient", reader);
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), sample);
  assert.match(result.headers.get("cache-control") ?? "", /no-store/);
  assert.equal((await call("/v1/location", previousReader)).status, 200);
  assert.equal((await call("/v1/location", reader)).status, 200);
  available = false;
  assert.equal((await call("/v1/ambient", reader)).status, 404);
  allowed = false;
  assert.equal((await call("/v1/ambient", reader)).status, 429);
  assert.equal(reads, 2);
});
