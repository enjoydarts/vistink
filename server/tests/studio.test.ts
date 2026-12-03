import assert from "node:assert/strict";
import { test } from "node:test";
import { fixtureDashboard } from "../fixtures/frame.ts";
import { encodeFrame, sha256 } from "../src/frame.ts";
import type { LocationUpdate } from "../src/location.ts";
import { frameApp, type FrameServices } from "../src/routes/frame.ts";

const origin = "https://studio.example.invalid";
const device = "e1002-test";
const token = "a".repeat(43);
const preview = "/v1/devices/" + device + "/preview";
const now = new Date("2026-12-02T23:00:00+09:00");

async function harness(observedAt: number | null = null) {
  const pixels = new Uint8Array(384_000);
  pixels.set([0, 1, 2, 3, 4, 5, 1, 0]);
  const bytes = encodeFrame(pixels).buffer;
  const stored = {
    semanticSha256: "0".repeat(64),
    frameSha256: await sha256(bytes),
    bytes,
  };
  const changes: LocationUpdate[] = [];
  const refreshes: string[] = [];
  let reads = 0;
  let locationReads = 0;
  let renders = 0;
  const services: FrameServices = {
    deviceTokens: JSON.stringify({ [device]: await sha256(token) }),
    now: () => now,
    buildDashboard: async (data) => fixtureDashboard(data, now),
    allowed: async () => true,
    read: async () => {
      reads++;
      return stored;
    },
    write: async () => {},
    render: async () => {
      renders++;
      return pixels;
    },
    studio: {
      origin,
      verify: async (assertion) => assertion === "verified",
      allowed: async () => true,
      locationObservedAt: async () => {
        locationReads++;
        return observedAt;
      },
      updateLocation: async (update) => {
        changes.push(update);
      },
      requestRefresh: async (id) => {
        refreshes.push(id);
      },
    },
  };
  return {
    request: (url: string, init?: RequestInit) =>
      frameApp.request(url, init, services),
    services,
    stored,
    pixels,
    changes,
    refreshes,
    reads: () => reads,
    locationReads: () => locationReads,
    renders: () => renders,
  };
}

const access = { "cf-access-jwt-assertion": "verified" };

test("restricts the preview to the Studio origin and admin identity before reading data", async () => {
  const h = await harness();
  assert.equal(
    (
      await h.request("https://api.example.invalid" + preview, {
        headers: access,
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await h.request(origin + preview, {
        headers: { authorization: "Bearer " + token },
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await h.request(origin + preview, {
        headers: { "cf-access-jwt-assertion": "invalid" },
      })
    ).status,
    401,
  );
  assert.equal(
    (await h.request(origin + "/v1/devices/other/preview", { headers: access }))
      .status,
    404,
  );
  assert.equal(h.reads(), 0);
  assert.equal(h.locationReads(), 0);
  const response = await h.request(origin + preview, { headers: access });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /text\/html/);
  assert.match(
    response.headers.get("cache-control") ?? "",
    /private.*no-store/,
  );
  assert.match(
    response.headers.get("content-security-policy") ?? "",
    /frame-ancestors 'none'/,
  );
  const html = await response.text();
  assert.match(html, /最新生成フレーム/);
  assert.match(html, /最終位置更新\s+未登録/);
  assert.equal(h.reads(), 1);
  assert.equal(h.locationReads(), 1);
  assert.equal(h.renders(), 0);
});

test("shows the saved location time in JST even without a generated frame", async () => {
  const h = await harness(now.getTime());
  h.services.read = async () => null;
  const response = await h.request(origin + preview, { headers: access });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(
    html,
    /最終位置更新\s+<time datetime="2026-12-02T14:00:00\.000Z"\s*>\s*2026\/12\/02 23:00:00（JST）\s*<\/time\s*>/,
  );
  assert.doesNotMatch(html, /<canvas/);
  assert.equal(h.renders(), 0);
});

test("keeps the frame preview available during a location read failure", async () => {
  const h = await harness();
  h.services.studio!.locationObservedAt = async () => {
    throw new Error("Storage unavailable");
  };
  const response = await h.request(origin + preview, { headers: access });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /最終位置更新\s+取得不可/);
  assert.match(html, /<canvas/);
});

test("does not emit a preview for an absent or corrupt frame", async () => {
  const h = await harness();
  h.stored.bytes = h.stored.bytes.slice(0, -1);
  const corrupt = await h.request(origin + preview, { headers: access });
  assert.equal(corrupt.status, 200);
  assert.doesNotMatch(await corrupt.text(), /<canvas/);
  h.services.read = async () => null;
  const missing = await h.request(origin + preview, { headers: access });
  assert.equal(missing.status, 200);
  assert.match(await missing.text(), /次回のフレーム取得/);
  h.services.studio = undefined;
  assert.equal(
    (await h.request(origin + preview, { headers: access })).status,
    404,
  );
});

test("requires a same-origin admin POST to change location or request a refresh", async () => {
  const h = await harness();
  const post = (suffix: string, from: string, body?: string) =>
    h.request(origin + preview + suffix, {
      method: "POST",
      headers: {
        ...access,
        origin: from,
        "content-type": "application/x-www-form-urlencoded",
      },
      body,
    });
  assert.equal(
    (await post("/refresh", "https://elsewhere.invalid")).status,
    403,
  );
  assert.equal(
    (await post("/location", origin, "latitude=91&longitude=140")).status,
    422,
  );
  assert.deepEqual(h.changes, []);
  const updated = await post(
    "/location",
    origin,
    "latitude=35.37124&longitude=140.36951&label=%20Test%20",
  );
  assert.equal(updated.status, 303);
  assert.deepEqual(h.changes, [
    {
      latitude: 35.371,
      longitude: 140.37,
      label: "Test",
      observedAt: now.getTime(),
    },
  ]);
  assert.equal((await post("/refresh", origin)).status, 303);
  assert.deepEqual(h.refreshes, [device]);
  assert.equal(h.renders(), 0);
});
