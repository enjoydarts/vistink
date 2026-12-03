import {
  marketCredentialIdentity,
  marketHistoryKey,
  marketSnapshotKey,
  type MarketHistoryEntry,
  type MarketSnapshot,
  type MarketUsageSummary,
} from "../../src/market-refresh.ts";
import { marketIds, marketInstruments } from "../../src/market.ts";
import { MarketObject as ProductionMarketObject } from "../../src/storage/market-object.ts";
import worker from "../../src/worker.ts";
export { HomeObject } from "../../src/storage/home-object.ts";

const scheduledTime = Date.parse("2026-12-03T23:00:00Z");
const testToken = "vistink-smoke-token-invalid";
const hourCron = "0 * * * *";
const historyCron = "0 23 * * *";
const quoteTimestamp = scheduledTime / 1000 - 900;
const symbols = marketIds.map((id) => marketInstruments[id].symbol);
const expectedQuotePath = "/api/real-time/" + symbols[0];

// This entry point is used only by a temporary local Wrangler configuration.
// No test request is allowed to leave the process.
globalThis.fetch = async () => {
  throw new Error("Outbound network disabled in market smoke test");
};

type WorkerEnv = Parameters<typeof worker.fetch>[1];

export class MarketObject extends ProductionMarketObject {
  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
    Date.now = () => scheduledTime;

    globalThis.fetch = async (input) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (
        url.origin !== "https://eodhd.com" ||
        url.searchParams.get("api_token") !== testToken ||
        url.searchParams.get("fmt") !== "json"
      ) {
        throw new Error("Unexpected request in market smoke test");
      }

      const path = url.pathname;
      const counts =
        ctx.storage.kv.get<Record<string, number>>("fixture-requests") ?? {};
      counts[path] = (counts[path] ?? 0) + 1;
      ctx.storage.kv.put("fixture-requests", counts);

      if (
        path === expectedQuotePath &&
        url.searchParams.get("s") === symbols.slice(1).join(",")
      ) {
        return Response.json(
          symbols.map((code, index) => ({
            code,
            close: 200 + index,
            previousClose: 199 + index,
            change: 1,
            timestamp: quoteTimestamp,
          })),
        );
      }
      if (path === "/api/user") {
        return Response.json({
          apiRequests: "6",
          apiRequestsDate: "2026-12-03",
          dailyRateLimit: "20",
          extraLimit: "100000",
          token: "not-a-response-field",
        });
      }
      if (
        symbols.some((symbol) => path === "/api/eod/" + symbol) &&
        url.searchParams.get("period") === "d" &&
        url.searchParams.get("order") === "a"
      ) {
        return Response.json([
          { date: "2026-11-02", close: 180 },
          { date: "2026-11-03", close: 181 },
        ]);
      }
      return Response.json(
        { error: "Unexpected fixture request" },
        { status: 422 },
      );
    };
  }

  requestCounts() {
    return (
      this.ctx.storage.kv.get<Record<string, number>>("fixture-requests") ?? {}
    );
  }

  async markPublicationPending() {
    const identity = await marketCredentialIdentity(testToken);
    this.ctx.storage.kv.put("pending-market-quotes", identity);
    this.ctx.storage.kv.put("pending-market-history", identity);
    await Promise.all([
      this.env.VISTINK_KV.delete(marketSnapshotKey(identity)),
      this.env.VISTINK_KV.delete(marketHistoryKey(identity, "nikkei")),
    ]);
  }
}

type TestEnv = WorkerEnv & {
  VISTINK_MARKET: DurableObjectNamespace<MarketObject>;
};

export default {
  async fetch(request: Request, env: TestEnv) {
    const url = new URL(request.url);
    if (request.method !== "POST" || url.pathname !== "/__test/market-crons") {
      return worker.fetch(request, env);
    }

    const object = env.VISTINK_MARKET.getByName("market");
    if (url.searchParams.has("retry_publication"))
      await object.markPublicationPending();
    const event = (cron: string): ScheduledController => ({
      cron,
      scheduledTime,
      noRetry() {},
    });
    await Promise.all([
      worker.scheduled(event(hourCron), env),
      worker.scheduled(event(historyCron), env),
      worker.scheduled(event(hourCron), env),
      worker.scheduled(event(historyCron), env),
    ]);

    const identity = await marketCredentialIdentity(testToken);
    const unconfiguredIdentity = await marketCredentialIdentity(
      "unconfigured-fixture",
    );
    const [counts, snapshot, marketPrivate, historyPrivate, budget] =
      await Promise.all([
        object.requestCounts(),
        env.VISTINK_KV.get<MarketSnapshot>(marketSnapshotKey(identity), "json"),
        env.VISTINK_KV.get(marketSnapshotKey(unconfiguredIdentity)),
        env.VISTINK_KV.get(marketHistoryKey(unconfiguredIdentity, "nikkei")),
        object
          .readUsageSummary()
          .then(
            (summary: MarketUsageSummary | null) => summary?.budget ?? null,
          ),
      ]);
    const histories = await Promise.all(
      marketIds.map(async (id) => ({
        symbol: marketInstruments[id].symbol,
        cached: await env.VISTINK_KV.get<MarketHistoryEntry>(
          marketHistoryKey(identity, id),
          "json",
        ),
      })),
    );
    return Response.json({
      counts,
      budget,
      prices: marketIds.map((id) => snapshot?.quotes[id].quote?.price ?? null),
      quoteTime: snapshot?.quotes.nikkei.quote?.quoteAt ?? null,
      hasExpectedUsage: snapshot?.usage?.data?.extraLimit === 100_000,
      separated: marketPrivate === null && historyPrivate === null,
      histories: histories.map(({ symbol, cached }) => ({
        symbol,
        status: cached?.status ?? null,
        lastTradingDate: cached?.lastTradingDate ?? null,
        closes: cached?.history?.points.map(({ close }) => close) ?? [],
      })),
    });
  },
};
