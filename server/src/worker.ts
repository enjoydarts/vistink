import { registeredDeviceIds } from "./auth/device.ts";
import { fixtureDashboard } from "../fixtures/frame.ts";
import { fixtureMarketDetail } from "../fixtures/market-detail.ts";
import { fixtureWeatherOutlook } from "../fixtures/weather-outlook.ts";
import { studioAuth } from "./auth/studio.ts";
import { readBounded } from "./body.ts";
import { publicBrandResponse } from "./brand-assets.ts";
import { hashPattern } from "./frame.ts";
import { liveDashboard } from "./live-dashboard.ts";
import {
  marketCredentialIdentity,
  marketHistoryKey,
  marketSnapshotKey,
  type MarketHistoryEntry,
  type MarketSnapshot,
} from "./market-refresh.ts";
import { presentMarket } from "./market-view.ts";
import { emptyMarketView, type MarketId } from "./market.ts";
import type { FirmwareAssets } from "./ota.ts";
import { marketPageId } from "./pages.ts";
import { historyWindow } from "./providers/eodhd.ts";
import { getMunicipalityDetails } from "./providers/heartrails.ts";
import { maxLogoPngBytes, type CachedLogo } from "./providers/logos.ts";
import type { FetchJson } from "./providers/json.ts";
import { frameApp } from "./routes/frame.ts";
import { cloudRenderer } from "./render/browser-run.ts";
import { height, width } from "./render/dashboard.ts";
import type { MarketDetail } from "./render/market-detail.ts";
import {
  readTelemetrySteps,
  telemetryDisplay,
} from "./render/telemetry-view.ts";
import { kvFrames } from "./storage/frames.ts";
import { emptyWeatherSource } from "./storage/weather-cache.ts";
export { HomeObject } from "./storage/home-object.ts";
export { MarketObject } from "./storage/market-object.ts";

type WorkerEnv = VistinkWorkerEnv & {
  VISTINK_FIRMWARE?: FirmwareAssets;
  VISTINK_LOCATION_READ_TOKEN_SHA256?: string;
  VISTINK_PIXOVUE_LOCATION_READ_TOKEN_SHA256?: string;
  VISTINK_AMBIENT_READ_TOKEN_SHA256?: string;
  VISTINK_AMBIENT_DEVICE_ID?: string;
  EODHD_API_TOKEN?: string;
};

function marketBindings(env: WorkerEnv) {
  const token = env.EODHD_API_TOKEN?.trim();
  if (
    env.VISTINK_DATA_MODE !== "live" ||
    env.VISTINK_EODHD !== "enabled" ||
    !token ||
    !env.VISTINK_MARKET
  )
    return;
  return { token, object: env.VISTINK_MARKET.getByName("market") };
}

function presentHistory(
  entry: MarketHistoryEntry | null,
  id: MarketId,
  now: number,
): MarketDetail["history"] {
  if (!entry?.history || entry.fetchedAt === null)
    return { status: "unavailable" };
  const { from, to } = historyWindow(id, now);
  const points = entry.history.points.filter(
    ({ date }) => date >= from && date <= to,
  );
  if (points.length === 0) return { status: "unavailable" };
  return {
    status:
      entry.status === "stale" || now - entry.fetchedAt > 36 * 3_600_000
        ? "stale"
        : "ready",
    items: { from, to, points, fetchedAt: entry.fetchedAt },
  };
}

async function requestRenderer(
  env: VistinkWorkerEnv,
  path: "render" | "logo",
  contentType: string,
  body: string | Uint8Array<ArrayBuffer>,
  resultType: string,
  maximum: number,
  signal: AbortSignal,
) {
  if (!env.VISTINK_RENDERER_TOKEN) throw new Error("Renderer unavailable");
  const port = Number(env.VISTINK_RENDERER_PORT);
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error("Invalid renderer port");
  const response = await fetch(`http://127.0.0.1:${port}/${path}`, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + env.VISTINK_RENDERER_TOKEN,
      "Content-Type": contentType,
    },
    body,
    redirect: "manual",
    signal,
  });
  if (
    response.status !== 200 ||
    response.headers.get("content-type") !== resultType
  ) {
    await response.body?.cancel();
    throw new Error("Renderer unavailable");
  }
  return readBounded(response.body, maximum);
}

export default {
  async scheduled(event: ScheduledController, env: WorkerEnv) {
    const bindings = marketBindings(env);
    if (!bindings) return;
    if (event.cron === "0 * * * *")
      await bindings.object.refresh(event.scheduledTime);
    if (event.cron === "0 23 * * *" && env.VISTINK_EODHD_HISTORY === "enabled")
      await bindings.object.refreshHistory(event.scheduledTime);
  },

  fetch(request: Request, env: WorkerEnv) {
    const brand = publicBrandResponse(request);
    if (brand) return brand;
    const mode = env.VISTINK_DATA_MODE;
    const deadline = AbortSignal.timeout(15_000);
    const browser = env.VISTINK_BROWSER
      ? cloudRenderer(env.VISTINK_BROWSER, deadline)
      : undefined;
    const withinDeadline = (signal?: AbortSignal | null) =>
      signal ? AbortSignal.any([deadline, signal]) : deadline;
    const fetchWithinDeadline: FetchJson = (url, init) =>
      fetch(url, { ...init, signal: withinDeadline(init?.signal) });
    const homeBinding = mode === "live" ? env.VISTINK_HOME : undefined;
    const home = homeBinding?.getByName("home");
    const locationLimit = env.VISTINK_LOCATION_LIMIT;
    const locationReadTokenHash = env.VISTINK_LOCATION_READ_TOKEN_SHA256;
    const pixovueLocationReadTokenHash =
      env.VISTINK_PIXOVUE_LOCATION_READ_TOKEN_SHA256;
    const ambientTokenHash = env.VISTINK_AMBIENT_READ_TOKEN_SHA256;
    const devices = registeredDeviceIds(env.VISTINK_DEVICE_TOKEN_SHA256S);
    const ambientId =
      env.VISTINK_AMBIENT_DEVICE_ID &&
      devices.includes(env.VISTINK_AMBIENT_DEVICE_ID)
        ? env.VISTINK_AMBIENT_DEVICE_ID
        : devices.length === 1 && !env.VISTINK_AMBIENT_DEVICE_ID
          ? devices[0]
          : undefined;
    const ambientEnabled =
      ambientTokenHash && hashPattern.test(ambientTokenHash);
    const openMeteoEnabled = env.VISTINK_OPEN_METEO === "noncommercial";
    const reverseGeocodingEnabled =
      env.VISTINK_REVERSE_GEOCODER === "heartrails";
    const market = marketBindings(env);
    const historyEnabled = !!market && env.VISTINK_EODHD_HISTORY === "enabled";
    let marketIdentity: Promise<string> | undefined;
    const readMarket = market
      ? async () =>
          env.VISTINK_KV.get<MarketSnapshot>(
            marketSnapshotKey(
              await (marketIdentity ??= marketCredentialIdentity(market.token)),
            ),
            "json",
          )
      : undefined;
    const readHistory =
      market && historyEnabled
        ? async (id: MarketId) =>
            env.VISTINK_KV.get<MarketHistoryEntry>(
              marketHistoryKey(
                await (marketIdentity ??= marketCredentialIdentity(
                  market.token,
                )),
                id,
              ),
              "json",
            )
        : undefined;
    const studio =
      home &&
      studioAuth(
        env.VISTINK_STUDIO_ORIGIN ?? "",
        env.VISTINK_ACCESS_ISSUER ?? "",
        env.VISTINK_ACCESS_AUDIENCE ?? "",
      );
    const response = frameApp.fetch(request, {
      deviceTokens:
        mode === "fixture" || home
          ? env.VISTINK_DEVICE_TOKEN_SHA256S
          : undefined,
      firmware: env.VISTINK_FIRMWARE,
      studio:
        home && studio && locationLimit
          ? {
              ...studio,
              openMeteoEnabled,
              reverseGeocodingEnabled,
              market: readMarket,
              marketUsage: market
                ? () => market.object.readUsageSummary()
                : undefined,
              refreshMarketUsage: market
                ? () => market.object.refreshUsage()
                : undefined,
              allowed: async () =>
                (await locationLimit.limit({ key: "studio" })).success,
              locationObservedAt: () => home.locationObservedAt(),
              updateLocation: (update) => home.setManualLocation(update),
              requestRefresh: (id, page) => home.requestFrameRefresh(id, page),
              pages: {
                read: (id) => home.pageConfig(id),
                update: (id, config) => home.updatePageConfig(id, config),
                select: (id, page) => home.selectPage(id, page),
              },
              marketHistory: readHistory,
            }
          : undefined,
      frameRefreshGeneration:
        home && studio
          ? (id, page) => home.frameRefreshGeneration(id, page)
          : undefined,
      pageConfig: home && studio ? (id) => home.pageConfig(id) : undefined,
      now: () => new Date(),
      allowed: async (id) =>
        (await env.VISTINK_FRAME_LIMIT.limit({ key: id })).success,
      ...kvFrames(env.VISTINK_KV),
      buildWeatherOutlook: async (telemetry, now, position, pageCount) => {
        const steps = readTelemetrySteps(env.VISTINK_TELEMETRY_STEPS);
        const { device } = telemetryDisplay(telemetry, steps);
        if (mode === "fixture")
          return { ...fixtureWeatherOutlook(now, position, pageCount), device };
        if (!homeBinding || !home) throw new Error("Data source disabled");
        const time = now.getTime();
        const map = homeBinding.getByName("jma:map").weatherMap(time);
        const overview = async () => {
          const office = reverseGeocodingEnabled
            ? await home.weatherOffice(time).catch(() => null)
            : null;
          return {
            areaUnknown: office === null,
            overview: office
              ? await homeBinding
                  .getByName("jma:office:" + office)
                  .weatherOverview(office, time)
                  .catch(() => emptyWeatherSource<never>(true))
              : emptyWeatherSource<never>(),
          };
        };
        const [mapResult, region] = await Promise.all([
          map.catch(() => emptyWeatherSource<never>(true)),
          overview(),
        ]);
        return {
          ...region,
          device,
          map: mapResult,
          position,
          pageCount,
          renderedAt: now.toISOString(),
        };
      },
      buildMarketDetail: async (telemetry, now, page, position) => {
        const steps = readTelemetrySteps(env.VISTINK_TELEMETRY_STEPS);
        const id = marketPageId(page);
        if (mode === "fixture") {
          return fixtureMarketDetail(
            fixtureDashboard(telemetry, now, steps),
            id,
            position,
          );
        }
        if (!home) throw new Error("Data source disabled");
        const time = now.getTime();
        const [location, snapshot, history] = await Promise.all([
          home.displayLocation(time, reverseGeocodingEnabled),
          readMarket?.().catch(() => null) ?? null,
          readHistory?.(id).catch(() => null) ?? null,
        ]);
        return {
          id,
          position,
          renderedAt: now.toISOString(),
          location,
          device: telemetryDisplay(telemetry, steps).device,
          quote: (readMarket
            ? presentMarket(snapshot, time)
            : emptyMarketView("unconfigured"))[id],
          quoteFetchedAt: snapshot?.quotes[id]?.fetchedAt ?? null,
          history: readHistory
            ? presentHistory(history, id, time)
            : { status: "unconfigured" },
        };
      },
      buildDashboard: async (telemetry, now) => {
        const steps = readTelemetrySteps(env.VISTINK_TELEMETRY_STEPS);
        if (mode === "fixture") return fixtureDashboard(telemetry, now, steps);
        if (!home) throw new Error("Data source disabled");
        return liveDashboard(
          {
            home,
            fetcher: fetchWithinDeadline,
            reverseGeocode: reverseGeocodingEnabled
              ? (location) =>
                  getMunicipalityDetails(location, fetchWithinDeadline)
              : undefined,
            openMeteoEnabled,
            market: readMarket
              ? async () => presentMarket(await readMarket(), now.getTime())
              : undefined,
            cycrio:
              env.VISTINK_CYCRIO_TOKEN && env.VISTINK_CYCRIO_ORIGIN
                ? {
                    origin: env.VISTINK_CYCRIO_ORIGIN,
                    token: env.VISTINK_CYCRIO_TOKEN,
                  }
                : undefined,
            logos: {
              read: (id) =>
                env.VISTINK_KV.get<CachedLogo>("logo:" + id, "json"),
              write: (id, entry) =>
                env.VISTINK_KV.put("logo:" + id, JSON.stringify(entry), {
                  expirationTtl: 172_800,
                }),
            },
            recordLogoCounts: (offered, normalized, outcomes) =>
              console.info(
                JSON.stringify({
                  event: "cycrio_logo_refresh",
                  offered,
                  normalized,
                  outcomes,
                }),
              ),
            normalizeLogo: (body, type, signal) => {
              const deadline = withinDeadline(signal);
              return browser
                ? browser.renderLogo(body, type, deadline)
                : requestRenderer(
                    env,
                    "logo",
                    type,
                    body,
                    "image/png",
                    maxLogoPngBytes,
                    deadline,
                  );
            },
          },
          telemetry,
          now,
          steps,
        );
      },
      location:
        home && locationLimit && env.VISTINK_LOCATION_TOKEN_SHA256
          ? {
              tokenHash: env.VISTINK_LOCATION_TOKEN_SHA256,
              allowed: async () =>
                (await locationLimit.limit({ key: "home" })).success,
              write: (update) => home.updateLocation(update),
            }
          : undefined,
      recordAmbient:
        home && ambientEnabled && ambientId
          ? async (id, telemetry, now) => {
              if (id === ambientId)
                await home.recordAmbient(
                  id,
                  now,
                  telemetry.temperature_c,
                  telemetry.humidity_percent,
                );
            }
          : undefined,
      ambientRead:
        home && locationLimit && ambientTokenHash && ambientEnabled && ambientId
          ? {
              tokenHash: ambientTokenHash,
              allowed: async () =>
                (await locationLimit.limit({ key: "ambient-read" })).success,
              read: (now) => home.readAmbient(ambientId, now),
            }
          : undefined,
      locationRead:
        home &&
        locationLimit &&
        ((locationReadTokenHash && hashPattern.test(locationReadTokenHash)) ||
          (pixovueLocationReadTokenHash &&
            hashPattern.test(pixovueLocationReadTokenHash)) ||
          ambientEnabled)
          ? {
              tokenHash:
                locationReadTokenHash && hashPattern.test(locationReadTokenHash)
                  ? locationReadTokenHash
                  : pixovueLocationReadTokenHash &&
                      hashPattern.test(pixovueLocationReadTokenHash)
                    ? pixovueLocationReadTokenHash
                    : ambientTokenHash!,
              additionalTokenHash:
                locationReadTokenHash && hashPattern.test(locationReadTokenHash)
                  ? pixovueLocationReadTokenHash &&
                    hashPattern.test(pixovueLocationReadTokenHash)
                    ? pixovueLocationReadTokenHash
                    : undefined
                  : undefined,
              ambientTokenHash: ambientEnabled ? ambientTokenHash : undefined,
              allowed: async () =>
                (await locationLimit.limit({ key: "home-read" })).success,
              read: () =>
                home.syncLocation(Date.now(), reverseGeocodingEnabled),
            }
          : undefined,
      render: (html) =>
        browser
          ? browser.renderFrame(html)
          : requestRenderer(
              env,
              "render",
              "text/html; charset=utf-8",
              html,
              "application/octet-stream",
              width * height,
              deadline,
            ),
    });
    return Promise.resolve(response).finally(() => browser?.close());
  },
};
