import { DurableObject } from "cloudflare:workers";
import { isCurrentLocation, type LocationUpdate } from "../location.ts";
import { defaultPageConfig, type PageConfig, type PageId } from "../pages.ts";
import {
  getMunicipality,
  getMunicipalityDetails,
} from "../providers/heartrails.ts";
import {
  getSurfaceWeatherMap,
  getWeatherOverview,
  jmaOfficeForMunicipality,
  type SurfaceWeatherMap,
  type WeatherOverview,
} from "../providers/jma.ts";
import {
  emptyHome,
  finishSources,
  locationLabel,
  presentCache,
  readLocationForSync,
  renewLocation,
  reserveGeocode,
  reserveSources,
  type Home,
  type SourceUpdates,
} from "./home.ts";
import {
  refreshWeatherSource,
  type WeatherSourceEntry,
} from "./weather-cache.ts";

const mapKey = "jma:latest-map";
const overviewKey = "jma:overview";
const ambientHistoryWindowMs = 6 * 60 * 60 * 1000;
const ambientBucketMs = 15 * 60 * 1000;
type MapEntry = WeatherSourceEntry<Omit<SurfaceWeatherMap, "pngBase64">>;
type WeatherSelection = { revision: string; baseRevision?: string };

function mapImageKey(sourceId: string) {
  return "jma:map-image:" + sourceId;
}

export class HomeObject extends DurableObject<VistinkWorkerEnv> {
  constructor(ctx: DurableObjectState, env: VistinkWorkerEnv) {
    super(ctx, env);
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS snapshot (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL)",
    );
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS ambient_observations (
        device_id TEXT NOT NULL, observed_at INTEGER NOT NULL,
        temperature REAL, humidity REAL,
        PRIMARY KEY(device_id, observed_at)
      )`);
  }

  recordAmbient(
    deviceId: string,
    now: number,
    temperature: number | null,
    humidity: number | null,
  ) {
    const sql = this.ctx.storage.sql;
    sql.exec(
      "DELETE FROM ambient_observations WHERE observed_at < ?",
      now - ambientHistoryWindowMs,
    );
    sql.exec(
      `INSERT INTO ambient_observations (device_id, observed_at, temperature, humidity)
      VALUES (?, ?, ?, ?) ON CONFLICT(device_id, observed_at) DO UPDATE SET
      temperature=excluded.temperature, humidity=excluded.humidity`,
      deviceId,
      now,
      temperature,
      humidity,
    );
    sql.exec(
      `DELETE FROM ambient_observations WHERE device_id = ? AND observed_at NOT IN
      (SELECT MAX(observed_at) FROM ambient_observations WHERE device_id = ?
       GROUP BY CAST(observed_at / ? AS INTEGER) ORDER BY MAX(observed_at) DESC LIMIT 24)`,
      deviceId,
      ambientBucketMs,
      deviceId,
    );
  }

  readAmbient(deviceId: string, now: number) {
    const rows = this.ctx.storage.sql
      .exec<{
        observed_at: number;
        temperature: number | null;
        humidity: number | null;
      }>(
        `SELECT observed_at, temperature, humidity FROM ambient_observations
      WHERE device_id = ? AND observed_at BETWEEN ? AND ? ORDER BY observed_at DESC LIMIT 24`,
        deviceId,
        now - 3600000,
        now,
      )
      .toArray();
    const latest = rows[0];
    if (!latest || (latest.temperature === null && latest.humidity === null))
      return null;
    return {
      temperatureC: latest.temperature,
      humidityPct: latest.humidity,
      observedAt: new Date(latest.observed_at).toISOString(),
      history: rows.reverse().map((row) => ({
        at: new Date(row.observed_at).toISOString(),
        temperatureC: row.temperature,
      })),
    };
  }

  private load(): Home {
    const row = this.ctx.storage.sql
      .exec<{ json: string }>("SELECT json FROM snapshot WHERE id = 1")
      .toArray()[0];
    if (!row) return emptyHome();
    const home: Home & { sources: { fx?: unknown } } = JSON.parse(row.json);
    delete home.sources.fx;
    home.sources.geocode ??= emptyHome().sources.geocode;
    return home;
  }

  private save(home: Home) {
    this.ctx.storage.sql.exec(
      "INSERT INTO snapshot (id, json) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json",
      JSON.stringify(home),
    );
  }

  savedLocation() {
    return this.load().location;
  }

  syncLocation(now: number, geocode: boolean) {
    return readLocationForSync(
      {
        read: () => this.load(),
        reserve: () => {
          const home = this.load();
          const ticket = reserveGeocode(home, now, true);
          if (ticket) this.save(home);
          return ticket;
        },
        finish: (ticket, value) =>
          this.finish(now, { geocode: { ticket, value } }),
      },
      now,
      geocode
        ? (location) =>
            getMunicipalityDetails(location, (url, init) =>
              fetch(url, { ...init, signal: AbortSignal.timeout(2500) }),
            )
        : undefined,
    );
  }

  locationObservedAt(): number | null {
    return this.load().location?.observedAt ?? null;
  }

  displayLocation(now: number, geocode: boolean) {
    return locationLabel(this.load(), now, geocode);
  }

  async weatherOffice(now: number) {
    const home = this.load();
    const { location, sources, weatherOffice } = home;
    if (!location || !isCurrentLocation(location, now)) return null;
    const geocode = presentCache(sources.geocode, "geocode", now);
    const office = jmaOfficeForMunicipality(
      "items" in geocode ? geocode.items.label : null,
    );
    if (office) return office;

    if (weatherOffice && now < weatherOffice.retryAt)
      return weatherOffice.office;
    const reservation = now + 15_000;
    home.weatherOffice = { office: null, retryAt: reservation };
    this.save(home);
    const label = await getMunicipality(location).catch(() => null);
    const current = this.load();
    if (current.weatherOffice?.retryAt !== reservation) return null;
    const resolved = jmaOfficeForMunicipality(label);
    current.weatherOffice = {
      office: resolved,
      retryAt: now + (label ? 24 * 60 : 30) * 60_000,
    };
    this.save(current);
    return resolved;
  }

  weatherOverview(areaCode: string, now: number) {
    const kv = this.ctx.storage.kv;
    return refreshWeatherSource(
      {
        read: () => kv.get<WeatherSourceEntry<WeatherOverview>>(overviewKey),
        write: (value) => kv.put(overviewKey, value),
      },
      now,
      (value) => Date.parse(value.reportedAt),
      (previous) => getWeatherOverview(areaCode, fetch, previous ?? undefined),
    );
  }

  weatherMap(now: number) {
    const storage = this.ctx.storage;
    const kv = storage.kv;
    return refreshWeatherSource<SurfaceWeatherMap>(
      {
        read: () => {
          const entry = kv.get<MapEntry>(mapKey);
          if (!entry) return undefined;
          const pngBase64 =
            entry.value && kv.get<string>(mapImageKey(entry.value.sourceId));
          return {
            ...entry,
            value:
              entry.value && pngBase64 ? { ...entry.value, pngBase64 } : null,
          };
        },
        write: (entry) =>
          storage.transactionSync(() => {
            const previous = kv.get<MapEntry>(mapKey)?.value;
            const next = entry.value;
            if (!next) {
              kv.put<MapEntry>(mapKey, { ...entry, value: null });
            } else {
              const { pngBase64, ...metadata } = next;
              if (previous?.sourceId !== next.sourceId)
                kv.put(mapImageKey(next.sourceId), pngBase64);
              kv.put<MapEntry>(mapKey, { ...entry, value: metadata });
            }
            if (previous && previous.sourceId !== next?.sourceId)
              kv.delete(mapImageKey(previous.sourceId));
          }),
      },
      now,
      (value) => Date.parse(value.observedAt),
      (previous) => getSurfaceWeatherMap(fetch, previous ?? undefined),
    );
  }

  updateLocation(update: LocationUpdate) {
    const home = this.load();
    const result = renewLocation(home, update);
    if (result === "updated") this.save(home);
    return result;
  }

  setManualLocation(update: LocationUpdate) {
    const home = this.load();
    renewLocation(home, {
      ...update,
      observedAt: Math.max(
        update.observedAt,
        (home.location?.observedAt ?? 0) + 1,
      ),
    });
    this.save(home);
  }

  frameRefreshGeneration(id: string, page: PageId = "home") {
    return this.ctx.storage.kv.get<string>(generationKey(id, page)) ?? null;
  }

  requestFrameRefresh(id: string, page: PageId = "home") {
    this.ctx.storage.kv.put(generationKey(id, page), crypto.randomUUID());
  }

  private basePageConfig(id: string): PageConfig {
    return (
      this.ctx.storage.kv.get<PageConfig>("pages:" + id) ?? defaultPageConfig
    );
  }

  pageConfig(id: string): PageConfig {
    const base = this.basePageConfig(id);
    const weather = this.ctx.storage.kv.get<WeatherSelection>(
      "page-weather:" + id,
    );
    return weather && weather.baseRevision === base.command?.revision
      ? { ...base, command: { page: "weather", revision: weather.revision } }
      : base;
  }

  updatePageConfig(id: string, config: PageConfig) {
    const previous = this.basePageConfig(id);
    if (
      previous.homeOnSchedule === config.homeOnSchedule &&
      previous.order.every((page, position) => page === config.order[position])
    )
      return;
    this.ctx.storage.kv.put("pages:" + id, {
      ...config,
      command: previous.command,
    });
  }

  selectPage(id: string, page: PageId) {
    const storage = this.ctx.storage;
    storage.transactionSync(() => {
      const previous = this.basePageConfig(id);
      const revision = crypto.randomUUID();
      if (page === "weather") {
        // A rolled-back Worker still reads the original page config and only
        // knows the seven original IDs.
        storage.kv.put<WeatherSelection>("page-weather:" + id, {
          revision,
          baseRevision: previous.command?.revision,
        });
        return;
      }
      storage.kv.delete("page-weather:" + id);
      storage.kv.put("pages:" + id, {
        ...previous,
        command: { page, revision },
      });
    });
  }

  reserve(
    now: number,
    enabled: Parameters<typeof reserveSources>[2],
    cycrioIdentity: string | null,
  ) {
    const home = this.load();
    const { dirty, tickets } = reserveSources(
      home,
      now,
      enabled,
      cycrioIdentity,
    );
    if (dirty) this.save(home);
    return { home, tickets };
  }

  finish(now: number, updates: SourceUpdates) {
    const home = this.load();
    if (finishSources(home, now, updates)) this.save(home);
    return home;
  }
}

function generationKey(id: string, page: PageId) {
  return "frame-generation:" + id + (page === "home" ? "" : ":" + page);
}
