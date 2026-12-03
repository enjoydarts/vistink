import { readBounded } from "../body.ts";
import { calendarDate } from "../jst.ts";
import {
  marketIds,
  marketInstruments,
  type MarketId,
  type MarketQuote,
} from "../market.ts";
import { isObject, type FetchJson } from "./json.ts";

export interface MarketUsage {
  apiRequests: number;
  apiRequestsDate: string;
  dailyRateLimit: number;
  extraLimit: number;
}

export interface MarketCatalogEntry {
  code: string;
  name: string;
  type: string;
}

export interface MarketHistory {
  from: string;
  to: string;
  points: { date: string; close: number }[];
}

type CatalogExchange = "INDX" | "FOREX";

export interface MarketProvider {
  quotes(): Promise<Partial<Record<MarketId, MarketQuote>>>;
  usage(): Promise<MarketUsage>;
  catalog(exchange: CatalogExchange): Promise<MarketCatalogEntry[]>;
  /** Daily quotes anchor the venue's trading date at UTC noon in quoteAt. */
  daily(id: MarketId, now: number): Promise<MarketQuote | null>;
  history(id: MarketId, now: number): Promise<MarketHistory>;
}

type EodhdErrorKind =
  "auth" | "balance" | "rate-limit" | "transient" | "invalid";

export class EodhdError extends Error {
  readonly kind: EodhdErrorKind;
  readonly status?: number;
  readonly retryAfterMs: number | null;

  constructor(
    kind: EodhdErrorKind,
    status?: number,
    retryAfterMs: number | null = null,
  ) {
    super(`EODHD request failed (${kind})`);
    this.name = "EodhdError";
    this.kind = kind;
    if (status !== undefined) this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

const origin = "https://eodhd.com";
const maxQuoteBytes = 32 * 1024;
const maxUsageBytes = 16 * 1024;
const maxCatalogBytes = 2 * 1024 * 1024;
const maxDailyBytes = 32 * 1024;
const maxHistoryBytes = 64 * 1024;
const dayMs = 86_400_000;
const maxDateMs = 8_640_000_000_000_000;
const symbols = marketIds.map((id) => marketInstruments[id].symbol);
const idsBySymbol = new Map<string, MarketId>(
  marketIds.map((id) => [marketInstruments[id].symbol, id]),
);

function retryAfter(header: string | null) {
  if (header === null) return null;
  if (/^\d+$/.test(header)) {
    const ms = Number(header) * 1000;
    return Number.isSafeInteger(ms) ? ms : null;
  }
  if (
    !/^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(header)
  ) {
    return null;
  }
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : null;
}

function statusError(response: Response) {
  const { status } = response;
  if (status === 401 || status === 403) return new EodhdError("auth", status);
  if (status === 402) return new EodhdError("balance", status);
  if (status === 429) {
    return new EodhdError(
      "rate-limit",
      status,
      retryAfter(response.headers.get("Retry-After")),
    );
  }
  return new EodhdError(
    status === 408 || status >= 500 ? "transient" : "invalid",
    status,
  );
}

function finiteNumber(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function positiveNumber(value: unknown) {
  const number = finiteNumber(value);
  return number !== null && number > 0 ? number : null;
}

function usageCount(value: unknown) {
  const number =
    typeof value === "string" && /^\d+$/.test(value.trim())
      ? Number(value)
      : value;
  return typeof number === "number" &&
    Number.isSafeInteger(number) &&
    number >= 0
    ? number
    : null;
}

function parseUsage(raw: unknown): MarketUsage {
  if (!isObject(raw)) throw new EodhdError("invalid");
  const { apiRequestsDate } = raw;
  const apiRequests = usageCount(raw.apiRequests);
  const dailyRateLimit = usageCount(raw.dailyRateLimit);
  const extraLimit = usageCount(raw.extraLimit);
  if (
    apiRequests === null ||
    dailyRateLimit === null ||
    extraLimit === null ||
    !calendarDate(apiRequestsDate)
  ) {
    throw new EodhdError("invalid");
  }
  return { apiRequests, apiRequestsDate, dailyRateLimit, extraLimit };
}

function changePercent(change: number, previousClose: number) {
  return finiteNumber((change / previousClose) * 100);
}

function parseQuotes(raw: unknown) {
  const latestAllowedTime = Date.now() + 5 * 60_000;
  const entries: unknown[] = Array.isArray(raw) ? raw : [raw];
  if (!Array.isArray(raw) && (!isObject(raw) || typeof raw.code !== "string")) {
    throw new EodhdError("invalid");
  }
  const quotes: Partial<Record<MarketId, MarketQuote>> = {};
  for (const entry of entries) {
    if (!isObject(entry) || typeof entry.code !== "string") continue;
    const id = idsBySymbol.get(entry.code.trim().toUpperCase());
    const price = positiveNumber(entry.close);
    const seconds = positiveNumber(entry.timestamp);
    if (!id || price === null || seconds === null || !Number.isInteger(seconds))
      continue;
    const quoteAt = seconds * 1000;
    if (quoteAt > latestAllowedTime || (quotes[id]?.quoteAt ?? 0) >= quoteAt)
      continue;
    const previousClose = positiveNumber(entry.previousClose);
    const calculatedChange =
      previousClose === null ? null : price - previousClose;
    quotes[id] = {
      price,
      previousClose,
      change: finiteNumber(entry.change) ?? calculatedChange,
      changePercent:
        finiteNumber(entry.change_p) ??
        (calculatedChange !== null && previousClose !== null
          ? changePercent(calculatedChange, previousClose)
          : null),
      quoteAt,
      kind: "delayed",
      marketState: "unknown",
    };
  }
  return quotes;
}

function parseCatalog(
  raw: unknown,
  exchange: CatalogExchange,
): MarketCatalogEntry[] {
  if (!Array.isArray(raw)) throw new EodhdError("invalid");
  const entries = new Map<string, MarketCatalogEntry>();
  const suffix = `.${exchange}`;
  for (const entry of raw) {
    if (
      !isObject(entry) ||
      typeof entry.Code !== "string" ||
      typeof entry.Name !== "string" ||
      typeof entry.Type !== "string"
    ) {
      continue;
    }
    let code = entry.Code.trim().toUpperCase();
    const name = entry.Name.trim();
    const type = entry.Type.trim();
    if (!/^[A-Z0-9][A-Z0-9._-]{0,63}$/.test(code) || !name || !type) continue;
    if (!code.endsWith(suffix)) {
      if (code.endsWith(".INDX") || code.endsWith(".FOREX")) continue;
      code += suffix;
    }
    if (!entries.has(code)) entries.set(code, { code, name, type });
  }
  return [...entries.values()];
}

function marketTime(now: number, timeZone: string) {
  if (!Number.isFinite(now) || Math.abs(now) > maxDateMs)
    throw new EodhdError("invalid");
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;
  const date = `${year}-${month}-${day}`;
  if (!calendarDate(date)) throw new EodhdError("invalid");
  const hour = Number(parts.find((part) => part.type === "hour")?.value);
  const minute = Number(parts.find((part) => part.type === "minute")?.value);
  return {
    date,
    midnight: Date.parse(`${date}T00:00:00Z`),
    minutes: hour * 60 + minute,
  };
}

function utcDate(milliseconds: number) {
  return new Date(milliseconds).toISOString().slice(0, 10);
}

function dailyWindow(now: number, timeZone: string) {
  const { midnight } = marketTime(now, timeZone);
  return {
    from: utcDate(midnight - 14 * dayMs),
    to: utcDate(midnight - dayMs),
  };
}

// Same-day index rows are eligible after the underlying closing and correction windows.
// https://eodhd.com/financial-apis/api-for-historical-data-and-volumes documents
// that the current UTC Forex bar remains provisional until the next UTC day.
const indexCloseCutoff = {
  nikkei: 18 * 60 + 30,
  sp500: 17 * 60 + 30,
  nasdaq: 17 * 60 + 30,
  sox: 17 * 60 + 30,
  vix: 17 * 60,
};

export function historyWindow(id: MarketId, now: number) {
  const { date, midnight, minutes } = marketTime(
    now,
    marketInstruments[id].timeZone,
  );
  const firstDay = new Date(midnight);
  firstDay.setUTCMonth(firstDay.getUTCMonth() - 3, 1);
  const lastDay = new Date(firstDay);
  lastDay.setUTCMonth(lastDay.getUTCMonth() + 1, 0);
  firstDay.setUTCDate(Math.min(Number(date.slice(-2)), lastDay.getUTCDate()));

  let settledThrough = date;
  if (id === "usdJpy") {
    const previousUtcDay = utcDate(now - dayMs);
    if (previousUtcDay < date) settledThrough = previousUtcDay;
  } else if (minutes < indexCloseCutoff[id]) {
    settledThrough = utcDate(midnight - dayMs);
  }
  return { from: utcDate(firstDay.getTime()), to: date, settledThrough };
}

function parseCloses(
  raw: unknown,
  from: string,
  to: string,
): MarketHistory["points"] {
  if (!Array.isArray(raw)) throw new EodhdError("invalid");
  const closes = new Map<string, number>();
  for (const entry of raw) {
    if (
      !isObject(entry) ||
      !calendarDate(entry.date) ||
      entry.date < from ||
      entry.date > to
    )
      continue;
    const close = positiveNumber(entry.close);
    if (close !== null && !closes.has(entry.date))
      closes.set(entry.date, close);
  }
  return [...closes]
    .sort(([first], [second]) => first.localeCompare(second))
    .map(([date, close]) => ({ date, close }));
}

function parseDaily(
  raw: unknown,
  from: string,
  to: string,
): MarketQuote | null {
  const closes = parseCloses(raw, from, to);
  const latest = closes.at(-1);
  const previous = closes.at(-2);
  if (!latest || !previous) return null;
  const price = latest.close;
  const previousClose = previous.close;
  const change = price - previousClose;
  return {
    price,
    previousClose,
    change,
    changePercent: changePercent(change, previousClose),
    quoteAt: Date.parse(`${latest.date}T12:00:00Z`),
    kind: "daily",
    marketState: "unknown",
  };
}

export function eodhdProvider(
  token: string,
  fetcher: FetchJson = fetch,
): MarketProvider {
  async function get(
    path: string,
    maximum: number,
    query: Record<string, string> = {},
  ): Promise<unknown> {
    if (!token.trim()) throw new EodhdError("auth");
    const url = new URL(path, origin);
    url.search = new URLSearchParams({
      api_token: token,
      fmt: "json",
      ...query,
    }).toString();
    const signal = AbortSignal.timeout(5000);
    let response: Response;
    try {
      response = await fetcher(url, {
        headers: { Accept: "application/json" },
        redirect: "manual",
        signal,
      });
    } catch {
      throw new EodhdError("transient");
    }
    if (response.status !== 200) {
      void response.body?.cancel().catch(() => undefined);
      throw statusError(response);
    }
    if (
      response.headers
        .get("content-type")
        ?.split(";")[0]
        .trim()
        .toLowerCase() !== "application/json"
    ) {
      void response.body?.cancel().catch(() => undefined);
      throw new EodhdError("invalid", response.status);
    }
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = await readBounded(response.body, maximum);
    } catch (error) {
      throw new EodhdError(
        error instanceof RangeError ? "invalid" : "transient",
        response.status,
      );
    }
    try {
      return JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      );
    } catch {
      throw new EodhdError("invalid", response.status);
    }
  }

  return {
    async quotes() {
      const [first, ...rest] = symbols;
      return parseQuotes(
        await get(`/api/real-time/${first}`, maxQuoteBytes, {
          s: rest.join(","),
        }),
      );
    },
    async usage() {
      return parseUsage(await get("/api/user", maxUsageBytes));
    },
    async catalog(exchange) {
      if (exchange !== "INDX" && exchange !== "FOREX")
        throw new EodhdError("invalid");
      return parseCatalog(
        await get(`/api/exchange-symbol-list/${exchange}`, maxCatalogBytes),
        exchange,
      );
    },
    async daily(id, now) {
      const instrument = marketInstruments[id];
      const { from, to } = dailyWindow(now, instrument.timeZone);
      const raw = await get(`/api/eod/${instrument.symbol}`, maxDailyBytes, {
        from,
        to,
        period: "d",
      });
      return parseDaily(raw, from, to);
    },
    async history(id, now) {
      const { from, to, settledThrough } = historyWindow(id, now);
      const { symbol } = marketInstruments[id];
      const raw = await get(`/api/eod/${symbol}`, maxHistoryBytes, {
        from,
        to: settledThrough,
        period: "d",
        order: "a",
      });
      return { from, to, points: parseCloses(raw, from, settledThrough) };
    },
  };
}
