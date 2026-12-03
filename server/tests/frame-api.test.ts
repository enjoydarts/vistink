import assert from "node:assert/strict";
import { test } from "node:test";
import { fixtureDashboard } from "../fixtures/frame.ts";
import { sha256 } from "../src/frame.ts";
import {
  frameApp,
  type FrameServices,
  type StoredFrame,
} from "../src/routes/frame.ts";

const tokenA = "a".repeat(43);
const tokenB = "b".repeat(43);
const deviceTokens = JSON.stringify({
  alpha: await sha256(tokenA),
  bravo: await sha256(tokenB),
});
const observation = {
  schema_version: 1,
  firmware_version: "0.1.0",
  temperature_c: 22.4,
  humidity_percent: 48.2,
  battery_voltage: 3.91,
  battery_percent: 86,
  wifi: { ssid: "synthetic", ipv4: "192.0.2.5", rssi_dbm: -48 },
  last_frame_sha256: null as string | null,
};

function harness() {
  const cache = new Map<string, StoredFrame>();
  const rendered: string[] = [];
  let timestamp = "2026-12-02T11:00:00Z";
  let limited = false;
  let failed = false;
  let generation: string | null = null;
  let samePixels = false;
  const services: FrameServices = {
    deviceTokens,
    now: () => new Date(timestamp),
    buildDashboard: async (data, now) => fixtureDashboard(data, now),
    allowed: async () => !limited,
    read: async (id) => cache.get(id) ?? null,
    write: async (id, stored) => {
      cache.set(id, stored);
    },
    frameRefreshGeneration: async () => generation,
    render: async (html) => {
      if (failed) throw new Error("private data");
      rendered.push(html);
      const ids = new Uint8Array(384_000);
      ids[0] = samePixels ? 1 : rendered.length % 6;
      return ids;
    },
  };
  function request(
    options: { id?: string; token?: string | null; body?: string } = {},
  ) {
    const token = options.token === undefined ? tokenA : options.token;
    return frameApp.request(
      "https://localhost/v1/devices/" + (options.id ?? "alpha") + "/frame",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: "Bearer " + token } : {}),
        },
        body: options.body ?? JSON.stringify(observation),
      },
      services,
    );
  }
  return {
    request,
    cache,
    rendered,
    setTime: (value: string) => {
      timestamp = value;
    },
    limit: () => {
      limited = true;
    },
    fail: () => {
      failed = true;
    },
    recover: () => {
      failed = false;
    },
    requestRefresh: () => {
      generation = crypto.randomUUID();
    },
    keepPixels: () => {
      samePixels = true;
    },
  };
}

test("renders once and returns 204 only for the cached, matching frame digest", async () => {
  const h = harness();
  const first = await h.request();
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("content-type"), "application/octet-stream");
  assert.equal(first.headers.get("content-length"), "192016");
  assert.equal(first.headers.get("x-frame-format"), "epd6-v1");
  const digest = await sha256(await first.arrayBuffer());
  assert.equal(first.headers.get("x-frame-sha256"), digest);
  assert.match(first.headers.get("cache-control") ?? "", /private.*no-store/);
  h.setTime("2026-12-02T11:20:00Z");
  const update = {
    ...observation,
    temperature_c: 22.49,
    humidity_percent: 48.4,
    last_frame_sha256: digest,
  };
  const unchanged = await h.request({ body: JSON.stringify(update) });
  assert.equal(unchanged.status, 204);
  assert.equal(await unchanged.text(), "");
  const old = await h.request({
    body: JSON.stringify({ ...update, last_frame_sha256: "0".repeat(64) }),
  });
  assert.equal(old.status, 200);
  assert.equal(old.headers.get("x-frame-sha256"), digest);
  assert.equal(h.rendered.length, 1);
  assert.match(h.rendered[0], /2026\/12\/02 20:00/);
});

test("retries an admin regeneration after a renderer failure and skips equally rendered pixels", async () => {
  const h = harness();
  const original = await h.request();
  const body = JSON.stringify({
    ...observation,
    last_frame_sha256: original.headers.get("x-frame-sha256"),
  });
  h.requestRefresh();
  h.fail();
  assert.equal((await h.request({ body })).status, 503);
  assert.equal(
    h.cache.get("alpha")?.frameSha256,
    original.headers.get("x-frame-sha256"),
  );
  h.recover();
  h.keepPixels();
  assert.equal((await h.request({ body })).status, 204);
  assert.equal(h.rendered.length, 2);
  assert.equal((await h.request({ body })).status, 204);
  assert.equal(h.rendered.length, 2);
});

test("repaints for display threshold and JST midnight, and regenerates after cache eviction", async () => {
  const h = harness();
  const first = await h.request();
  const second = await h.request({
    body: JSON.stringify({
      ...observation,
      temperature_c: 22.9,
      last_frame_sha256: first.headers.get("x-frame-sha256"),
    }),
  });
  assert.equal(second.status, 200);
  h.setTime("2026-12-02T15:00:00Z");
  const midnight = await h.request({
    body: JSON.stringify({
      ...observation,
      temperature_c: 22.9,
      last_frame_sha256: second.headers.get("x-frame-sha256"),
    }),
  });
  assert.equal(midnight.status, 200);
  assert.match(h.rendered.at(-1) ?? "", /2026\/12\/03 00:00/);
  h.cache.clear();
  assert.equal((await h.request()).status, 200);
  assert.equal(h.rendered.length, 4);
});

test("authenticates bearer and device before touching private data", async () => {
  const h = harness();
  for (const [options, status] of [
    [{ token: null }, 401],
    [{ token: "x".repeat(43) }, 401],
    [{ id: "bravo" }, 403],
  ] as const) {
    const response = await h.request(options);
    assert.equal(response.status, status);
    assert.doesNotMatch(await response.text(), /synthetic|192\.0\.2/);
  }
  assert.equal(h.rendered.length, 0);
  assert.equal(h.cache.size, 0);
});

test("limits body bytes, schema ranges, UTF-8 SSID and oversized requests", async () => {
  const h = harness();
  const invalid = [
    "x".repeat(3000),
    "{",
    JSON.stringify({ ...observation, humidity_percent: 101 }),
    JSON.stringify({
      ...observation,
      wifi: { ...observation.wifi, ssid: "美".repeat(11) },
    }),
    JSON.stringify({
      ...observation,
      wifi: { ...observation.wifi, ipv4: "192.0.2.256" },
    }),
  ];
  for (const body of invalid)
    assert.equal((await h.request({ body })).status, 422);
  assert.equal(h.rendered.length, 0);
});

test("returns a bounded failure for rate limits and failed renderer, without changing cache", async () => {
  const h = harness();
  const first = await h.request();
  h.fail();
  const failed = await h.request({
    body: JSON.stringify({ ...observation, battery_percent: 20 }),
  });
  assert.equal(failed.status, 503);
  assert.doesNotMatch(await failed.text(), /private data/);
  assert.equal(
    h.cache.get("alpha")?.frameSha256,
    first.headers.get("x-frame-sha256"),
  );
  h.limit();
  assert.equal((await h.request()).status, 429);
});
