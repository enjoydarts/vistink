import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { verifyEodhd } from "../scripts/verify-eodhd.ts";
import type { MarketQuote } from "../src/market.ts";
import { EodhdError } from "../src/providers/eodhd.ts";

const checkTime = Date.parse("2026-12-03T10:00:00Z");
const usage = {
  apiRequests: 10,
  apiRequestsDate: "2026-12-03",
  dailyRateLimit: 20,
  extraLimit: 5000,
};
const quote: MarketQuote = {
  price: 201,
  previousClose: 200,
  change: 1,
  changePercent: 0.5,
  quoteAt: checkTime,
  kind: "delayed",
  marketState: "unknown",
};

async function cacheDirectory(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "vistink-eodhd-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test("discovers both catalogs before the usage observations and returns only a sanitized summary", async (t) => {
  const directory = await cacheDirectory(t);
  const calls: string[] = [];
  const nikkei = { code: "N225.INDX", name: "Nikkei 225", type: "Index" };
  const verified = await verifyEodhd(
    {
      async catalog(exchange) {
        calls.push(exchange);
        return exchange === "INDX"
          ? [
              { ...nikkei, price: 123123 },
              {
                code: "NOT-REQUESTED.INDX",
                name: "Another instrument",
                type: "Index",
              },
            ]
          : [
              {
                code: "USDJPY.FOREX",
                name: "US Dollar / Yen",
                type: "Currency",
              },
            ];
      },
      async usage() {
        calls.push("usage");
        return { ...usage, apiRequests: calls.includes("quotes") ? 17 : 10 };
      },
      async quotes() {
        calls.push("quotes");
        return { nikkei: quote, usdJpy: { ...quote, previousClose: null } };
      },
    },
    directory,
    () => checkTime,
  );
  assert.deepEqual(calls, ["INDX", "FOREX", "usage", "quotes", "usage"]);
  assert.equal(verified.observedAccountUnitDifference, 7);
  assert.deepEqual(verified.symbols.nikkei, {
    catalogued: true,
    priceAvailable: true,
    previousCloseAvailable: true,
    catalogError: null,
    quoteError: null,
  });
  assert.equal(verified.symbols.usdJpy.previousCloseAvailable, false);
  assert.equal(verified.symbols.sox.priceAvailable, false);
  assert.doesNotMatch(
    JSON.stringify(verified),
    /Nikkei 225|Another instrument|123123|5000|"price":|"extraLimit":/,
  );
  const indexCache = join(directory, "INDX.json");
  assert.deepEqual(JSON.parse(await readFile(indexCache, "utf8")), [nikkei]);
  assert.equal((await stat(indexCache)).mode & 0o777, 0o600);

  const recheck = await verifyEodhd(
    {
      async catalog() {
        throw new Error("must only use cached catalog");
      },
      async usage() {
        return usage;
      },
      async quotes() {
        return {};
      },
    },
    directory,
    () => checkTime,
  );
  assert.equal(recheck.symbols.nikkei.catalogued, true);
  assert.equal(recheck.symbols.usdJpy.catalogued, true);
});

test("suppresses the observed unit difference across UTC midnight", async (t) => {
  let now = Date.parse("2026-12-03T23:59:59Z");
  const report = await verifyEodhd(
    {
      async catalog() {
        return [];
      },
      async usage() {
        return {
          ...usage,
          apiRequests: now < Date.parse("2026-12-04") ? 14 : 20,
          apiRequestsDate: new Date(now).toISOString().slice(0, 10),
        };
      },
      async quotes() {
        now += 2000;
        return {};
      },
    },
    await cacheDirectory(t),
    () => now,
  );
  assert.equal(report.observedAccountUnitDifference, null);
});

test("emits only sanitized provider failures and suppresses outdated usage differences", async (t) => {
  const report = await verifyEodhd(
    {
      async catalog() {
        throw new EodhdError("auth", 403);
      },
      async usage() {
        return { ...usage, apiRequestsDate: "2026-12-02" };
      },
      async quotes() {
        throw new Error("sensitive upstream request details");
      },
    },
    await cacheDirectory(t),
    () => checkTime,
  );
  assert.equal(report.observedAccountUnitDifference, null);
  assert.equal(report.symbols.nikkei.catalogError, "auth");
  assert.equal(report.symbols.nikkei.quoteError, "local");
  assert.doesNotMatch(JSON.stringify(report), /sensitive|upstream request/);
});

test("the CLI requires the explicit live verification argument even with a token", () => {
  const entry = fileURLToPath(
    new URL("../scripts/verify-eodhd.ts", import.meta.url),
  );
  const result = spawnSync(process.execPath, [entry], {
    encoding: "utf8",
    env: { ...process.env, EODHD_API_TOKEN: "invalid-test-token" },
  });
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /--verify-live/);
  assert.doesNotMatch(result.stderr, /invalid-test-token/);
});

test("measures history separately only with explicit history verification", async (t) => {
  let units = 10;
  let histories = 0;
  const provider = {
    async catalog() {
      return [];
    },
    async usage() {
      return { ...usage, apiRequests: units };
    },
    async quotes() {
      units += 6;
      return {};
    },
    async history() {
      units++;
      histories++;
      return {
        from: "2026-09-03",
        to: "2026-12-03",
        points: [{ date: "2026-12-02", close: 12345 }],
      };
    },
  };
  const directory = await cacheDirectory(t);
  const pricesOnly = await verifyEodhd(provider, directory, () => checkTime);
  assert.equal(histories, 0);
  assert.equal(pricesOnly.history, null);
  const withHistory = await verifyEodhd(
    provider,
    directory,
    () => checkTime,
    true,
  );
  assert.equal(histories, 6);
  assert.equal(withHistory.observedAccountUnitDifference, 6);
  assert.equal(withHistory.history?.observedAccountUnitDifference, 6);
  assert.equal(withHistory.history?.symbols.nikkei.available, true);
  assert.doesNotMatch(JSON.stringify(withHistory.history), /12345|2026-12-02/);
});
