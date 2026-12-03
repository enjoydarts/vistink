import assert from "node:assert/strict";
import { inspect } from "node:util";
import { test } from "node:test";
import { EodhdError, eodhdProvider } from "../src/providers/eodhd.ts";

const token = "dummy&api_token=invalid#fragment";
const timestamp = 1_767_225_600;
const liveQuote = {
  code: "N225.INDX",
  timestamp,
  gmtoffset: 0,
  open: 200,
  high: 210,
  low: 196,
  close: 201,
  volume: 0,
  previousClose: 200,
  change: 1,
  change_p: 0.5,
};

function json(value: unknown) {
  return Response.json(value);
}

test("requests all six symbols in one delayed quote batch", async () => {
  let requests = 0;
  const provider = eodhdProvider(token, async (url, init) => {
    requests++;
    assert.equal(url.origin, "https://eodhd.com");
    assert.equal(url.pathname, "/api/real-time/N225.INDX");
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      api_token: token,
      fmt: "json",
      s: "GSPC.INDX,IXIC.INDX,SOX.INDX,VIX.INDX,USDJPY.FOREX",
    });
    assert.equal(init?.redirect, "manual");
    assert.ok(init?.signal instanceof AbortSignal);
    return json([
      { ...liveQuote, code: "USDJPY.FOREX", close: 151 },
      { ...liveQuote, code: "VIX.INDX", close: 16 },
      { ...liveQuote, code: "SOX.INDX", close: 4000 },
      { ...liveQuote, code: "IXIC.INDX", close: 15000 },
      { ...liveQuote, code: "GSPC.INDX", close: 5700 },
      liveQuote,
    ]);
  });
  const actual = await provider.quotes();
  assert.equal(requests, 1);
  assert.deepEqual(actual.nikkei, {
    price: 201,
    previousClose: 200,
    change: 1,
    changePercent: 0.5,
    quoteAt: 1_767_225_600_000,
    kind: "delayed",
    marketState: "unknown",
  });
  assert.equal(actual.sp500?.price, 5700);
  assert.equal(actual.nasdaq?.price, 15000);
  assert.equal(actual.sox?.price, 4000);
  assert.equal(actual.vix?.price, 16);
  assert.equal(actual.usdJpy?.price, 151);
});

test("normalizes a singleton and derives missing changes from a valid previous close", async () => {
  const actual = await eodhdProvider(token, async () =>
    json({ ...liveQuote, change: null, change_p: "NA" }),
  ).quotes();
  assert.equal(actual.nikkei?.change, 1);
  assert.equal(actual.nikkei?.changePercent, 0.5);
});

test("keeps partial quotes and discards corrupted required fields", async () => {
  const actual = await eodhdProvider(token, async () =>
    json([
      { ...liveQuote, code: "N225.INDX", close: 0 },
      { ...liveQuote, code: "GSPC.INDX", close: null },
      { ...liveQuote, code: "IXIC.INDX", timestamp: 1.5 },
      { ...liveQuote, code: "SOX.INDX", timestamp: Number.MAX_SAFE_INTEGER },
      {
        ...liveQuote,
        code: "SOX.INDX",
        timestamp: Date.parse("2099-01-01") / 1000,
      },
      { ...liveQuote, code: "VIX.INDX", timestamp: null },
      { ...liveQuote, code: "N225.SOMEWHERE" },
      {
        ...liveQuote,
        code: "USDJPY.FOREX",
        previousClose: 0,
        change: null,
        change_p: null,
      },
    ]),
  ).quotes();
  assert.deepEqual(actual, {
    usdJpy: {
      price: 201,
      previousClose: null,
      change: null,
      changePercent: null,
      quoteAt: 1_767_225_600_000,
      kind: "delayed",
      marketState: "unknown",
    },
  });
});

test("keeps the latest valid duplicate when a batch is out of order", async () => {
  const actual = await eodhdProvider(token, async () =>
    json([{ ...liveQuote, timestamp: timestamp + 1, close: 203 }, liveQuote]),
  ).quotes();
  assert.equal(actual.nikkei?.price, 203);
});

test("drops numbers that overflow during JSON parsing", async () => {
  const actual = await eodhdProvider(
    token,
    async () =>
      new Response(
        `[ { "code": "N225.INDX", "timestamp": ${timestamp}, "close": 201, "change_p": 1e9999 },
         { "code": "GSPC.INDX", "timestamp": ${timestamp}, "close": 1e9999 } ]`,
        { headers: { "content-type": "application/json" } },
      ),
  ).quotes();
  assert.equal(actual.nikkei?.changePercent, null);
  assert.equal(actual.sp500, undefined);
});

test("projects only validated usage fields and converts decimal strings", async () => {
  const provider = eodhdProvider(token, async (url) => {
    assert.equal(url.pathname, "/api/user");
    assert.equal(url.searchParams.get("api_token"), token);
    assert.equal(url.searchParams.get("fmt"), "json");
    return json({
      apiRequests: "6",
      apiRequestsDate: "2026-11-30",
      dailyRateLimit: 20,
      extraLimit: "0",
      name: "Example User",
      email: "nobody@example.invalid",
      inviteToken: token,
    });
  });
  assert.deepEqual(await provider.usage(), {
    apiRequests: 6,
    apiRequestsDate: "2026-11-30",
    dailyRateLimit: 20,
    extraLimit: 0,
  });
});

test("rejects invalid usage counts and non-calendar usage dates", async () => {
  const usage = {
    apiRequests: "0",
    apiRequestsDate: "2026-11-30",
    dailyRateLimit: 20,
    extraLimit: "50",
  };
  for (const invalid of [
    { apiRequests: null },
    { apiRequests: " " },
    { extraLimit: "1e4" },
    { extraLimit: -1 },
    { extraLimit: "9007199254740993" },
    { apiRequestsDate: "2026-02-30" },
  ]) {
    await assert.rejects(
      eodhdProvider(token, async () => json({ ...usage, ...invalid })).usage(),
      { kind: "invalid" },
    );
  }
});

test("normalizes exchange catalog symbols without leaking extra fields", async () => {
  const provider = eodhdProvider(token, async (url) => {
    assert.equal(url.pathname, "/api/exchange-symbol-list/INDX");
    assert.equal(url.searchParams.get("fmt"), "json");
    return json([
      {
        Code: " n225 ",
        Name: " Nikkei 225 ",
        Type: "Index",
        Exchange: "INDX",
        extra: token,
      },
      { Code: "VIX.INDX", Name: "Market Volatility", Type: "Index" },
      { Code: "USDJPY.FOREX", Name: "USD/JPY", Type: "Currency" },
      { Code: "SOX", Name: "", Type: "Index" },
      { Code: "IXIC", Name: "Composite", Type: null },
    ]);
  });
  assert.deepEqual(await provider.catalog("INDX"), [
    { code: "N225.INDX", name: "Nikkei 225", type: "Index" },
    { code: "VIX.INDX", name: "Market Volatility", type: "Index" },
  ]);
});

test("uses a local date window and two distinct completed closes for daily fallback", async () => {
  const provider = eodhdProvider(token, async (url) => {
    assert.equal(url.pathname, "/api/eod/GSPC.INDX");
    assert.equal(url.searchParams.get("period"), "d");
    assert.equal(url.searchParams.get("from"), "2026-11-16");
    assert.equal(url.searchParams.get("to"), "2026-11-29");
    return json([
      { date: "2026-11-27", close: 90, adjusted_close: 70 },
      { date: "2026-11-25", close: 100 },
      { date: "2026-11-27", close: 90 },
      { date: "2026-11-30", close: 120 },
      { date: "2026-11-28", close: 0 },
      { date: "2026-11-12", close: 2 },
    ]);
  });
  assert.deepEqual(
    await provider.daily("sp500", Date.parse("2026-12-01T02:00:00Z")),
    {
      price: 90,
      previousClose: 100,
      change: -10,
      changePercent: -10,
      quoteAt: Date.parse("2026-11-27T12:00:00Z"),
      kind: "daily",
      marketState: "unknown",
    },
  );
});

test("requires at least two different trading dates for daily fallback", async () => {
  const provider = eodhdProvider(token, async () =>
    json([
      { date: "2026-11-27", close: 90 },
      { date: "2026-11-27", close: 90 },
    ]),
  );
  assert.equal(
    await provider.daily("sp500", Date.parse("2026-12-01T02:00:00Z")),
    null,
  );
});

test("requests three calendar months, clamps to month end, and sorts valid raw closes", async () => {
  const provider = eodhdProvider(token, async (url) => {
    assert.equal(url.pathname, "/api/eod/GSPC.INDX");
    assert.equal(url.searchParams.get("period"), "d");
    assert.equal(url.searchParams.get("order"), "a");
    assert.equal(url.searchParams.get("from"), "2028-02-29");
    assert.equal(url.searchParams.get("to"), "2028-05-31");
    return json([
      { date: "2028-05-31", close: 103, adjusted_close: 51 },
      { date: "2028-02-29", close: 100 },
      { date: "2028-02-29", close: 100 },
      { date: "2028-02-28", close: 93 },
      { date: "2028-05-30", close: null },
      { date: "2028-04-01", close: 0 },
      { date: "2028-04-31", close: 2 },
      { date: "2028-06-01", close: 104 },
    ]);
  });
  assert.deepEqual(
    await provider.history("sp500", Date.parse("2028-05-31T22:30Z")),
    {
      from: "2028-02-29",
      to: "2028-05-31",
      points: [
        { date: "2028-02-29", close: 100 },
        { date: "2028-05-31", close: 103 },
      ],
    },
  );
});

test("keeps the chart window right edge while excluding unsettled index and FX bars", async () => {
  for (const [id, now] of [
    ["nikkei", "2026-12-03T05:00Z"],
    ["nasdaq", "2026-12-03T22:00Z"],
    ["usdJpy", "2026-12-03T23:00Z"],
  ] as const) {
    const provider = eodhdProvider(token, async (url) => {
      assert.equal(url.searchParams.get("from"), "2026-09-03");
      assert.equal(url.searchParams.get("to"), "2026-12-02");
      return json([
        { date: "2026-12-02", close: 100 },
        { date: "2026-12-03", close: 104 },
      ]);
    });
    assert.deepEqual(await provider.history(id, Date.parse(now)), {
      from: "2026-09-03",
      to: "2026-12-03",
      points: [{ date: "2026-12-02", close: 100 }],
    });
  }
});

test("uses the venue date and permits published US index bars by the 08:00 JST run", async () => {
  const provider = eodhdProvider(token, async (url) => {
    assert.equal(url.searchParams.get("from"), "2026-09-02");
    assert.equal(url.searchParams.get("to"), "2026-12-02");
    return json([{ date: "2026-12-02", close: 100 }]);
  });
  for (const id of ["sp500", "nasdaq", "sox", "vix"] as const) {
    assert.deepEqual(
      await provider.history(id, Date.parse("2026-12-02T23:00Z")),
      {
        from: "2026-09-02",
        to: "2026-12-02",
        points: [{ date: "2026-12-02", close: 100 }],
      },
    );
  }
});

test("turns upstream statuses into safe errors and honors Retry-After seconds", async () => {
  for (const [status, kind] of [
    [302, "invalid"],
    [401, "auth"],
    [402, "balance"],
    [403, "auth"],
    [408, "transient"],
    [429, "rate-limit"],
    [503, "transient"],
  ] as const) {
    await assert.rejects(
      eodhdProvider(
        token,
        async () =>
          new Response(token, {
            status,
            headers: {
              location: `https://example.invalid/${token}`,
              "retry-after": "30",
            },
          }),
      ).quotes(),
      (error: unknown) => {
        assert.ok(error instanceof EodhdError);
        assert.equal(error.status, status);
        assert.equal(error.kind, kind);
        assert.equal(error.retryAfterMs, status === 429 ? 30_000 : null);
        assert.ok(!inspect(error).includes(token));
        return true;
      },
    );
  }
});

test("converts an HTTP-date Retry-After to relative milliseconds", async () => {
  const future = new Date(Date.now() + 60_000).toUTCString();
  await assert.rejects(
    eodhdProvider(
      token,
      async () =>
        new Response(null, { status: 429, headers: { "retry-after": future } }),
    ).quotes(),
    (error: unknown) => {
      assert.ok(error instanceof EodhdError);
      assert.ok(error.retryAfterMs !== null);
      assert.ok(error.retryAfterMs > 55_000 && error.retryAfterMs <= 60_000);
      return true;
    },
  );
});

test("sanitizes a fetch rejection even if it contains the token-bearing URL", async () => {
  await assert.rejects(
    eodhdProvider(token, async (url) => {
      throw new Error(`Failed to fetch ${url}`);
    }).quotes(),
    (error: unknown) => {
      assert.ok(error instanceof EodhdError);
      assert.equal(error.kind, "transient");
      assert.doesNotMatch(inspect(error), /https|api_token|dummy/);
      return true;
    },
  );
});

test("cancels an oversized quote body and rejects invalid JSON safely", async () => {
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start: (controller) => controller.enqueue(new Uint8Array(1024 * 1024)),
    cancel: () => {
      cancelled = true;
    },
  });
  const provider = eodhdProvider(
    token,
    async () =>
      new Response(stream, { headers: { "content-type": "application/json" } }),
  );
  await assert.rejects(provider.quotes(), { kind: "invalid" });
  assert.ok(cancelled);
  await assert.rejects(
    eodhdProvider(
      token,
      async () =>
        new Response(`{ ${token} }`, {
          headers: { "content-type": "application/json" },
        }),
    ).quotes(),
    (error: unknown) => {
      assert.ok(error instanceof EodhdError);
      assert.equal(error.kind, "invalid");
      assert.doesNotMatch(inspect(error), /api_token|dummy/);
      return true;
    },
  );
});
