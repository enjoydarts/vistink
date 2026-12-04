import { jstDate } from "../jst.ts";
import {
  isCurrentLocation,
  type Location,
  type LocationResult,
  type LocationUpdate,
} from "../location.ts";
import type { WeatherData } from "../providers/open-meteo.ts";
import type { Renewal, Section } from "../render/model.ts";

interface Sources {
  weather: WeatherData;
  cycrio: Renewal[];
  geocode: { label: string | null };
}

type Source = keyof Sources;
type Options = Record<Exclude<Source, "geocode">, boolean> & {
  geocode?: boolean;
};
export type SourceUpdates = {
  [Key in Source]?: { ticket: string; value: Sources[Key] | null };
};
export interface Cached<T> {
  value: T | null;
  fetchedAt: number;
  nextAttemptAt: number;
  ticket: string | null;
}
export interface Home {
  location: Location | null;
  weatherOffice?: { office: string | null; retryAt: number };
  cycrioIdentity: string | null;
  sources: { [Key in Source]: Cached<Sources[Key]> };
}

const keys = ["weather", "cycrio", "geocode"] as const;
const minute = 60_000;
const hour = 60 * minute;
const expiry = {
  weather: { fresh: 30 * minute, limit: 6 * hour },
  cycrio: { fresh: hour, limit: 24 * hour },
  geocode: { fresh: 24 * hour, limit: 7 * 24 * hour },
};
const retry = 5 * minute;

function empty<T>(): Cached<T> {
  return { value: null, fetchedAt: 0, nextAttemptAt: 0, ticket: null };
}

export function emptyHome(): Home {
  return {
    location: null,
    cycrioIdentity: null,
    sources: {
      weather: empty(),
      cycrio: empty(),
      geocode: empty(),
    },
  };
}

export function renewLocation(
  home: Home,
  update: LocationUpdate,
): LocationResult {
  const before = home.location;
  const moved =
    before?.latitude !== update.latitude ||
    before?.longitude !== update.longitude;
  const label =
    update.label === undefined
      ? moved
        ? null
        : (before?.label ?? null)
      : update.label;
  if (before && update.observedAt <= before.observedAt) {
    if (
      update.observedAt === before.observedAt &&
      !moved &&
      before.label === label
    )
      return "unchanged";
    return "conflict";
  }
  home.location = { ...update, label };
  if (moved) {
    home.sources.weather = empty();
    home.sources.geocode = empty();
    delete home.weatherOffice;
  }
  return "updated";
}

function isFresh(cache: Cached<unknown>, source: Source, now: number) {
  const age = now - cache.fetchedAt;
  return (
    cache.value !== null &&
    age >= 0 &&
    age < expiry[source].fresh &&
    (source !== "cycrio" ||
      jstDate(new Date(cache.fetchedAt)) === jstDate(new Date(now)))
  );
}

export function presentCache<T>(
  cache: Cached<T>,
  source: Source,
  now: number,
): Section<T> {
  const age = now - cache.fetchedAt;
  if (cache.value === null || age < 0 || age > expiry[source].limit)
    return { status: "unavailable" };
  return {
    status: isFresh(cache, source, now) ? "ready" : "stale",
    items: cache.value,
  };
}

export function locationLabel(home: Home, now: number, geocode: boolean) {
  const location = home.location;
  if (!location) return null;
  if (!isCurrentLocation(location, now)) return "滞在先";
  if (location.label) return location.label;
  const automatic = geocode
    ? presentCache(home.sources.geocode, "geocode", now)
    : null;
  return (
    (automatic && "items" in automatic ? automatic.items.label : null) ??
    "滞在先"
  );
}

export function reserveSources(
  home: Home,
  now: number,
  enabled: Options,
  cycrioIdentity: string | null = null,
) {
  let dirty = false;
  if (home.cycrioIdentity !== cycrioIdentity) {
    home.cycrioIdentity = cycrioIdentity;
    home.sources.cycrio = empty();
    dirty = true;
  }
  const tickets: Partial<Record<Source, string>> = {};
  for (const kind of keys) {
    const slot = home.sources[kind];
    if (slot.value !== null && now - slot.fetchedAt > expiry[kind].limit) {
      slot.value = null;
      dirty = true;
    }
    if (
      !enabled[kind] ||
      (kind === "weather" && !home.location) ||
      (kind === "geocode" &&
        (!home.location ||
          home.location.label ||
          !isCurrentLocation(home.location, now))) ||
      isFresh(slot, kind, now) ||
      slot.nextAttemptAt > now
    )
      continue;
    const ticket = crypto.randomUUID();
    slot.ticket = ticket;
    slot.nextAttemptAt = now + (kind === "geocode" ? 30 * minute : retry);
    tickets[kind] = ticket;
    dirty = true;
  }
  return { tickets, dirty };
}

function finish<T>(
  slot: Cached<T>,
  now: number,
  update?: { ticket: string; value: T | null },
) {
  if (!update || update.ticket !== slot.ticket) return false;
  slot.value = update.value;
  slot.fetchedAt = now;
  slot.ticket = null;
  return true;
}

export function finishSources(home: Home, now: number, updates: SourceUpdates) {
  return [
    finish(home.sources.weather, now, updates.weather),
    finish(home.sources.cycrio, now, updates.cycrio),
    finish(home.sources.geocode, now, updates.geocode),
  ].some(Boolean);
}
