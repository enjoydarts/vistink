import { sha256 } from "./frame.ts";
import { jstDate } from "./jst.ts";
import type { Location } from "./location.ts";
import { emptyMarketView } from "./market.ts";
import { getUpcoming, type CycrioConfig } from "./providers/cycrio.ts";
import type { MunicipalityDetails } from "./providers/heartrails.ts";
import { ProviderResponseError, type FetchJson } from "./providers/json.ts";
import {
  getLogo,
  type LogoCache,
  type LogoOutcome,
  type NormalizeLogo,
} from "./providers/logos.ts";
import { getForecast, presentWeather } from "./providers/open-meteo.ts";
import type { Dashboard, MarketView, Section } from "./render/model.ts";
import {
  telemetryDisplay,
  type TelemetrySteps,
} from "./render/telemetry-view.ts";
import {
  locationLabel,
  presentCache,
  type Home,
  type SourceUpdates,
} from "./storage/home.ts";
import type { HomeObject } from "./storage/home-object.ts";
import type { Telemetry } from "./telemetry.ts";

export interface LiveSources {
  home: {
    reserve(
      ...args: Parameters<HomeObject["reserve"]>
    ): Promise<ReturnType<HomeObject["reserve"]>>;
    finish(...args: Parameters<HomeObject["finish"]>): Promise<Home>;
  };
  openMeteoEnabled: boolean;
  market?(): Promise<MarketView>;
  reverseGeocode?(location: Location): Promise<MunicipalityDetails | null>;
  cycrio?: CycrioConfig;
  logos: LogoCache;
  normalizeLogo: NormalizeLogo;
  recordLogoCounts?(
    offered: number,
    normalized: number,
    outcomes: Partial<Record<LogoOutcome, number>>,
  ): void;
  fetcher?: FetchJson;
}

function mapSection<T, U>(
  section: Section<T>,
  project: (value: T) => U,
): Section<U> {
  return "items" in section
    ? { status: section.status, items: project(section.items) }
    : section;
}

export async function liveDashboard(
  services: LiveSources,
  telemetry: Telemetry,
  now: Date,
  steps?: TelemetrySteps,
): Promise<Dashboard> {
  const timestamp = now.getTime();
  const cycrio = services.cycrio;
  const signature = cycrio
    ? await sha256("cycrio-logo-v4\n" + cycrio.origin + "\n" + cycrio.token)
    : null;
  const { home, tickets } = await services.home.reserve(
    timestamp,
    {
      weather: services.openMeteoEnabled,
      cycrio: !!cycrio,
      geocode: !!services.reverseGeocode,
    },
    signature,
  );

  const [weather, market, geocode, renewals] = await Promise.all([
    tickets.weather && home.location
      ? getForecast(home.location, services.fetcher).catch(() => undefined)
      : undefined,
    services.market?.().catch(() => emptyMarketView("unavailable")),
    tickets.geocode && home.location
      ? services
          .reverseGeocode?.(home.location)
          .then((value) => value ?? { label: null, romanLabel: null })
          .catch(() => undefined)
      : undefined,
    tickets.cycrio && cycrio
      ? getUpcoming(cycrio, now, services.fetcher)
          .then(async (items) => {
            const outcomes: Partial<Record<LogoOutcome, number>> = {};
            const mapped = await Promise.all(
              items.map(async ({ id, logoUrl, ...item }) => ({
                ...item,
                logoPng: logoUrl
                  ? await getLogo(
                      logoUrl,
                      timestamp,
                      services.logos,
                      services.normalizeLogo,
                      services.fetcher,
                      (outcome) => {
                        outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
                      },
                    )
                  : undefined,
              })),
            );
            services.recordLogoCounts?.(
              items.filter((item) => item.logoUrl).length,
              mapped.filter((item) => item.logoPng).length,
              outcomes,
            );
            return mapped;
          })
          .catch((error) =>
            error instanceof ProviderResponseError &&
            (error.status === 401 || error.status === 403)
              ? null
              : undefined,
          )
      : undefined,
  ]);

  const updates: SourceUpdates = {};
  if (weather && tickets.weather)
    updates.weather = { ticket: tickets.weather, value: weather };
  if (geocode && tickets.geocode)
    updates.geocode = { ticket: tickets.geocode, value: geocode };
  if (renewals !== undefined && tickets.cycrio)
    updates.cycrio = { ticket: tickets.cycrio, value: renewals };
  const current =
    Object.keys(tickets).length === 0
      ? home
      : await services.home.finish(timestamp, updates);
  // A second configuration can invalidate an in-flight result. Never project renewals
  // from a different Cycrio credential, even during a rolling configuration change.
  const renewalsView =
    cycrio && current.cycrioIdentity === signature
      ? mapSection(
          presentCache(current.sources.cycrio, "cycrio", timestamp),
          (items) => items.filter((item) => item.date >= jstDate(now)),
        )
      : { status: "unconfigured" as const };
  return {
    renderedAt: now.toISOString(),
    location: locationLabel(current, timestamp, !!services.reverseGeocode),
    weather:
      current.location && services.openMeteoEnabled
        ? mapSection(
            presentCache(current.sources.weather, "weather", timestamp),
            (forecast) => presentWeather(forecast, now),
          )
        : { status: "unconfigured" },
    market: market ?? emptyMarketView("unconfigured"),
    renewals: renewalsView,
    ...telemetryDisplay(telemetry, steps),
  };
}
