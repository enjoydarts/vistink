import { sha256 } from "./frame.ts";
import {
  marketIds,
  marketInstruments,
  type MarketId,
  type MarketQuote,
} from "./market.ts";
import type {
  MarketHistory,
  MarketProvider,
  MarketUsage,
} from "./providers/eodhd.ts";

const hour = 3_600_000;
const day = 24 * hour;
const slotFreshness = 15 * 60_000;
const usageCooldown = 60_000;
const lease = 2 * 60_000;
const batchUnits = 6;
const dailyUnits = 150;
const reservedUnits = 12;

export type MarketFailure =
  "auth" | "balance" | "rate-limit" | "transient" | "invalid";

type MarketCapability =
  "quotes" | "usage" | `daily:${MarketId}` | `history:${MarketId}`;

export type { MarketUsage };
export interface MarketQuoteEntry {
  quote: MarketQuote | null;
  fetchedAt: number | null;
  status: "ready" | "stale" | "unavailable";
  error: MarketFailure | "missing" | "older" | null;
}

export interface MarketHistoryEntry {
  history: MarketHistory | null;
  fetchedAt: number | null;
  lastTradingDate: string | null;
  status: MarketQuoteEntry["status"];
  error: MarketQuoteEntry["error"];
}

type Histories = Partial<Record<MarketId, MarketHistoryEntry>>;

type UsageWarning = "stale-day" | "low-balance" | "shared-usage";
export interface MarketUsageStatus {
  observedAt: number;
  data: MarketUsage | null;
  failure: MarketFailure | null;
  warnings: UsageWarning[];
  localUnitsAtObservation: number;
}

export interface MarketSnapshot {
  refreshedAt: number;
  quotes: Record<MarketId, MarketQuoteEntry>;
  failure: MarketFailure | null;
  usage: MarketUsageStatus | null;
  budget: { day: string; normalUnits: number; reserveUnits: number };
}

export type MarketUsageOutcome = "updated" | "recent" | "busy" | "failed";
export type MarketUsageSummary = Pick<MarketSnapshot, "budget" | "usage">;

export type MarketRefreshProvider = Pick<MarketProvider, "quotes" | "usage"> &
  Partial<Pick<MarketProvider, "daily" | "history">>;

interface Ticket {
  identity: string;
  slot: number;
  expiresAt: number;
  purpose: "quotes" | "usage" | "history";
}

export interface MarketLedger {
  identity: string | null;
  lastSlot: number | null;
  active: Ticket | null;
  lastHistorySlot: number | null;
  historyActive: Ticket | null;
  budgetDay: string | null;
  normalUnits: number;
  reserveUnits: number;
  dailyAttempted: MarketId[];
  usageDay: string | null;
  usageAttemptedAt: number | null;
  pause: { failure: MarketFailure; until: number | null } | null;
  entitlementBlocks: Partial<Record<MarketCapability, true>>;
  snapshot: MarketSnapshot | null;
  histories: Histories;
}

interface Services {
  provider: MarketRefreshProvider;
  now(): number;
  load(): MarketLedger;
  save(ledger: MarketLedger): void;
  publish(identity: string, snapshot: MarketSnapshot): Promise<void>;
  publishHistory(identity: string, histories: Histories): Promise<void>;
  wait(milliseconds: number): Promise<void>;
  lowBalance: number;
  reportUsage?(status: MarketUsageStatus): void;
}

export const marketCredentialIdentity = (token: string) => sha256(token);
export const marketSnapshotKey = (identity: string) => "market:" + identity;
export const marketHistoryKey = (identity: string, id: MarketId) =>
  "market-history:" + identity + ":" + id;

export function emptyMarketLedger(): MarketLedger {
  return {
    identity: null,
    lastSlot: null,
    active: null,
    lastHistorySlot: null,
    historyActive: null,
    budgetDay: null,
    normalUnits: 0,
    reserveUnits: 0,
    dailyAttempted: [],
    usageDay: null,
    usageAttemptedAt: null,
    pause: null,
    entitlementBlocks: {},
    snapshot: null,
    histories: {},
  };
}

function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

function prepare(state: MarketLedger, identity: string, now: number) {
  if (state.identity !== identity) {
    if (
      (state.active && state.active.expiresAt > now) ||
      (state.historyActive && state.historyActive.expiresAt > now)
    )
      return false;
    state.identity = identity;
    if (state.pause?.failure === "auth") state.pause = null;
    state.entitlementBlocks = {};
    state.snapshot = null;
    state.histories = {};
  }
  if (state.pause && (state.pause.until === null || now < state.pause.until))
    return false;
  state.pause = null;
  const today = utcDay(now);
  if (state.budgetDay !== today) {
    state.budgetDay = today;
    state.normalUnits = 0;
    state.reserveUnits = 0;
    state.dailyAttempted = [];
  }
  return true;
}

function freshSlot(now: number, scheduledAt: number) {
  if (!Number.isFinite(scheduledAt) || !Number.isFinite(now)) return null;
  const slot = Math.floor(scheduledAt / hour) * hour;
  return now < slot || now - slot >= slotFreshness ? null : slot;
}

function reserve(services: Services, identity: string, scheduledAt: number) {
  const now = services.now();
  const slot = freshSlot(now, scheduledAt);
  if (slot === null) return null;
  const state = services.load();
  if (
    (state.lastSlot !== null && slot <= state.lastSlot) ||
    (state.active && state.active.expiresAt > now) ||
    !prepare(state, identity, now) ||
    state.entitlementBlocks.quotes ||
    state.normalUnits + batchUnits > dailyUnits
  )
    return null;

  const ticket: Ticket = {
    identity,
    slot,
    expiresAt: now + lease,
    purpose: "quotes",
  };
  state.lastSlot = slot;
  state.active = ticket;
  state.normalUnits += batchUnits;
  services.save(state);
  return { ticket, previous: state.snapshot };
}

function current(services: Services, ticket: Ticket): MarketLedger | null {
  const ledger = services.load();
  const held =
    ticket.purpose === "history" ? ledger.historyActive : ledger.active;
  return ledger.identity === ticket.identity &&
    held?.slot === ticket.slot &&
    held.identity === ticket.identity &&
    held.purpose === ticket.purpose &&
    held.expiresAt === ticket.expiresAt &&
    services.now() < ticket.expiresAt
    ? ledger
    : null;
}

function reserveExtra(
  services: Services,
  ticket: Ticket,
  units: number,
  capability: MarketCapability,
  dailyFallbackId?: MarketId,
): boolean {
  const state = current(services, ticket);
  if (
    !state ||
    state.pause ||
    state.entitlementBlocks[capability] ||
    state.reserveUnits + units > reservedUnits ||
    (dailyFallbackId !== undefined &&
      state.dailyAttempted.includes(dailyFallbackId))
  )
    return false;
  state.reserveUnits += units;
  if (dailyFallbackId) state.dailyAttempted.push(dailyFallbackId);
  services.save(state);
  return true;
}

function usageRecentlyAttempted(state: MarketLedger, now: number) {
  return (
    state.usageAttemptedAt !== null &&
    now - state.usageAttemptedAt < usageCooldown
  );
}

function reserveUsage(services: Services, ticket: Ticket): boolean {
  const state = current(services, ticket);
  const now = services.now();
  const today = utcDay(now);
  if (
    !state ||
    state.pause ||
    state.entitlementBlocks.usage ||
    (ticket.purpose === "quotes" && state.usageDay === today) ||
    usageRecentlyAttempted(state, now)
  )
    return false;
  state.usageDay = today;
  state.usageAttemptedAt = now;
  services.save(state);
  return true;
}

function recordFailure(
  services: Services,
  ticket: Ticket,
  capability: MarketCapability,
  error: unknown,
): MarketFailure {
  const details = error as {
    kind?: unknown;
    status?: unknown;
    retryAfterMs?: unknown;
  } | null;
  const kind = details?.kind;
  if (kind === "transient" || kind === "invalid") return kind;
  if (kind !== "auth" && kind !== "balance" && kind !== "rate-limit")
    return "invalid";
  const state = current(services, ticket);
  if (!state) return kind;
  if (kind === "auth" && details?.status === 403) {
    state.entitlementBlocks[capability] = true;
    services.save(state);
    return kind;
  }
  const now = services.now();
  let until: number | null = null;
  if (kind === "balance") {
    until = (Math.floor(now / day) + 1) * day;
  } else if (kind === "rate-limit") {
    const requested = details?.retryAfterMs;
    until =
      now +
      (typeof requested === "number" && Number.isFinite(requested)
        ? Math.max(60_000, requested)
        : hour);
  }
  if (
    !state.pause ||
    kind === "auth" ||
    (until !== null && state.pause.until !== null && until > state.pause.until)
  ) {
    state.pause = { failure: kind, until };
    services.save(state);
  }
  return kind;
}

async function getQuotes(
  services: Services,
  ticket: Ticket,
): Promise<{
  quotes: Partial<Record<MarketId, MarketQuote>>;
  failure: MarketFailure | null;
}> {
  try {
    return { quotes: await services.provider.quotes(), failure: null };
  } catch (error) {
    const failure = recordFailure(services, ticket, "quotes", error);
    if (failure !== "transient") return { quotes: {}, failure };
    await services.wait(1000);
    if (!reserveExtra(services, ticket, batchUnits, "quotes"))
      return { quotes: {}, failure };
    try {
      return { quotes: await services.provider.quotes(), failure: null };
    } catch (error) {
      return {
        quotes: {},
        failure: recordFailure(services, ticket, "quotes", error),
      };
    }
  }
}

function isOlder(
  id: MarketId,
  candidate: MarketQuote,
  previous: MarketQuote,
): boolean {
  if (candidate.kind === previous.kind)
    return candidate.quoteAt < previous.quoteAt;
  const tradingDay = (quote: MarketQuote) =>
    quote.kind === "daily"
      ? utcDay(quote.quoteAt)
      : new Intl.DateTimeFormat("sv-SE", {
          timeZone: marketInstruments[id].timeZone,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(quote.quoteAt);
  const candidateDay = tradingDay(candidate);
  const previousDay = tradingDay(previous);
  return (
    candidateDay < previousDay ||
    (candidateDay === previousDay && candidate.kind === "daily")
  );
}

function retained(
  entry: MarketQuoteEntry | undefined,
  error: NonNullable<MarketQuoteEntry["error"]>,
): MarketQuoteEntry {
  return {
    quote: entry?.quote ?? null,
    fetchedAt: entry?.fetchedAt ?? null,
    status: entry?.quote ? "stale" : "unavailable",
    error,
  };
}

async function refreshQuote(
  services: Services,
  ticket: Ticket,
  id: MarketId,
  previous: MarketQuoteEntry | undefined,
  candidate: MarketQuote | undefined,
  failure: MarketFailure | null,
  liveFetchedAt: number,
): Promise<MarketQuoteEntry> {
  if (failure) return retained(previous, failure);
  const capability = `daily:${id}` as const;
  if (
    !candidate &&
    services.provider.daily &&
    current(services, ticket)?.entitlementBlocks[capability]
  )
    return retained(previous, "auth");
  let fetchedAt = liveFetchedAt;
  if (
    !candidate &&
    services.provider.daily &&
    reserveExtra(services, ticket, 1, capability, id)
  ) {
    try {
      candidate =
        (await services.provider.daily(id, services.now())) ?? undefined;
      fetchedAt = services.now();
    } catch (error) {
      return retained(
        previous,
        recordFailure(services, ticket, capability, error),
      );
    }
  } else if (
    !candidate &&
    services.provider.daily &&
    previous?.quote?.kind === "daily" &&
    previous.status === "ready" &&
    previous.fetchedAt !== null &&
    utcDay(previous.fetchedAt) === utcDay(liveFetchedAt)
  ) {
    return previous;
  }
  if (!candidate) return retained(previous, "missing");
  if (previous?.quote && isOlder(id, candidate, previous.quote))
    return retained(previous, "older");
  return { quote: candidate, fetchedAt, status: "ready", error: null };
}

async function getUsage(
  services: Services,
  ticket: Ticket,
  previous: MarketUsageStatus | null,
  failure: MarketFailure | null,
) {
  if (failure || !reserveUsage(services, ticket)) return previous;
  try {
    const data = await services.provider.usage();
    const state = current(services, ticket);
    if (!state) return previous;
    const units = state.normalUnits + state.reserveUnits;
    const outsideDailyCount = data.apiRequests > units;
    const prior = previous?.data;
    const yesterday = utcDay(services.now() - day);
    const unexplainedExtraUse =
      prior?.apiRequestsDate === yesterday &&
      prior.extraLimit - data.extraLimit > dailyUnits + reservedUnits + units;
    const warnings: UsageWarning[] =
      outsideDailyCount || unexplainedExtraUse ? ["shared-usage"] : [];
    return {
      observedAt: services.now(),
      data,
      failure: null,
      warnings,
      localUnitsAtObservation: units,
    };
  } catch (error) {
    return {
      observedAt: previous?.observedAt ?? services.now(),
      data: previous?.data ?? null,
      failure: recordFailure(services, ticket, "usage", error),
      warnings: previous?.warnings ?? [],
      localUnitsAtObservation: previous?.localUnitsAtObservation ?? 0,
    };
  }
}

function withUsageWarnings(
  target: MarketUsageStatus | null,
  ledger: MarketLedger,
  lowBalance: number,
): MarketUsageStatus | null {
  if (!target?.data) return target;
  const warnings: UsageWarning[] = [];
  const sameDay = target.data.apiRequestsDate === ledger.budgetDay;
  if (!sameDay) warnings.push("stale-day");
  if (target.data.extraLimit < lowBalance) warnings.push("low-balance");
  if (sameDay && target.warnings.includes("shared-usage")) {
    warnings.push("shared-usage");
  }
  return { ...target, warnings };
}

function budget(state: MarketLedger): MarketSnapshot["budget"] {
  return {
    day: state.budgetDay!,
    normalUnits: state.normalUnits,
    reserveUnits: state.reserveUnits,
  };
}

function reportUsage(
  services: Services,
  previous: MarketUsageStatus | null | undefined,
  usage: MarketUsageStatus | null,
) {
  if (
    usage &&
    (usage.failure || usage.warnings.length) &&
    (usage.observedAt !== previous?.observedAt ||
      usage.failure !== previous?.failure ||
      usage.warnings.join() !== previous?.warnings.join())
  )
    services.reportUsage?.(usage);
}

export async function refreshMarket(
  services: Services,
  identity: string,
  scheduledAt: number,
): Promise<"updated" | "skipped"> {
  if (!Number.isFinite(services.now())) return "skipped";
  const reservation = reserve(services, identity, scheduledAt);
  if (!reservation) return "skipped";
  const { ticket, previous } = reservation;
  const { quotes, failure } = await getQuotes(services, ticket);
  if (!current(services, ticket)) return "skipped";
  const liveFetchedAt = services.now();
  const entries = {} as Record<MarketId, MarketQuoteEntry>;
  for (const id of marketIds) {
    if (!current(services, ticket)) return "skipped";
    entries[id] = await refreshQuote(
      services,
      ticket,
      id,
      previous?.quotes[id],
      quotes[id],
      failure,
      liveFetchedAt,
    );
  }
  const usage = await getUsage(
    services,
    ticket,
    previous?.usage ?? null,
    failure,
  );
  const state = current(services, ticket);
  if (!state) return "skipped";
  const snapshot = {
    refreshedAt: services.now(),
    quotes: entries,
    failure,
    usage: withUsageWarnings(usage, state, services.lowBalance),
    budget: budget(state),
  };
  state.active = null;
  state.snapshot = snapshot;
  services.save(state);
  reportUsage(services, previous?.usage, snapshot.usage);
  await services.publish(identity, snapshot);
  return "updated";
}

export async function refreshMarketUsage(
  services: Services,
  identity: string,
): Promise<MarketUsageOutcome> {
  const now = services.now();
  if (!Number.isFinite(now)) return "failed";
  const state = services.load();
  const slot = Math.floor(now / hour) * hour;
  if (
    (state.active && state.active.expiresAt > now) ||
    (now - slot < slotFreshness && state.lastSlot !== slot)
  )
    return "busy";
  if (!prepare(state, identity, now) || state.entitlementBlocks.usage)
    return "failed";
  if (usageRecentlyAttempted(state, now)) return "recent";
  const ticket: Ticket = {
    identity,
    slot,
    expiresAt: now + lease,
    purpose: "usage",
  };
  state.active = ticket;
  services.save(state);
  const previous = state.snapshot;
  const usage = await getUsage(services, ticket, previous?.usage ?? null, null);
  const settled = current(services, ticket);
  if (!settled) return "failed";
  const quotes =
    previous?.quotes ??
    (Object.fromEntries(
      marketIds.map((id) => [id, retained(undefined, "missing")]),
    ) as MarketSnapshot["quotes"]);
  const snapshot: MarketSnapshot = {
    refreshedAt: previous?.refreshedAt ?? now,
    quotes,
    failure: previous?.failure ?? null,
    usage: withUsageWarnings(usage, settled, services.lowBalance),
    budget: budget(settled),
  };
  settled.active = null;
  settled.snapshot = snapshot;
  services.save(settled);
  reportUsage(services, previous?.usage, snapshot.usage);
  return usage?.data && !usage.failure ? "updated" : "failed";
}

function reserveHistory(
  services: Services,
  identity: string,
  scheduledAt: number,
) {
  const now = services.now();
  const slot = freshSlot(now, scheduledAt);
  if (slot === null || new Date(slot).getUTCHours() !== 23) return null;
  const state = services.load();
  if (
    (state.lastHistorySlot !== null && slot <= state.lastHistorySlot) ||
    (state.historyActive && state.historyActive.expiresAt > now) ||
    !prepare(state, identity, now) ||
    marketIds.every((id) => state.entitlementBlocks[`history:${id}`])
  )
    return null;
  const ticket: Ticket = {
    identity,
    slot,
    expiresAt: now + lease,
    purpose: "history",
  };
  state.lastHistorySlot = slot;
  state.historyActive = ticket;
  services.save(state);
  return { ticket, previous: state.histories };
}

function chargeHistory(
  services: Services,
  ticket: Ticket,
  capability: MarketCapability,
): MarketFailure | "missing" | null {
  const state = current(services, ticket);
  if (!state) return "missing";
  if (state.pause) return state.pause.failure;
  if (state.entitlementBlocks[capability]) return "auth";
  if (state.normalUnits >= dailyUnits) return "missing";
  state.normalUnits++;
  services.save(state);
  return null;
}

function retainedHistory(
  previous: MarketHistoryEntry | undefined,
  error: NonNullable<MarketHistoryEntry["error"]>,
): MarketHistoryEntry {
  return {
    history: previous?.history ?? null,
    fetchedAt: previous?.fetchedAt ?? null,
    lastTradingDate: previous?.lastTradingDate ?? null,
    status: previous?.history ? "stale" : "unavailable",
    error,
  };
}

async function getHistory(
  services: Services,
  ticket: Ticket,
  fetchHistory: NonNullable<MarketRefreshProvider["history"]>,
  id: MarketId,
  previous: MarketHistoryEntry | undefined,
): Promise<MarketHistoryEntry> {
  const capability = `history:${id}` as const;
  const blocked = chargeHistory(services, ticket, capability);
  if (blocked) return retainedHistory(previous, blocked);
  let history: MarketHistory | null;
  try {
    history = await fetchHistory(id, services.now());
  } catch (error) {
    const failure = recordFailure(services, ticket, capability, error);
    if (failure !== "transient") return retainedHistory(previous, failure);
    await services.wait(1000);
    if (!reserveExtra(services, ticket, 1, capability))
      return retainedHistory(previous, failure);
    try {
      history = await fetchHistory(id, services.now());
    } catch (error) {
      return retainedHistory(
        previous,
        recordFailure(services, ticket, capability, error),
      );
    }
  }
  const lastTradingDate = history?.points.at(-1)?.date;
  if (!history || !lastTradingDate) return retainedHistory(previous, "missing");
  if (
    (previous?.lastTradingDate && previous.lastTradingDate > lastTradingDate) ||
    (previous?.history && previous.history.to > history.to)
  ) {
    return retainedHistory(previous, "older");
  }
  return {
    history,
    fetchedAt: services.now(),
    lastTradingDate,
    status: "ready",
    error: null,
  };
}

export async function refreshHistory(
  services: Services,
  identity: string,
  scheduledAt: number,
): Promise<"updated" | "skipped"> {
  const fetchHistory = services.provider.history;
  if (!fetchHistory) return "skipped";
  const reservation = reserveHistory(services, identity, scheduledAt);
  if (!reservation) return "skipped";
  const { ticket, previous } = reservation;
  const histories: Histories = {};
  for (const id of marketIds) {
    if (!current(services, ticket)) return "skipped";
    histories[id] = await getHistory(
      services,
      ticket,
      fetchHistory,
      id,
      previous[id],
    );
  }
  const settled = current(services, ticket);
  if (!settled) return "skipped";
  settled.historyActive = null;
  settled.histories = histories;
  services.save(settled);
  await services.publishHistory(identity, histories);
  return "updated";
}
