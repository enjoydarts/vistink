import { fixtureDashboard } from "../fixtures/frame.ts";
import { studioAuth } from "./auth/studio.ts";
import { readBounded } from "./body.ts";
import { liveDashboard } from "./live-dashboard.ts";
import type { FirmwareAssets } from "./ota.ts";
import { getMunicipality } from "./providers/heartrails.ts";
import { maxLogoPngBytes, type CachedLogo } from "./providers/logos.ts";
import type { FetchJson } from "./providers/json.ts";
import { frameApp } from "./routes/frame.ts";
import { cloudRenderer } from "./render/browser-run.ts";
import { height, width } from "./render/dashboard.ts";
import { readTelemetrySteps } from "./render/telemetry-view.ts";
import { kvFrames } from "./storage/frames.ts";
export { HomeObject } from "./storage/home-object.ts";

type WorkerEnv = VistinkWorkerEnv & { VISTINK_FIRMWARE?: FirmwareAssets };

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
  fetch(request: Request, env: WorkerEnv) {
    const mode = env.VISTINK_DATA_MODE;
    const deadline = AbortSignal.timeout(15_000);
    const browser = env.VISTINK_BROWSER
      ? cloudRenderer(env.VISTINK_BROWSER, deadline)
      : undefined;
    const withinDeadline = (signal?: AbortSignal | null) =>
      signal ? AbortSignal.any([deadline, signal]) : deadline;
    const fetchWithinDeadline: FetchJson = (url, init) =>
      fetch(url, { ...init, signal: withinDeadline(init?.signal) });
    const home =
      mode === "live" ? env.VISTINK_HOME?.getByName("home") : undefined;
    const locationLimit = env.VISTINK_LOCATION_LIMIT;
    const openMeteoEnabled = env.VISTINK_OPEN_METEO === "noncommercial";
    const reverseGeocodingEnabled =
      env.VISTINK_REVERSE_GEOCODER === "heartrails";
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
              allowed: async () =>
                (await locationLimit.limit({ key: "studio" })).success,
              locationObservedAt: () => home.locationObservedAt(),
              updateLocation: (update) => home.setManualLocation(update),
              requestRefresh: (id) => home.requestFrameRefresh(id),
            }
          : undefined,
      frameRefreshGeneration:
        home && studio ? (id) => home.frameRefreshGeneration(id) : undefined,
      now: () => new Date(),
      allowed: async (id) =>
        (await env.VISTINK_FRAME_LIMIT.limit({ key: id })).success,
      ...kvFrames(env.VISTINK_KV),
      buildDashboard: async (telemetry, now) => {
        const steps = readTelemetrySteps(env.VISTINK_TELEMETRY_STEPS);
        if (mode === "fixture") return fixtureDashboard(telemetry, now, steps);
        if (!home) throw new Error("Data source disabled");
        return liveDashboard(
          {
            home,
            fetcher: fetchWithinDeadline,
            reverseGeocode: reverseGeocodingEnabled
              ? (location) => getMunicipality(location, fetchWithinDeadline)
              : undefined,
            openMeteoEnabled,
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
