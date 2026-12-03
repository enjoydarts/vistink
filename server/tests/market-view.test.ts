import assert from "node:assert/strict";
import { test } from "node:test";
import { marketSession, presentMarket } from "../src/market-view.ts";
import { marketIds, type MarketQuote } from "../src/market.ts";
import type { MarketSnapshot } from "../src/market-refresh.ts";

test("market sessions respect JPX's midday pause and holidays", () => {
  const session = (time: string) => marketSession("nikkei", Date.parse(time));
  assert.equal(session("2026-12-02T02:00Z"), "open");
  assert.equal(session("2026-12-02T03:00Z"), "closed");
  assert.equal(session("2026-12-02T04:00Z"), "open");
  assert.equal(session("2026-12-02T07:00Z"), "closed");
  assert.equal(session("2026-12-31T02:00Z"), "closed");
  assert.equal(session("2027-03-22T02:00Z"), "closed");
  assert.equal(session("2030-12-02T02:00Z"), "unknown");
});

test("US sessions account for Eastern daylight saving, holidays and early closes", () => {
  const session = (time: string) => marketSession("sp500", Date.parse(time));
  assert.equal(session("2026-01-20T14:00Z"), "closed");
  assert.equal(session("2026-01-20T15:00Z"), "open");
  assert.equal(session("2026-06-03T14:00Z"), "open");
  assert.equal(session("2026-07-03T15:00Z"), "closed");
  assert.equal(session("2026-11-27T17:00Z"), "open");
  assert.equal(session("2026-11-27T18:00Z"), "closed");
  assert.equal(
    marketSession("nasdaq", Date.parse("2026-07-03T15:00Z")),
    "closed",
  );
  assert.equal(marketSession("sox", Date.parse("2026-12-02T22:00Z")), "open");
  assert.equal(
    marketSession("vix", Date.parse("2026-12-02T22:00Z")),
    "unknown",
  );
  assert.equal(
    marketSession("usdJpy", Date.parse("2026-12-02T22:00Z")),
    "unknown",
  );
});

test("a successful unchanged holiday quote stays ready, while outage and open-session lag become stale", () => {
  const now = Date.parse("2026-12-31T05:00Z");
  const original: MarketQuote = {
    price: 41_000,
    previousClose: 40_000,
    change: 1000,
    changePercent: 2.5,
    quoteAt: Date.parse("2026-12-30T06:30Z"),
    kind: "delayed",
    marketState: "unknown",
  };
  const absent = {
    status: "unavailable",
    quote: null,
    fetchedAt: null,
    error: "missing",
  } as const;
  const snapshot: MarketSnapshot = {
    refreshedAt: now,
    budget: { day: "2026-12-31", normalUnits: 6, reserveUnits: 0 },
    quotes: {
      ...(Object.fromEntries(marketIds.map((id) => [id, absent])) as Record<
        (typeof marketIds)[number],
        typeof absent
      >),
      nikkei: { quote: original, status: "ready", fetchedAt: now, error: null },
    },
    failure: null,
    usage: null,
  };
  const view = presentMarket(snapshot, now);
  assert.deepEqual(view.nikkei, {
    status: "ready",
    items: { ...original, marketState: "closed" },
  });
  assert.deepEqual(view.vix, { status: "unavailable" });
  assert.equal(
    presentMarket(snapshot, now + 3 * 3_600_000).nikkei.status,
    "stale",
  );
  const nextOpen = Date.parse("2027-01-04T05:00Z");
  assert.equal(
    presentMarket(
      {
        ...snapshot,
        quotes: {
          ...snapshot.quotes,
          nikkei: { ...snapshot.quotes.nikkei, fetchedAt: nextOpen },
        },
      },
      nextOpen,
    ).nikkei.status,
    "stale",
  );
});
