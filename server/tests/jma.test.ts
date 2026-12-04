import assert from "node:assert/strict";
import { test } from "node:test";
import { jstDate } from "../src/jst.ts";
import {
  getSurfaceWeatherMap,
  getWeatherOverview,
  jmaOfficeForMunicipality,
} from "../src/providers/jma.ts";

const overview = {
  publishingOffice: "試験気象台",
  reportDatetime: "2026-12-04T11:00:00+09:00",
  targetArea: "千葉県",
  headlineText: "",
  text: "　雲が広がるでしょう。\r\n\r\n　夜は晴れる見込みです。",
};

test("JMA resolves municipalities via office ancestry, including split regions", () => {
  const expected: [string | null, string | null][] = [
    ["千葉県 千葉市中央区", "120000"],
    ["東京都 千代田区", "130000"],
    ["東京都 小笠原村", "130000"],
    ["北海道 札幌市中央区", "016000"],
    ["北海道 函館市", "017000"],
    ["北海道 稚内市", "011000"],
    ["北海道 釧路市", "014100"],
    ["北海道 標津郡中標津町", "014100"],
    ["鹿児島県 鹿児島市", "460100"],
    ["鹿児島県 奄美市", "460040"],
    ["鹿児島県 鹿児島郡十島村", "460040"],
    ["沖縄県 那覇市", "471000"],
    ["沖縄県 島尻郡南大東村", "472000"],
    ["沖縄県 宮古島市", "473000"],
    ["沖縄県 石垣市", "474000"],
    ["兵庫県 神戸市", "280000"],
    ["福島県 郡山市", "070000"],
    ["北海道", null],
    ["沖縄県 不明市", null],
    ["千葉県 新宿区", null],
    ["California Oakland", null],
    [null, null],
  ];
  for (const [label, areaCode] of expected)
    assert.equal(jmaOfficeForMunicipality(label), areaCode, label ?? "blank");
});

test("JMA overview preserves original text and requests an exact official office URL", async () => {
  const result = await getWeatherOverview("120000", async (url, init) => {
    assert.equal(
      url.href,
      "https://www.jma.go.jp/bosai/forecast/data/overview_forecast/120000.json",
    );
    assert.equal(init?.redirect, "manual");
    return Response.json(overview, { headers: { ETag: '"first"' } });
  });
  assert.equal(result.areaCode, "120000");
  assert.equal(result.areaName, overview.targetArea);
  assert.equal(result.publishingOffice, overview.publishingOffice);
  assert.equal(result.sourceUrl.endsWith("/120000.json"), true);
  assert.equal(result.reportedAt, "2026-12-04T02:00:00.000Z");
  assert.equal(result.body, overview.text);
  assert.equal(result.headline, "");

  const stillCurrent = await getWeatherOverview(
    "120000",
    async (_url, init) => {
      assert.equal(new Headers(init?.headers).get("If-None-Match"), '"first"');
      return new Response(null, { status: 304 });
    },
    result,
  );
  assert.equal(stillCurrent, result);

  const blank = await getWeatherOverview("120000", async () =>
    Response.json(
      { ...overview, text: "" },
      { headers: { "Last-Modified": "Fri, 04 Dec 2026 02:00:00 GMT" } },
    ),
  );
  assert.equal(blank.body, "");
  assert.equal(
    await getWeatherOverview(
      "120000",
      async (_url, init) => {
        assert.equal(
          new Headers(init?.headers).get("If-Modified-Since"),
          "Fri, 04 Dec 2026 02:00:00 GMT",
        );
        return new Response(null, { status: 304 });
      },
      blank,
    ),
    blank,
  );
});

test("JMA overview rejects non-office URLs, invalid JSON, invalid dates and HTTP errors", async () => {
  for (const code of ["../123", "123456", "120010"]) {
    await assert.rejects(
      getWeatherOverview(code, async () => {
        assert.fail("unrecognized office should never be requested");
      }),
      /JMA office/,
    );
  }
  const { publishingOffice: _missing, ...missingOffice } = overview;
  for (const response of [
    new Response("{broken", {
      headers: { "Content-Type": "application/json" },
    }),
    new Response("{}", { status: 503 }),
    new Response(null, {
      status: 302,
      headers: { Location: "https://example.invalid/overview" },
    }),
    Response.json(missingOffice),
    Response.json({ ...overview, headlineText: null }),
    Response.json({ ...overview, reportDatetime: "2026-02-30T00:01:00+09:00" }),
    Response.json({ ...overview, reportDatetime: "2026-12-04T11:00:00" }),
    Response.json({ ...overview, text: "長".repeat(40_000) }),
  ]) {
    await assert.rejects(getWeatherOverview("120000", async () => response));
  }

  const previous = await getWeatherOverview("120000", async () =>
    Response.json(overview, { headers: { ETag: '"chiba"' } }),
  );
  await assert.rejects(
    getWeatherOverview(
      "130000",
      async (_url, init) => {
        assert.equal(new Headers(init?.headers).get("If-None-Match"), null);
        return new Response(null, { status: 304 });
      },
      previous,
    ),
    /Provider response unavailable/,
  );
});

const filename = (created: string, observed: string, size = "1x1") =>
  `${created}_0_Z__C_010000_${observed}_MET_CHT_JCIspas_JCP${size}_JRjmahp_image.png`;
const older = filename("20261204170000", "20261204120000");
const latest = filename("20261204173000", "20261204150000");
const forecast = filename("20261204230000", "20261204180000");
const lists = {
  near_monochrome: { now: [latest, older], ft24: [forecast] },
  near: { now: [forecast] },
  asia_monochrome: { now: [forecast] },
};
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aGSsAAAAASUVORK5CYII=";
const pngBytes = Uint8Array.from(Buffer.from(png, "base64"));

test("JMA uses the latest observed map, converts its UTC identifier and reuses keyed image bytes", async () => {
  const calls: string[] = [];
  const fetcher = async (url: URL, init?: RequestInit) => {
    calls.push(url.href);
    assert.equal(init?.redirect, "manual");
    if (url.pathname.endsWith("/list.json")) {
      const headers = new Headers(init?.headers);
      if (headers.get("If-None-Match") === '"observation"')
        return new Response(null, { status: 304 });
      return Response.json(lists, { headers: { ETag: '"observation"' } });
    }
    assert.equal(url.pathname, "/bosai/weather_map/data/png/" + latest);
    return new Response(pngBytes, {
      headers: { "Content-Type": "image/png" },
    });
  };
  const map = await getSurfaceWeatherMap(fetcher);
  assert.equal(
    calls[0],
    "https://www.jma.go.jp/bosai/weather_map/data/list.json",
  );
  assert.equal(calls[1], map.imageUrl);
  assert.equal(map.sourceId, latest);
  assert.equal(map.pngBase64, png);
  assert.equal(map.observedAt, "2026-12-04T15:00:00.000Z");
  assert.equal(jstDate(new Date(map.observedAt)), "2026-12-05");
  assert.equal(await getSurfaceWeatherMap(fetcher, map), map);
  const newListing = await getSurfaceWeatherMap(async (url) => {
    assert.equal(url.pathname.endsWith("/list.json"), true);
    return Response.json(lists, { headers: { ETag: '"other-items"' } });
  }, map);
  assert.equal(newListing.pngBase64, map.pngBase64);
  assert.equal(newListing.etag, '"other-items"');
  assert.equal(calls.length, 3);

  await assert.rejects(
    getSurfaceWeatherMap(async (url) => {
      assert.equal(url.pathname.endsWith("/list.json"), true);
      return Response.json({ near_monochrome: { now: [older] } });
    }, map),
    /Older JMA observation/,
  );
});

test("JMA refuses malformed listings, unsafe names, and invalid PNG responses", async () => {
  for (const listing of [
    { near: { now: [latest] } },
    { near_monochrome: { now: ["https://example.invalid/" + latest] } },
    {
      near_monochrome: { now: [filename("20260204163000", "20260230150000")] },
    },
    {
      near_monochrome: {
        now: [filename("20261204173000", "20261204150000", "2000x2000")],
      },
    },
  ]) {
    await assert.rejects(
      getSurfaceWeatherMap(async (url) => {
        assert.equal(url.pathname.endsWith("/list.json"), true);
        return Response.json(listing);
      }),
      /JMA (map list|observation)/,
    );
  }
  for (const image of [
    new Response("unavailable", { status: 503 }),
    new Response(pngBytes, {
      headers: { "Content-Type": "text/html" },
    }),
    new Response("<html></html>", { headers: { "Content-Type": "image/png" } }),
    new Response(pngBytes.slice(0, 33), {
      headers: { "Content-Type": "image/png" },
    }),
    new Response(new Uint8Array(512 * 1024 + 1), {
      headers: { "Content-Type": "image/png" },
    }),
  ]) {
    await assert.rejects(
      getSurfaceWeatherMap(async (url) =>
        url.pathname.endsWith("/list.json") ? Response.json(lists) : image,
      ),
    );
  }
});
