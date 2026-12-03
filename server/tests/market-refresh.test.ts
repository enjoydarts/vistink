import assert from "node:assert/strict";
import { test } from "node:test";

import { marketIds, type MarketQuote } from "../src/market.ts";
import {
  emptyMarketLedger,
  refreshHistory,
  refreshMarket,
  refreshMarketUsage,
  type MarketHistoryEntry,
  type MarketLedger,
  type MarketRefreshProvider,
  type MarketSnapshot,
} from "../src/market-refresh.ts";

const hour = 3_600_000;
const start = Date.parse("2026-12-03T00:00:00Z");
const identity = "a".repeat(64);

function quote(quoteAt = start, price = 100): MarketQuote {
  return {
    price,
    previousClose: 99,
    change: 1,
    changePercent: 1,
    quoteAt,
    kind: "delayed",
    marketState: "unknown",
  };
}

const full = Object.fromEntries(marketIds.map((id) => [id, quote()]));

function fixture(overrides: Partial<MarketRefreshProvider> = {}) {
  let now = start;
  let state: MarketLedger = emptyMarketLedger();
  const published: MarketSnapshot[] = [];
  const historyWrites: Array<{ id: string; entry: MarketHistoryEntry }> = [];
  const calls: string[] = [];
  const provider: MarketRefreshProvider = {
    async quotes() {
      return full;
    },
    async usage() {
      return {
        apiRequests: 6,
        apiRequestsDate: "2026-12-03",
        dailyRateLimit: 20,
        extraLimit: 12_000,
      };
    },
    ...overrides,
  };
  const services = {
    now: () => now,
    load: () => structuredClone(state),
    save: (ledger) => {
      state = structuredClone(ledger);
    },
    publish: async (_identity, snapshot) => {
      published.push(structuredClone(snapshot));
    },
    publishHistory: async (_identity, entries) => {
      for (const [id, entry] of Object.entries(entries)) {
        if (entry) historyWrites.push({ id, entry: structuredClone(entry) });
      }
    },
    lowBalance: 10_000,
    wait: async () => {},
    provider: {
      quotes: async () => {
        calls.push("quotes");
        return provider.quotes();
      },
      usage: async () => {
        calls.push("usage");
        return provider.usage();
      },
      daily:
        provider.daily &&
        (async (id, time) => {
          calls.push(id);
          return provider.daily!(id, time);
        }),
      history:
        provider.history &&
        (async (id, time) => {
          calls.push("history:" + id);
          return provider.history!(id, time);
        }),
    },
  } satisfies Parameters<typeof refreshMarket>[0];
  const run = (scheduledAt = now, secret = identity) =>
    refreshMarket(services, secret, scheduledAt);
  const runHistory = (scheduledAt = now, secret = identity) =>
    refreshHistory(services, secret, scheduledAt);
  const probeUsage = (secret = identity) =>
    refreshMarketUsage(services, secret);
  return {
    run,
    runHistory,
    probeUsage,
    calls,
    published,
    historyWrites,
    move: (to: number) => {
      now = to;
    },
    state: () => state,
  };
}

test("reserves one hourly batch up front and UTC day renews its budget and usage probe", async () => {
  const h = fixture();
  for (let i = 0; i < 24; ++i) {
    h.move(start + i * hour);
    assert.equal(await h.run(), "updated");
    assert.equal(await h.run(), "skipped");
  }
  assert.equal(h.state().normalUnits, 144);
  assert.equal(h.calls.filter((call) => call === "usage").length, 1);
  h.move(start + 24 * hour);
  assert.equal(await h.run(), "updated");
  assert.equal(h.state().normalUnits, 6);
  assert.equal(h.calls.filter((call) => call === "usage").length, 2);
  assert.equal(h.published.length, 25);
});

const history = {
  from: "2026-09-04",
  to: "2026-12-04",
  points: [{ date: "2026-12-03", close: 125 }],
};

test("independent 23 UTC price and history delivery share the 150-unit normal budget", async () => {
  const h = fixture({
    async history() {
      return history;
    },
  });
  for (let i = 0; i < 23; ++i) {
    h.move(start + i * hour);
    assert.equal(await h.run(), "updated");
  }
  h.move(start + 23 * hour);
  const [counts, charts, repeat] = await Promise.all([
    h.run(),
    h.runHistory(),
    h.runHistory(),
  ]);
  assert.deepEqual([counts, charts, repeat], ["updated", "updated", "skipped"]);
  assert.equal(h.historyWrites.length, 6);
  assert.equal(h.state().normalUnits, 150);
  assert.equal(h.state().reserveUnits, 0);
  h.move(start + 24 * hour);
  assert.equal(await h.run(), "updated");
  assert.equal(await h.runHistory(), "skipped");
  assert.equal(h.state().normalUnits, 6);
});

test("history retry uses one reserve unit and leaves interrupted or older series stale", async () => {
  let alive = true;
  let vixTried = false;
  const h = fixture({
    async history(symbol) {
      if (!alive) {
        if (symbol === "vix")
          return { ...history, points: [{ date: "2026-12-02", close: 20 }] };
        if (symbol === "sp500") return { ...history, points: [] };
        return history;
      }
      if (symbol === "vix" && !vixTried) {
        vixTried = true;
        throw { kind: "transient" };
      }
      return history;
    },
  });
  h.move(start + 23 * hour);
  await h.runHistory();
  assert.equal(h.state().reserveUnits, 1);
  assert.equal(h.calls.filter((call) => call === "history:vix").length, 2);
  alive = false;
  h.move(start + 47 * hour);
  await h.runHistory();
  assert.equal(
    h.historyWrites.findLast(({ id }) => id === "vix")?.entry.error,
    "older",
  );
  assert.equal(
    h.historyWrites.findLast(({ id }) => id === "sp500")?.entry.status,
    "stale",
  );
  assert.equal(
    h.historyWrites.findLast(({ id }) => id === "vix")?.entry.history?.points[0]
      .close,
    125,
  );
});

test("history 429 pauses the remainder and holds future price work without another charge", async () => {
  const h = fixture({
    async history() {
      throw { kind: "rate-limit", retryAfterMs: 90 * 60_000 };
    },
  });
  h.move(start + 23 * hour);
  await h.runHistory();
  assert.equal(h.state().normalUnits, 1);
  assert.deepEqual(h.calls, ["history:nikkei"]);
  h.move(start + 24 * hour);
  assert.equal(await h.run(), "skipped");
  h.move(start + 25 * hour);
  assert.equal(await h.run(), "updated");
  assert.deepEqual(h.calls, ["history:nikkei", "quotes", "usage"]);
});

test("a history symbol denied by 403 retains its last series and stops consuming units until credential rotation", async () => {
  let denied = false;
  const h = fixture({
    async history(symbol) {
      if (denied && symbol === "sp500") throw { kind: "auth", status: 403 };
      return history;
    },
  });
  h.move(start + 23 * hour);
  await h.runHistory();

  denied = true;
  h.move(start + 47 * hour);
  assert.equal(await h.runHistory(), "updated");
  assert.deepEqual(
    h.historyWrites.findLast(({ id }) => id === "sp500")?.entry,
    {
      history,
      fetchedAt: start + 23 * hour,
      lastTradingDate: "2026-12-03",
      status: "stale",
      error: "auth",
    },
  );
  assert.equal(
    h.historyWrites.findLast(({ id }) => id === "vix")?.entry.status,
    "ready",
  );

  h.move(start + 48 * hour);
  assert.equal(await h.run(), "updated");
  h.move(start + 71 * hour);
  assert.equal(await h.runHistory(), "updated");
  assert.equal(h.state().normalUnits, 11);
  assert.equal(h.calls.filter((call) => call === "history:sp500").length, 2);
  assert.equal(
    h.historyWrites.findLast(({ id }) => id === "sp500")?.entry.error,
    "auth",
  );

  denied = false;
  h.move(start + 95 * hour);
  assert.equal(
    await h.runHistory(start + 95 * hour, "b".repeat(64)),
    "updated",
  );
  assert.equal(h.calls.filter((call) => call === "history:sp500").length, 3);
  assert.equal(
    h.historyWrites.findLast(({ id }) => id === "sp500")?.entry.status,
    "ready",
  );
});

test("a quote capability denied by 403 does not block daily history or manual usage", async () => {
  const h = fixture({
    async quotes() {
      throw { kind: "auth", status: 403 };
    },
    async history() {
      return history;
    },
  });
  assert.equal(await h.run(), "updated");
  assert.equal(h.published[0].failure, "auth");
  h.move(start + hour);
  assert.equal(await h.run(), "skipped");
  assert.equal(h.state().normalUnits, 6);
  h.move(start + 23 * hour);
  assert.equal(await h.runHistory(), "updated");
  assert.equal(h.historyWrites.length, 6);
  h.move(start + 23 * hour + 30 * 60_000);
  assert.equal(await h.probeUsage(), "updated");
  assert.equal(h.state().normalUnits, 12);
  assert.equal(h.calls.filter((call) => call === "quotes").length, 1);
  assert.equal(h.calls.filter((call) => call === "usage").length, 1);
});

test("a history 401 is account-wide and blocks future quote charges", async () => {
  const h = fixture({
    async history() {
      throw { kind: "auth", status: 401 };
    },
  });
  h.move(start + 23 * hour);
  assert.equal(await h.runHistory(), "updated");
  h.move(start + 24 * hour);
  assert.equal(await h.run(), "skipped");
  assert.deepEqual(h.calls, ["history:nikkei"]);
});

test("daily fallback 403 blocks only that fallback symbol", async () => {
  const h = fixture({
    async quotes() {
      return { nikkei: quote() };
    },
    async daily(id) {
      if (id === "sp500") throw { kind: "auth", status: 403 };
      return { ...quote(start - hour), kind: "daily" };
    },
  });
  await h.run();
  assert.equal(h.published[0].quotes.sp500.error, "auth");
  assert.equal(h.published[0].quotes.vix.status, "ready");
  assert.equal(h.state().reserveUnits, 5);

  h.move(start + 24 * hour);
  assert.equal(await h.run(), "updated");
  assert.equal(h.published[1].quotes.sp500.error, "auth");
  assert.equal(h.state().reserveUnits, 4);
  assert.equal(h.calls.filter((call) => call === "sp500").length, 1);
  assert.equal(h.calls.filter((call) => call === "vix").length, 2);
});

test("usage 403 preserves quotes and disables later automatic and manual usage requests", async () => {
  const h = fixture({
    async usage() {
      throw { kind: "auth", status: 403 };
    },
  });
  await h.run();
  assert.equal(h.published[0].usage?.failure, "auth");
  h.move(start + 24 * hour);
  assert.equal(await h.run(), "updated");
  assert.equal(await h.probeUsage(), "failed");
  assert.equal(h.published[1].quotes.nikkei.status, "ready");
  assert.equal(h.published[1].usage?.failure, "auth");
  assert.deepEqual(h.calls, ["quotes", "usage", "quotes"]);
});

test("history retries share the 12 units already reserved by hourly retries", async () => {
  const h = fixture({
    async quotes() {
      throw { kind: "transient" };
    },
    async history() {
      throw { kind: "transient" };
    },
  });
  await h.run();
  h.move(start + hour);
  await h.run();
  h.move(start + 23 * hour);
  await h.runHistory();
  assert.equal(h.state().reserveUnits, 12);
  assert.equal(h.calls.filter((call) => call.startsWith("history:")).length, 6);
  assert.equal(h.state().normalUnits, 18);
});

test("manual usage can update account status without changing quotes or charging the budget", async () => {
  const h = fixture();
  await h.run();
  h.move(start + 59_999);
  assert.equal(await h.probeUsage(), "recent");
  h.move(start + 60_000);
  const [a, b] = await Promise.all([h.probeUsage(), h.probeUsage()]);
  assert.deepEqual([a, b], ["updated", "busy"]);
  assert.deepEqual(h.calls, ["quotes", "usage", "usage"]);
  assert.equal(h.state().normalUnits, 6);
  assert.equal(h.published.length, 1);
  assert.equal(h.state().snapshot?.usage?.observedAt, start + 60_000);
  assert.equal(h.state().snapshot?.refreshedAt, h.published[0].refreshedAt);
  assert.deepEqual(h.published[0].quotes, h.state().snapshot?.quotes);
});

test("a failed manual usage lookup retains the last account observation", async () => {
  let failing = false;
  const h = fixture({
    async usage() {
      if (failing) throw { kind: "transient" };
      return {
        apiRequests: 20,
        apiRequestsDate: "2026-12-03",
        dailyRateLimit: 20,
        extraLimit: 12_000,
      };
    },
  });
  await h.run();
  failing = true;
  h.move(start + 60_000);
  assert.equal(await h.probeUsage(), "failed");
  assert.equal(h.state().snapshot?.usage?.observedAt, start);
  assert.equal(h.state().snapshot?.usage?.data?.extraLimit, 12_000);
  assert.equal(h.state().snapshot?.usage?.failure, "transient");
});

test("rejects old scheduled events, overlapping starts, and completion after its deadline", async () => {
  let resolve!: (values: typeof full) => void;
  const h = fixture({
    quotes: () =>
      new Promise((finish) => {
        resolve = finish;
      }),
  });
  const pending = h.run();
  assert.equal(await h.run(), "skipped");
  assert.deepEqual(h.calls, ["quotes"]);
  h.move(start + 16 * 60_000);
  assert.equal(await h.run(start), "skipped");
  resolve(full);
  assert.equal(await pending, "skipped");
  assert.equal(h.published.length, 0);
  assert.equal(h.state().normalUnits, 6);
});

test("halts on auth errors until credential rotation and retains the global slot across rotation", async () => {
  const h = fixture({
    quotes: async () => {
      throw { kind: "auth" };
    },
  });
  assert.equal(await h.run(), "updated");
  assert.equal(h.published[0].failure, "auth");
  assert.equal(await h.run(start, "b".repeat(64)), "skipped");
  h.move(start + hour);
  assert.equal(await h.run(), "skipped");
  assert.equal(await h.run(start + hour, "b".repeat(64)), "updated");
  assert.deepEqual(h.calls, ["quotes", "quotes"]);
});

test("402 pauses through UTC midnight; 429 honors a finite wait without same-run retry", async () => {
  const balance = fixture({
    quotes: async () => {
      throw { kind: "balance" };
    },
  });
  await balance.run();
  balance.move(start + 23 * hour);
  assert.equal(await balance.run(), "skipped");
  assert.equal(await balance.run(start + 23 * hour, "b".repeat(64)), "skipped");
  balance.move(start + 24 * hour);
  assert.equal(await balance.run(), "updated");
  assert.deepEqual(balance.calls, ["quotes", "quotes"]);

  const limited = fixture({
    quotes: async () => {
      throw { kind: "rate-limit", retryAfterMs: 90 * 60_000 };
    },
  });
  await limited.run();
  limited.move(start + hour);
  assert.equal(await limited.run(), "skipped");
  limited.move(start + 2 * hour);
  assert.equal(await limited.run(), "updated");
  assert.deepEqual(limited.calls, ["quotes", "quotes"]);
});

test("429 honors a Retry-After greater than 24 hours without blocking the Cron invocation", async () => {
  const h = fixture({
    async quotes() {
      throw { kind: "rate-limit", retryAfterMs: 36 * hour };
    },
  });
  assert.equal(await h.run(), "updated");
  assert.deepEqual(h.calls, ["quotes"]);
  h.move(start + 25 * hour);
  assert.equal(await h.run(), "skipped");
  h.move(start + 36 * hour);
  assert.equal(await h.run(), "updated");
  assert.deepEqual(h.calls, ["quotes", "quotes"]);
});

test("allows one per-hour transient retry and two total six-unit retries per UTC day", async () => {
  const h = fixture({
    quotes: async () => {
      throw { kind: "transient" };
    },
  });
  for (let i = 0; i < 3; ++i) {
    h.move(start + i * hour);
    await h.run();
  }
  assert.deepEqual(
    h.calls,
    Array.from({ length: 5 }, () => "quotes"),
  );
  assert.equal(h.state().reserveUnits, 12);
  assert.equal(h.state().normalUnits, 18);
});

test("preserves last known quotes for missing and older data, while unchanged quote times stay ready", async () => {
  const batches = [
    { ...full },
    {
      nikkei: quote(start, 100),
      sp500: quote(start - hour, 101),
      usdJpy: quote(start + hour, 102),
    },
  ];
  const h = fixture({
    async quotes() {
      return batches.shift() ?? {};
    },
  });
  await h.run();
  h.move(start + hour);
  await h.run();
  const { quotes } = h.published[1];
  assert.equal(quotes.nikkei.status, "ready");
  assert.equal(quotes.nikkei.fetchedAt, start + hour);
  assert.equal(quotes.sp500.status, "stale");
  assert.equal(quotes.sp500.error, "older");
  assert.equal(quotes.sp500.quote?.price, 100);
  assert.equal(quotes.sox.status, "stale");
  assert.equal(quotes.sox.error, "missing");
  assert.equal(quotes.usdJpy.quote?.price, 102);
});

test("optional daily calls share the reserve and are not repeated per symbol on the same UTC day", async () => {
  const h = fixture({
    async quotes() {
      return { nikkei: quote() };
    },
    async daily() {
      return { ...quote(start - hour), kind: "daily" };
    },
  });
  await h.run();
  assert.equal(h.state().reserveUnits, 5);
  assert.equal(h.published[0].quotes.sox.quote?.kind, "daily");
  h.move(start + hour);
  await h.run();
  assert.equal(h.state().reserveUnits, 5);
  assert.equal(h.calls.filter((call) => call === "sox").length, 1);
  assert.equal(h.published[1].quotes.sox.status, "ready");
});

test("daily fallback cannot overwrite a same-session intraday quote with a noon date anchor", async () => {
  const batches = [{ nikkei: quote(start + 1_000) }, {}];
  const h = fixture({
    async quotes() {
      return batches.shift() ?? {};
    },
    async daily(id) {
      return id === "nikkei"
        ? { ...quote(start + 12 * hour, 125), kind: "daily" }
        : null;
    },
  });
  await h.run();
  h.move(start + hour);
  await h.run();
  assert.equal(h.published[1].quotes.nikkei.quote?.kind, "delayed");
  assert.equal(h.published[1].quotes.nikkei.quote?.price, 100);
});

test("uses returned usage dates to distinguish stale reports, low balance, and reported outside use", async () => {
  const reports = [
    {
      apiRequests: 20,
      apiRequestsDate: "2026-12-03",
      dailyRateLimit: "20",
      extraLimit: "9900",
    },
    {
      apiRequests: 21,
      apiRequestsDate: "2026-12-03",
      dailyRateLimit: "20",
      extraLimit: "9800",
    },
  ];
  const h = fixture({
    async usage() {
      const report = reports.shift()!;
      return {
        ...report,
        dailyRateLimit: Number(report.dailyRateLimit),
        extraLimit: Number(report.extraLimit),
      };
    },
  });
  await h.run();
  assert.deepEqual(h.published[0].usage?.warnings, [
    "low-balance",
    "shared-usage",
  ]);
  h.move(start + 24 * hour);
  await h.run();
  assert.deepEqual(h.published[1].usage?.warnings, [
    "stale-day",
    "low-balance",
  ]);
});
