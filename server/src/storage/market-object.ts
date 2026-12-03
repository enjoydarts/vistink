import { DurableObject } from "cloudflare:workers";

import {
  emptyMarketLedger,
  marketCredentialIdentity,
  marketHistoryKey,
  marketSnapshotKey,
  refreshHistory,
  refreshMarket,
  refreshMarketUsage,
  type MarketHistoryEntry,
  type MarketLedger,
  type MarketSnapshot,
  type MarketUsageOutcome,
  type MarketUsageSummary,
} from "../market-refresh.ts";
import { marketIds, type MarketId } from "../market.ts";
import { eodhdProvider } from "../providers/eodhd.ts";

type MarketEnv = VistinkWorkerEnv & {
  EODHD_API_TOKEN?: string;
  VISTINK_EODHD?: string;
  VISTINK_EODHD_DAILY?: string;
  VISTINK_EODHD_HISTORY?: string;
  VISTINK_EODHD_LOW_BALANCE?: string;
};

const marketTtlSeconds = 7 * 86_400;
const minimumWriteGap = 1_100;
const pendingQuotes = "pending-market-quotes";
const pendingHistory = "pending-market-history";
const wait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export class MarketObject extends DurableObject<MarketEnv> {
  private publishing = false;
  private publishingHistory = false;
  private lastPublicationAt: number | null = null;
  private lastHistoryPublicationAt: number | null = null;

  private load() {
    return {
      ...emptyMarketLedger(),
      ...this.ctx.storage.kv.get<MarketLedger>("market-ledger"),
    };
  }

  private async publish(identity: string, snapshot: MarketSnapshot) {
    this.publishing = true;
    try {
      this.ctx.storage.kv.put(pendingQuotes, identity);
      await this.ctx.storage.sync();
      if (this.lastPublicationAt !== null) {
        const remaining = this.lastPublicationAt + minimumWriteGap - Date.now();
        if (remaining > 0) await wait(remaining);
      }
      this.lastPublicationAt = Date.now();
      await this.env.VISTINK_KV.put(
        marketSnapshotKey(identity),
        JSON.stringify(snapshot),
        { expirationTtl: marketTtlSeconds },
      );
      this.ctx.storage.kv.delete(pendingQuotes);
    } catch {
      throw new Error("Market quote publication failed");
    } finally {
      this.publishing = false;
    }
  }

  private async publishHistory(
    identity: string,
    histories: Partial<Record<MarketId, MarketHistoryEntry>>,
  ) {
    this.publishingHistory = true;
    try {
      this.ctx.storage.kv.put(pendingHistory, identity);
      await this.ctx.storage.sync();
      if (this.lastHistoryPublicationAt !== null) {
        const remaining =
          this.lastHistoryPublicationAt + minimumWriteGap - Date.now();
        if (remaining > 0) await wait(remaining);
      }
      this.lastHistoryPublicationAt = Date.now();
      const results = await Promise.allSettled(
        marketIds.map(async (id) => {
          const entry = histories[id];
          if (entry)
            await this.env.VISTINK_KV.put(
              marketHistoryKey(identity, id),
              JSON.stringify(entry),
              { expirationTtl: marketTtlSeconds },
            );
        }),
      );
      if (results.some((result) => result.status === "rejected"))
        throw new Error("Market history publication failed");
      this.ctx.storage.kv.delete(pendingHistory);
    } finally {
      this.publishingHistory = false;
    }
  }

  private async retryPublication(
    identity: string,
    key: typeof pendingQuotes | typeof pendingHistory,
  ) {
    if (this.ctx.storage.kv.get<string>(key) !== identity) return;
    const state = this.load();
    if (state.identity !== identity) return;
    if (key === pendingQuotes && state.snapshot && !this.publishing)
      await this.publish(identity, state.snapshot);
    if (key === pendingHistory && !this.publishingHistory)
      await this.publishHistory(identity, state.histories);
  }

  private async services() {
    const token = this.env.EODHD_API_TOKEN?.trim();
    if (
      !token ||
      this.env.VISTINK_DATA_MODE !== "live" ||
      this.env.VISTINK_EODHD !== "enabled"
    )
      return null;

    // Storage decisions are made synchronously against one SQLite row. Wait
    // for that reservation to be durable before sending any external request.
    const provider = eodhdProvider(token, async (url, init) => {
      await this.ctx.storage.sync();
      return fetch(url, init);
    });
    const rawThreshold = this.env.VISTINK_EODHD_LOW_BALANCE?.trim() ?? "";
    const threshold = /^\d+$/.test(rawThreshold) ? Number(rawThreshold) : NaN;
    return {
      identity: await marketCredentialIdentity(token),
      services: {
        now: Date.now,
        load: () => this.load(),
        save: (state: MarketLedger) =>
          this.ctx.storage.kv.put("market-ledger", state),
        publish: (identity: string, snapshot: MarketSnapshot) =>
          this.publish(identity, snapshot),
        publishHistory: (
          identity: string,
          histories: Partial<Record<MarketId, MarketHistoryEntry>>,
        ) => this.publishHistory(identity, histories),
        reportUsage: (status: NonNullable<MarketSnapshot["usage"]>) =>
          console.warn(
            JSON.stringify({
              event: "market_usage",
              failure: status.failure,
              warnings: status.warnings,
            }),
          ),
        lowBalance: Number.isSafeInteger(threshold) ? threshold : 10_000,
        wait,
        provider: {
          quotes: provider.quotes,
          usage: provider.usage,
          daily:
            this.env.VISTINK_EODHD_DAILY === "enabled"
              ? provider.daily
              : undefined,
          history:
            this.env.VISTINK_EODHD_HISTORY === "enabled"
              ? provider.history
              : undefined,
        },
      },
    };
  }

  async refresh(scheduledAt: number): Promise<"updated" | "skipped"> {
    const setup = await this.services();
    if (setup) await this.retryPublication(setup.identity, pendingQuotes);
    return setup && !this.publishing
      ? refreshMarket(setup.services, setup.identity, scheduledAt)
      : "skipped";
  }

  async refreshUsage(): Promise<MarketUsageOutcome> {
    const setup = await this.services();
    if (!setup) return "failed";
    if (this.publishing) return "busy";
    return refreshMarketUsage(setup.services, setup.identity);
  }

  async refreshHistory(scheduledAt: number): Promise<"updated" | "skipped"> {
    const setup = await this.services();
    if (setup) await this.retryPublication(setup.identity, pendingHistory);
    return setup && !this.publishingHistory
      ? refreshHistory(setup.services, setup.identity, scheduledAt)
      : "skipped";
  }

  async readUsageSummary(): Promise<MarketUsageSummary | null> {
    const token = this.env.EODHD_API_TOKEN?.trim();
    if (!token) return null;
    const identity = await marketCredentialIdentity(token);
    const state = this.load();
    return state.identity === identity && state.budgetDay
      ? {
          budget: {
            day: state.budgetDay,
            normalUnits: state.normalUnits,
            reserveUnits: state.reserveUnits,
          },
          usage: state.snapshot?.usage ?? null,
        }
      : null;
  }
}
