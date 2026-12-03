import assert from "node:assert/strict";
import { test } from "node:test";
import { demo } from "../fixtures/dashboard.ts";
import {
  marketDetailHtml,
  type MarketDetail,
} from "../src/render/market-detail.ts";

const detail: MarketDetail = {
  id: "nikkei",
  position: 2,
  renderedAt: "2026-12-03T07:00:00Z",
  location: "サンプル地点",
  device: demo.device,
  quote: {
    status: "ready",
    items: {
      price: 15240,
      previousClose: 15000,
      change: 240,
      changePercent: 1.6,
      quoteAt: Date.parse("2026-12-03T06:30:00Z"),
      kind: "delayed",
      marketState: "closed",
    },
  },
  quoteFetchedAt: Date.parse("2026-12-03T06:55:00Z"),
  history: {
    status: "ready",
    items: {
      from: "2026-09-03",
      to: "2026-12-03",
      fetchedAt: Date.parse("2026-12-02T23:00:00Z"),
      points: [
        { date: "2026-09-03", close: 10000 },
        { date: "2026-09-04", close: 9000 },
        { date: "2026-09-07", close: 11500 },
      ],
    },
  },
};

test("detail prices, period statistics, and quote timing remain distinct", () => {
  const html = marketDetailHtml(detail);
  assert.match(html, /日経平均/);
  assert.match(html, /15,240\.00/);
  assert.match(html, /\+240\.00/);
  assert.match(html, /▲ \+1\.60%/);
  assert.match(html, /価格基準 12\/03 15:30/);
  assert.match(html, /価格取得 12\/03 15:55/);
  assert.match(html, /履歴取得 12\/03 08:00/);
  assert.match(html, /遅延価格/);
  assert.match(html, /休場/);
  assert.match(html, /15,000\.00/);
  assert.match(html, /11,500\.00/);
  assert.match(html, /9,000\.00/);
  assert.match(html, /\+15\.00%/);
  assert.match(html, /2 \/ 7/);
});

test("the chart spaces observed closes by date and leaves missing sessions empty", () => {
  assert.ok("items" in detail.history);
  const html = marketDetailHtml({
    ...detail,
    history: {
      status: "ready",
      items: {
        ...detail.history.items,
        points: [
          ...detail.history.items.points.toReversed(),
          { date: "2026-09-05", close: NaN },
          { date: "2026-08-31", close: 400 },
          { date: "2026-09-32", close: 500 },
        ],
      },
    },
  });
  const coordinates = html.match(/<polyline points="([^"]+)"/)?.[1].split(" ");
  assert.equal(coordinates?.length, 3);
  const [first, second, third] = coordinates!.map((point) =>
    Number(point.split(",")[0]),
  );
  assert.equal(first, 0);
  assert.ok(Math.abs((third - second) / (second - first) - 3) < 0.01);
  assert.match(html, /最終取引日 09\/07/);
});

test("missing history or a zero starting close cannot invent a period return", () => {
  assert.ok("items" in detail.history);
  const history = detail.history.items;
  const empty = marketDetailHtml({
    ...detail,
    history: { status: "unavailable" },
  });
  assert.match(empty, /履歴 取得不可/);
  assert.doesNotMatch(empty, /<(?:polyline|circle) /);

  const first = { date: history.from, close: 0 };
  const withPoints = (points: typeof history.points) =>
    marketDetailHtml({
      ...detail,
      history: { status: "ready", items: { ...history, points } },
    });
  const one = withPoints([first]);
  const zero = withPoints([first, history.points[1]]);
  assert.match(one, /<circle /);
  assert.doesNotMatch(one, /<polyline /);
  for (const html of [empty, one, zero]) {
    assert.match(html, /3か月騰落率<\/dt><dd [^>]+>—<\/dd>/);
    assert.doesNotMatch(html, /NaN|Infinity/);
  }
});

test("only displayed fetch timestamps can differ when identical quotes are polled again", () => {
  assert.ok("items" in detail.history);
  const refreshed: MarketDetail = {
    ...detail,
    quoteFetchedAt: detail.quoteFetchedAt! + 60_000,
    history: {
      status: "ready",
      items: {
        ...detail.history.items,
        fetchedAt: detail.history.items.fetchedAt + 60_000,
      },
    },
  };
  assert.notEqual(marketDetailHtml(detail), marketDetailHtml(refreshed));
  const renderedContent = { includeFetchTimes: false };
  assert.equal(
    marketDetailHtml(detail, renderedContent),
    marketDetailHtml(refreshed, renderedContent),
  );
  assert.match(
    marketDetailHtml(refreshed, renderedContent),
    /価格基準 12\/03 15:30/,
  );
});
