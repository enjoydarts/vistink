import { jstDate } from "../jst.ts";
import {
  isCurrentLocation,
  type Location,
  type LocationResult,
  type LocationUpdate,
} from "../location.ts";
import type { MunicipalityDetails } from "../providers/heartrails.ts";
import type { WeatherData } from "../providers/open-meteo.ts";
import type { Renewal, Section } from "../render/model.ts";

interface Sources {
  weather: WeatherData;
  cycrio: Renewal[];
  geocode: MunicipalityDetails;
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
  sources: { [Key in Source]: Cached<Sources[Key]> } & {
    geocode: { romanization?: "reserved" | "current" };
  };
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

export function reserveGeocode(
  home: Home,
  now: number,
  needRoman = false,
): string | null {
  const {
    location,
    sources: { geocode },
  } = home;
  const legacyRomanization =
    needRoman &&
    geocode.value !== null &&
    !geocode.value.romanLabel &&
    geocode.romanization !== "current";
  // Only a completed pre-fix cache may bypass its original backoff once.
  const firstLegacyRefresh =
    legacyRomanization &&
    geocode.romanization === undefined &&
    geocode.ticket === null;
  if (
    !location ||
    location.label ||
    !isCurrentLocation(location, now) ||
    (!firstLegacyRefresh && geocode.nextAttemptAt > now) ||
    (isFresh(geocode, "geocode", now) && !legacyRomanization)
  )
    return null;

  const ticket = crypto.randomUUID();
  geocode.romanization ??= "reserved";
  geocode.ticket = ticket;
  geocode.nextAttemptAt = now + 30 * minute;
  return ticket;
}

function syncLocationLabel(home: Home, now: number, enabled: boolean) {
  const location = home.location;
  if (
    !location ||
    location.label ||
    !enabled ||
    !isCurrentLocation(location, now)
  )
    return location;
  const cached = presentCache(home.sources.geocode, "geocode", now);
  return cached.status === "ready" && cached.items.romanLabel
    ? { ...location, label: cached.items.romanLabel }
    : location;
}

export async function readLocationForSync(
  storage: {
    read(): Home;
    reserve(): string | null;
    finish(ticket: string, value: MunicipalityDetails): Home;
  },
  now: number,
  geocode?: (location: Location) => Promise<MunicipalityDetails | null>,
): Promise<Location | null> {
  const home = storage.read();
  const location = syncLocationLabel(home, now, !!geocode);
  if (!location || location.label || !geocode) return location;
  const ticket = storage.reserve();
  if (!ticket) return location;

  let result: MunicipalityDetails | null;
  try {
    result = await geocode(location);
  } catch {
    return syncLocationLabel(storage.read(), now, true);
  }
  return syncLocationLabel(
    storage.finish(ticket, result ?? { label: null, romanLabel: null }),
    now,
    true,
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
    if (!enabled[kind]) continue;
    if (kind === "geocode") {
      const ticket = reserveGeocode(home, now);
      if (ticket) {
        tickets.geocode = ticket;
        dirty = true;
      }
      continue;
    }
    if (
      (kind === "weather" && !home.location) ||
      isFresh(slot, kind, now) ||
      slot.nextAttemptAt > now
    )
      continue;
    const ticket = crypto.randomUUID();
    slot.ticket = ticket;
    slot.nextAttemptAt = now + retry;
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
  const geocode = finish(home.sources.geocode, now, updates.geocode);
  if (geocode) home.sources.geocode.romanization = "current";
  return [
    finish(home.sources.weather, now, updates.weather),
    finish(home.sources.cycrio, now, updates.cycrio),
    geocode,
  ].some(Boolean);
}
