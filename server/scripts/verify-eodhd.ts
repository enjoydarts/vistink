import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { marketIds, marketInstruments } from "../src/market.ts";
import {
  EodhdError,
  eodhdProvider,
  type MarketCatalogEntry,
  type MarketProvider,
  type MarketUsage,
} from "../src/providers/eodhd.ts";
import { isObject } from "../src/providers/json.ts";

type Exchange = Parameters<MarketProvider["catalog"]>[0];
type VerificationProvider = Pick<
  MarketProvider,
  "catalog" | "quotes" | "usage"
> &
  Partial<Pick<MarketProvider, "history">>;
type ProbeError = EodhdError["kind"] | "local";
type Probe<T> = {
  value: T | null;
  error: ProbeError | null;
  elapsedMs: number;
};

const cacheAgeMs = 86_400_000;
const maxCatalogCacheBytes = 8192;

function filterCatalog(
  raw: unknown[],
  exchange: Exchange,
): MarketCatalogEntry[] {
  const codes = new Set<string>(
    marketIds
      .map((id) => marketInstruments[id].symbol)
      .filter((symbol) => symbol.endsWith(`.${exchange}`)),
  );
  const entries = new Map<string, MarketCatalogEntry>();
  for (const candidate of raw) {
    if (!isObject(candidate)) continue;
    const { code, name, type } = candidate;
    if (
      typeof code === "string" &&
      codes.has(code) &&
      typeof name === "string" &&
      typeof type === "string"
    ) {
      entries.set(code, { code, name, type });
    }
  }
  return [...entries.values()];
}

async function readCatalog(path: string, exchange: Exchange) {
  try {
    const file = await lstat(path);
    const age = Date.now() - file.mtimeMs;
    if (
      !file.isFile() ||
      file.mode & 0o077 ||
      file.size > maxCatalogCacheBytes ||
      age < 0 ||
      age >= cacheAgeMs
    ) {
      return null;
    }
    const raw: unknown = JSON.parse(await readFile(path, "utf8"));
    return Array.isArray(raw) ? filterCatalog(raw, exchange) : null;
  } catch {
    return null;
  }
}

async function writeCatalog(path: string, entries: MarketCatalogEntry[]) {
  const temporary = `${path}.${randomUUID()}`;
  try {
    await writeFile(temporary, JSON.stringify(entries), {
      mode: 0o600,
      flag: "wx",
    });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

function utcDay(milliseconds: number) {
  return new Date(milliseconds).toISOString().slice(0, 10);
}

function observedDifference(
  before: MarketUsage | null,
  after: MarketUsage | null,
  started: number,
  finished: number,
) {
  const day = utcDay(started);
  if (
    day !== utcDay(finished) ||
    before?.apiRequestsDate !== day ||
    after?.apiRequestsDate !== day ||
    after.apiRequests < before.apiRequests
  )
    return null;
  return after.apiRequests - before.apiRequests;
}

export async function verifyEodhd(
  provider: VerificationProvider,
  cacheDirectory: string,
  now: () => number = Date.now,
  includeHistory = false,
) {
  await mkdir(cacheDirectory, { mode: 0o700, recursive: true });
  const directory = await lstat(cacheDirectory);
  if (
    !directory.isDirectory() ||
    directory.mode & 0o077 ||
    (process.getuid && directory.uid !== process.getuid())
  ) {
    throw new Error("Private EODHD catalog directory unavailable");
  }

  async function measure<T>(task: () => Promise<T>): Promise<Probe<T>> {
    const start = now();
    try {
      return { value: await task(), error: null, elapsedMs: now() - start };
    } catch (error) {
      return {
        value: null,
        error: error instanceof EodhdError ? error.kind : "local",
        elapsedMs: now() - start,
      };
    }
  }

  async function catalog(exchange: Exchange) {
    const path = join(cacheDirectory, `${exchange}.json`);
    const cached = await readCatalog(path, exchange);
    if (cached) return cached;
    const entries = filterCatalog(await provider.catalog(exchange), exchange);
    await writeCatalog(path, entries);
    return entries;
  }

  const checkedAt = new Date(now()).toISOString();
  const indexes = await measure(() => catalog("INDX"));
  const forex = await measure(() => catalog("FOREX"));
  const beforePrice = now();
  const before = await measure(() => provider.usage());
  const quotes = await measure(() => provider.quotes());
  const after = await measure(() => provider.usage());
  const afterPrice = now();
  const symbols = Object.fromEntries(
    marketIds.map((id) => {
      const { symbol } = marketInstruments[id];
      const catalogResult = id === "usdJpy" ? forex : indexes;
      const quote = quotes.value?.[id];
      return [
        id,
        {
          catalogued:
            catalogResult.value?.some(({ code }) => code === symbol) ?? false,
          priceAvailable: quote !== undefined,
          previousCloseAvailable: quote?.previousClose != null,
          catalogError: catalogResult.error,
          quoteError: quotes.error,
        },
      ];
    }),
  );

  let history = null;
  if (includeHistory && provider.history) {
    const available = [];
    for (const id of marketIds) {
      const result = await measure(() => provider.history!(id, now()));
      available.push([
        id,
        {
          available: (result.value?.points.length ?? 0) > 0,
          error: result.error,
          elapsedMs: result.elapsedMs,
        },
      ] as const);
    }
    const afterHistory = await measure(() => provider.usage());
    history = {
      symbols: Object.fromEntries(available),
      usageError: { before: after.error, after: afterHistory.error },
      usageAfterMs: afterHistory.elapsedMs,
      observedAccountUnitDifference: observedDifference(
        after.value,
        afterHistory.value,
        afterPrice,
        now(),
      ),
    };
  }

  return {
    checkedAt,
    symbols,
    elapsedMs: {
      indexCatalog: indexes.elapsedMs,
      forexCatalog: forex.elapsedMs,
      usageBefore: before.elapsedMs,
      quotes: quotes.elapsedMs,
      usageAfter: after.elapsedMs,
    },
    usageError: { before: before.error, after: after.error },
    observedAccountUnitDifference: observedDifference(
      before.value,
      after.value,
      beforePrice,
      afterPrice,
    ),
    history,
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const includeHistory = args.length === 2 && args[1] === "--history";
  const token = process.env.EODHD_API_TOKEN;
  if (
    args[0] !== "--verify-live" ||
    (args.length !== 1 && !includeHistory) ||
    !token?.trim()
  ) {
    console.error(
      "Use --verify-live [--history] with EODHD_API_TOKEN set in the environment.",
    );
    process.exitCode = 2;
  } else {
    try {
      const report = await verifyEodhd(
        eodhdProvider(token),
        join(homedir(), ".vistink-eodhd"),
        Date.now,
        includeHistory,
      );
      console.log(JSON.stringify(report, null, 2));
      const incomplete = Object.values(report.symbols).some(
        (symbol) =>
          !symbol.catalogued ||
          !symbol.priceAvailable ||
          !symbol.previousCloseAvailable,
      );
      const incompleteHistory =
        report.history &&
        Object.values(report.history.symbols).some(
          (symbol) => !symbol.available,
        );
      if (incomplete || incompleteHistory) process.exitCode = 1;
    } catch {
      console.error("EODHD verification failed locally.");
      process.exitCode = 1;
    }
  }
}
