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

test("uses the official logo and same-origin metadata on Studio pages", async () => {
  const h = await harness();
  const response = await h.request(origin + preview, { headers: access });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /<img\s+src="\/brand\/logo-240\.png"[^>]+alt="Vistink"/);
  assert.match(html, /rel="icon"[^>]+href="\/favicon\.ico"/);
  assert.match(
    html,
    /rel="apple-touch-icon"[^>]+href="\/brand\/apple-touch-icon\.png"/,
  );
  assert.match(
    html,
    /rel="manifest"[^>]+href="\/manifest\.webmanifest"[^>]+crossorigin="use-credentials"/,
  );
  assert.match(
    html,
    /property="og:image"\s+content="https:\/\/studio\.example\.invalid\/brand\/og-image-1200x630\.png"/,
  );
  assert.match(
    response.headers.get("content-security-policy") ?? "",
    /img-src 'self'; manifest-src 'self'/,
  );
});

test("brands the Studio setup, About and browser errors while preserving authorization and JSON errors", async () => {
  const h = await harness();
  h.services.deviceTokens = undefined;
  const setup = await h.request(origin + "/", { headers: access });
  assert.equal(setup.status, 200);
  assert.match(await setup.text(), /初期セットアップ/);

  const aboutPath = origin + "/about";
  assert.equal((await h.request(aboutPath)).status, 401);
  const about = await h.request(aboutPath, { headers: access });
  assert.equal(about.status, 200);
  assert.match(await about.text(), /Your world, at a glance\./);
  const denied = await h.request(aboutPath, {
    headers: { accept: "text/html" },
  });
  assert.equal(denied.status, 401);
  assert.match(denied.headers.get("content-type") ?? "", /text\/html/);
  assert.match(await denied.text(), /\/brand\/logo-240\.png/);
  const missing = await h.request(origin + "/missing", {
    headers: { ...access, accept: "text/html" },
  });
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /\/brand\/logo-240\.png/);
  for (const accept of ["application/json", "*/*"]) {
    const json = await h.request(origin + preview, { headers: { accept } });
    assert.equal(json.status, 401);
    assert.deepEqual(await json.json(), { error: "authentication_required" });
  }
  for (const method of ["GET", "POST"]) {
    const unknownApi = await h.request(origin + "/v1/missing", {
      method,
      headers: { accept: "text/html" },
    });
    assert.equal(unknownApi.status, 404);
    assert.equal(await unknownApi.text(), "404 Not Found");
  }
});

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

test("Studio keeps selected page and ordering settings behind same-origin admin access", async () => {
  const h = await harness();
  const studio = h.services.studio!;
  const changes: string[] = [];
  studio.pages = {
    read: async () => ({
      order: ["home", "nikkei", "sp500", "nasdaq", "sox", "vix", "usdjpy"],
      homeOnSchedule: false,
    }),
    select: async (id, page) => {
      changes.push(id, page);
    },
    update: async (id, settings) => {
      changes.push(
        id,
        settings.order.join(","),
        String(settings.homeOnSchedule),
      );
    },
  };
  let viewedPage: string | undefined;
  h.services.read = async (_id, page) => {
    viewedPage = page;
    return h.stored;
  };
  const selected = await h.request(origin + preview + "?page=vix", {
    headers: access,
  });
  assert.equal(selected.status, 200);
  assert.equal(viewedPage, "vix");
  const html = await selected.text();
  assert.match(html, /定期更新時にホームに戻る/);
  assert.match(html, /次回通信で VIX を表示/);
  assert.equal(h.renders(), 0);
  const post = (action: string, body: string, source = origin) =>
    h.request(origin + preview + action, {
      method: "POST",
      headers: {
        ...access,
        origin: source,
        "content-type": "application/x-www-form-urlencoded",
      },
      body,
    });
  assert.equal(
    (await post("/page", "page=vix", "https://invalid.example")).status,
    403,
  );
  assert.equal((await post("/page", "page=bad")).status, 422);
  assert.equal(
    (await post("/page-order", "order=home&order=home")).status,
    422,
  );
  assert.deepEqual(changes, []);
  const command = await post("/page", "page=vix");
  assert.equal(command.status, 303);
  assert.match(command.headers.get("Location") ?? "", /saved=page&page=vix/);
  const ordered = "vix,home,nikkei,sp500,nasdaq,sox,usdjpy";
  assert.equal(
    (
      await post(
        "/page-order",
        ordered
          .split(",")
          .map((id) => "order=" + id)
          .join("&") + "&homeOnSchedule=1",
      )
    ).status,
    303,
  );
  assert.deepEqual(changes, [device, "vix", device, ordered, "true"]);
});

test("usage refresh shows the latest account observation and the reason for keeping the previous result", async () => {
  const h = await harness();
  const studio = h.services.studio!;
  studio.market = async () => null;
  studio.marketUsage = async () => ({
    budget: { day: "2026-12-02", normalUnits: 18, reserveUnits: 0 },
    usage: {
      observedAt: now.getTime(),
      data: {
        apiRequests: 20,
        apiRequestsDate: "2026-12-02",
        dailyRateLimit: 20,
        extraLimit: 1234,
      },
      failure: null,
      warnings: [],
      localUnitsAtObservation: 18,
    },
  });
  const url = origin + preview + "/market-usage?page=vix";
  const outcomes = [
    ["updated", /使用量と追加残高を更新しました/],
    ["recent", /直近1分以内に照会/],
    ["busy", /市場データの取得処理中/],
    ["failed", /使用量を取得できませんでした/],
  ] as const;
  const current = await h.request(origin + preview, { headers: access });
  const extraLimit = /追加残高<\/dt>\s*<dd>\s*1,234\s*<small>コール/;
  assert.match(await current.text(), extraLimit);
  for (const [outcome, message] of outcomes) {
    studio.refreshMarketUsage = async () => outcome;
    const unauthenticated = await h.request(url, { method: "POST" });
    assert.equal(unauthenticated.status, 401);
    const response = await h.request(url, {
      method: "POST",
      headers: { ...access, origin },
    });
    assert.equal(response.status, 303);
    const redirect = origin + response.headers.get("location");
    assert.match(redirect, /usage=.*&page=vix#market-heading$/);
    const html = await (await h.request(redirect, { headers: access })).text();
    assert.match(html, message);
    assert.match(
      html,
      /EODHDの日次枠の消費<\/dt>\s*<dd>\s*20\s*\/\s*20\s*<small>コール/,
    );
    assert.match(html, extraLimit);
  }
});
