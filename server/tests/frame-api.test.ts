import assert from "node:assert/strict";
import { test } from "node:test";
import { fixtureDashboard } from "../fixtures/frame.ts";
import { fixtureMarketDetail } from "../fixtures/market-detail.ts";
import type { WeatherOutlook } from "../src/render/weather-outlook.ts";
import { framePayload, sha256 } from "../src/frame.ts";
import {
  defaultPageConfig,
  defaultPageOrder,
  marketPageId,
  type PageConfig,
} from "../src/pages.ts";
import {
  readTelemetrySteps,
  telemetryDisplay,
} from "../src/render/telemetry-view.ts";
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

function harness(steps?: string) {
  const cache = new Map<string, StoredFrame>();
  const rendered: string[] = [];
  let timestamp = "2026-12-02T11:00:00Z";
  let limited = false;
  let failed = false;
  let generation: string | null = null;
  let samePixels = false;
  let quoteShift = 0;
  let pages = defaultPageConfig;
  let overviewBody =
    "山沿いでは雲が広がるでしょう。平野部は晴れる見込みです。".repeat(32);
  const cachedKey = (id: string, page?: string, part = 1) =>
    (page && page !== "home" ? id + ":" + page : id) +
    (part > 1 ? ":" + part : "");
  const services: FrameServices = {
    deviceTokens,
    now: () => new Date(timestamp),
    buildDashboard: async (data, now) => {
      const model = fixtureDashboard(data, now, readTelemetrySteps(steps));
      const nikkei = model.market.nikkei;
      if ("items" in nikkei)
        nikkei.items = {
          ...nikkei.items,
          quoteAt: nikkei.items.quoteAt + quoteShift,
        };
      return model;
    },
    allowed: async () => !limited,
    buildMarketDetail: async (data, now, page, position) =>
      fixtureMarketDetail(
        fixtureDashboard(data, now),
        marketPageId(page),
        position,
      ),
    pageConfig: async () => pages,
    buildWeatherOutlook: async (
      telemetry,
      now,
      position,
      pageCount,
    ): Promise<WeatherOutlook> => ({
      renderedAt: now.toISOString(),
      device: telemetryDisplay(telemetry, readTelemetrySteps(steps)).device,
      position,
      pageCount,
      areaUnknown: false,
      overview: {
        value: {
          areaCode: "120000",
          areaName: "千葉県",
          publishingOffice: "合成気象台",
          reportedAt: "2026-12-02T17:00:00+09:00",
          headline: "",
          body: overviewBody,
          sourceUrl: "https://example.com/overview",
        },
        stale: false,
        failed: false,
      },
      map: { value: null, stale: false, failed: true },
    }),
    read: async (id, page, part) =>
      cache.get(cachedKey(id, page, part)) ?? null,
    write: async (id, stored, page, part) => {
      cache.set(cachedKey(id, page, part), stored);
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
    options: {
      id?: string;
      token?: string | null;
      body?: string;
      query?: string;
    } = {},
  ) {
    const token = options.token === undefined ? tokenA : options.token;
    return frameApp.request(
      "https://localhost/v1/devices/" +
        (options.id ?? "alpha") +
        "/frame" +
        (options.query ?? ""),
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
    shiftQuoteTime: (milliseconds: number) => {
      quoteShift = milliseconds;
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
    setPages: (settings: PageConfig) => {
      pages = settings;
    },
    setOverview: (body: string) => {
      overviewBody = body;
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

test("negotiated weather is after home and caches each part without time-only repaints", async () => {
  const h = harness();
  const home = await h.request({ query: "?page=home&weather=1" });
  assert.equal(home.status, 200);
  assert.equal(
    home.headers.get("X-Vistink-Page-Order"),
    "home,weather,nikkei,sp500,nasdaq,sox,vix,usdjpy",
  );
  assert.equal(home.headers.get("X-Vistink-Weather-Parts"), null);
  const page = "?page=weather&weather=1";
  const first = await h.request({ query: page });
  const last = await h.request({ query: page + "&part=last" });
  assert.equal(first.status, 200);
  assert.equal(last.status, 200);
  const parts = Number(
    first.headers.get("X-Vistink-Weather-Parts")?.split("/")[1],
  );
  assert.ok(parts > 1);
  assert.equal(
    last.headers.get("X-Vistink-Weather-Parts"),
    parts + "/" + parts,
  );
  assert.notEqual(
    first.headers.get("X-Frame-SHA256"),
    last.headers.get("X-Frame-SHA256"),
  );
  const body = JSON.stringify({
    ...observation,
    last_frame_sha256: first.headers.get("X-Frame-SHA256"),
  });
  h.setTime("2026-12-02T16:00:00Z"); // Across midnight in Japan.
  const unchanged = await h.request({
    query: page + "&displayed=weather",
    body,
  });
  assert.equal(unchanged.status, 204);
  assert.equal(unchanged.headers.get("X-Vistink-Weather-Parts"), "1/" + parts);
  assert.equal(h.rendered.length, 3);
  assert.ok(
    h.cache.has("alpha:weather") && h.cache.has("alpha:weather:" + parts),
  );
  h.setOverview("晴れる見込みです。");
  const clamped = await h.request({ query: page + "&part=" + parts });
  assert.equal(clamped.headers.get("X-Vistink-Weather-Parts"), "1/1");
});

test("the weather footer uses the same displayed telemetry as home", async () => {
  const h = harness();
  const query = "?page=weather&weather=1";
  const first = await h.request({ query });
  assert.equal(first.status, 200);
  assert.match(h.rendered[0], /data-field="ssid" title="synthetic">synthetic/);
  assert.match(h.rendered[0], /data-field="ipv4">192\.0\.2\.5/);
  assert.match(h.rendered[0], /−50 dBm/);
  assert.match(h.rendered[0], />更新 2026\/12\/02 20:00<\/time>/);
  assert.match(h.rendered[0], />85%<\/span>/);
  assert.match(h.rendered[0], />Vistink v0\.1\.0<\/span>/);
  const last_frame_sha256 = first.headers.get("X-Frame-SHA256");
  const body = (battery_percent: number) =>
    JSON.stringify({ ...observation, battery_percent, last_frame_sha256 });
  const displayed = query + "&displayed=weather";
  assert.equal(
    (await h.request({ query: displayed, body: body(87) })).status,
    204,
  );
  assert.equal(
    (await h.request({ query: displayed, body: body(88) })).status,
    200,
  );
  assert.match(h.rendered[1], />90%<\/span>/);
});

test("a timestamp-only market update does not render or repaint", async () => {
  const h = harness();
  const first = await h.request();
  assert.equal(first.status, 200);
  const digest = await sha256(await first.arrayBuffer());
  h.shiftQuoteTime(60_000);
  const next = await h.request({
    body: JSON.stringify({ ...observation, last_frame_sha256: digest }),
  });
  assert.equal(next.status, 204);
  assert.equal(h.rendered.length, 1);
});

test("page-aware 204 requires the actually displayed page even with identical pixels", async () => {
  const h = harness();
  h.keepPixels();
  const first = await h.request({ query: "?page=nikkei" });
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("X-Frame-Page"), "nikkei");
  assert.equal(
    first.headers.get("X-Vistink-Page-Order"),
    defaultPageOrder.join(","),
  );
  const digest = await sha256(await first.arrayBuffer());
  const body = JSON.stringify({ ...observation, last_frame_sha256: digest });
  const same = await h.request({
    query: "?page=nikkei&displayed=nikkei",
    body,
  });
  assert.equal(same.status, 204);
  assert.equal(same.headers.get("X-Frame-Page"), "nikkei");
  const switched = await h.request({
    query: "?page=vix&displayed=nikkei",
    body,
  });
  assert.equal(switched.status, 200);
  assert.equal(switched.headers.get("X-Frame-SHA256"), digest);
  assert.equal(switched.headers.get("X-Frame-Page"), "vix");
  assert.deepEqual([...h.cache.keys()], ["alpha:nikkei", "alpha:vix"]);
  assert.equal((await h.request({ query: "?page=unknown" })).status, 422);
});

test("a queued Studio page applies to the new client only and its acknowledgement is idempotent", async () => {
  const h = harness();
  const revision = "094fe80a-1523-4bfb-a294-2132da1601b0";
  h.setPages({
    ...defaultPageConfig,
    homeOnSchedule: true,
    command: { page: "vix", revision },
  });
  const legacy = await h.request();
  assert.equal(legacy.status, 200);
  assert.equal(legacy.headers.get("X-Frame-Page"), null);
  const selected = await h.request({ query: "?page=nikkei&schedule=1" });
  assert.equal(selected.headers.get("X-Frame-Page"), "vix");
  assert.equal(selected.headers.get("X-Vistink-Page-Selection"), revision);
  const user = await h.request({ query: "?page=nikkei&applied=" + revision });
  assert.equal(user.headers.get("X-Frame-Page"), "nikkei");
  assert.equal(user.headers.get("X-Vistink-Page-Selection"), null);
  const scheduled = await h.request({
    query: "?page=vix&schedule=1&applied=" + revision,
  });
  assert.equal(scheduled.headers.get("X-Frame-Page"), "home");
});

test("uses configured temperature steps consistently in the displayed frame and change detection", async () => {
  const h = harness('{"temperatureC":2}');
  const first = await h.request();
  assert.equal(first.status, 200);
  assert.match(h.rendered[0], /室温<strong class="red">22\.0°C<\/strong>/);
  const requestTemperature = (temperature_c: number) =>
    h.request({
      body: JSON.stringify({
        ...observation,
        temperature_c,
        last_frame_sha256: first.headers.get("x-frame-sha256"),
      }),
    });
  assert.equal((await requestTemperature(22.9)).status, 204);
  assert.equal(h.rendered.length, 1);
  assert.equal((await requestTemperature(23.1)).status, 200);
  assert.match(h.rendered[1], /室温<strong class="red">24\.0°C<\/strong>/);
});

test("repairs changed cached bytes before acknowledging a match without advancing the display time", async () => {
  const h = harness();
  h.keepPixels();
  const original = await h.request();
  const digest = original.headers.get("x-frame-sha256");
  const stored = h.cache.get("alpha")!;
  const bytes = new Uint8Array(stored.bytes.slice(0));
  bytes[16] ^= 0x01;
  h.cache.set("alpha", { ...stored, bytes: bytes.buffer });
  h.setTime("2026-12-02T11:20:00Z");
  const body = JSON.stringify({ ...observation, last_frame_sha256: digest });
  h.fail();
  assert.equal((await h.request({ body })).status, 503);
  h.recover();
  const repaired = await h.request({ body });
  assert.equal(repaired.status, 204);
  assert.equal(await repaired.text(), "");
  assert.equal(h.rendered.length, 2);
  assert.equal(h.rendered[1], h.rendered[0]);
  assert.equal(await sha256(h.cache.get("alpha")!.bytes), digest);
});

test("rebuilds a malformed cached frame even when its digest matches its bytes", async () => {
  for (const byte of [0, 16]) {
    const h = harness();
    await h.request();
    const original = h.cache.get("alpha")!;
    const bytes = new Uint8Array(original.bytes.slice(0));
    bytes[byte] = 0xff;
    h.cache.set("alpha", {
      ...original,
      bytes: bytes.buffer,
      frameSha256: await sha256(bytes),
    });
    const repaired = await h.request();
    assert.equal(repaired.status, 200);
    const repairedBytes = await repaired.arrayBuffer();
    assert.ok(framePayload(repairedBytes));
    assert.equal(
      repaired.headers.get("x-frame-sha256"),
      await sha256(repairedBytes),
    );
    assert.equal(h.rendered.length, 2);
  }
});

test("uses an intact older cache entry without stored display time", async () => {
  const h = harness();
  const first = await h.request();
  const { bytes, semanticSha256, frameSha256 } = h.cache.get("alpha")!;
  h.cache.set("alpha", { bytes, semanticSha256, frameSha256 });
  h.fail();
  const body = JSON.stringify({
    ...observation,
    last_frame_sha256: frameSha256,
  });
  assert.equal(first.status, 200);
  assert.equal((await h.request({ body })).status, 204);
  assert.equal(h.rendered.length, 1);
});

test("uses current display time when corrupted cache metadata has an unusable timestamp", async () => {
  for (const renderedAt of [
    "unknown",
    "2026-12-01T11:00:00Z",
    "2026-12-02T11:21:00Z",
  ]) {
    const h = harness();
    await h.request();
    const stored = h.cache.get("alpha")!;
    h.cache.set("alpha", {
      ...stored,
      renderedAt,
      frameSha256: "0".repeat(64),
    });
    h.setTime("2026-12-02T11:20:00Z");
    assert.equal((await h.request()).status, 200);
    assert.match(h.rendered.at(-1) ?? "", /2026\/12\/02 20:20/);
  }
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
