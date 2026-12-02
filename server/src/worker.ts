import { fixtureDashboard } from "../fixtures/frame.ts";
import { readBounded } from "./body.ts";
import { liveDashboard } from "./live-dashboard.ts";
import { maxLogoPngBytes, type CachedLogo } from "./providers/logos.ts";
import { frameApp } from "./routes/frame.ts";
import { height, width } from "./render/dashboard.ts";
import { kvFrames } from "./storage/frames.ts";
export { HomeObject } from "./storage/home-object.ts";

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
  fetch(request: Request, env: VistinkWorkerEnv) {
    const mode = env.VISTINK_DATA_MODE;
    const deadline = AbortSignal.timeout(15_000);
    const withinDeadline = (signal?: AbortSignal | null) =>
      signal ? AbortSignal.any([deadline, signal]) : deadline;
    const home =
      mode === "live" ? env.VISTINK_HOME.getByName("home") : undefined;
    return frameApp.fetch(request, {
      deviceTokens:
        mode === "fixture" || home
          ? env.VISTINK_DEVICE_TOKEN_SHA256S
          : undefined,
      now: () => new Date(),
      allowed: async (id) =>
        (await env.VISTINK_FRAME_LIMIT.limit({ key: id })).success,
      ...kvFrames(env.VISTINK_KV),
      buildDashboard: async (telemetry, now) => {
        if (mode === "fixture") return fixtureDashboard(telemetry, now);
        if (!home) throw new Error("Data source disabled");
        return liveDashboard(
          {
            home,
            fetcher: (url, init) =>
              fetch(url, { ...init, signal: withinDeadline(init?.signal) }),
            openMeteoEnabled: env.VISTINK_OPEN_METEO === "noncommercial",
            cycrio: env.VISTINK_CYCRIO_TOKEN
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
            normalizeLogo: (body, type, signal) =>
              requestRenderer(
                env,
                "logo",
                type,
                body,
                "image/png",
                maxLogoPngBytes,
                withinDeadline(signal),
              ),
          },
          telemetry,
          now,
        );
      },
      location:
        home && env.VISTINK_LOCATION_TOKEN_SHA256
          ? {
              tokenHash: env.VISTINK_LOCATION_TOKEN_SHA256,
              allowed: async () =>
                (await env.VISTINK_LOCATION_LIMIT.limit({ key: "home" }))
                  .success,
              write: (update) => home.updateLocation(update),
            }
          : undefined,
      render: (html) =>
        requestRenderer(
          env,
          "render",
          "text/html; charset=utf-8",
          html,
          "application/octet-stream",
          width * height,
          deadline,
        ),
    });
  },
};
