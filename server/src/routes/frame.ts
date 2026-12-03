import { Hono, type Context } from "hono";
import { jstDate } from "../jst.ts";
import { authorizeDevice, authorizeLocation } from "../auth/device.ts";
import {
  encodeFrame,
  frameFormat,
  frameLength,
  sha256,
  verifiedFramePayload,
} from "../frame.ts";
import { dashboardHtml } from "../render/dashboard.ts";
import type { Dashboard } from "../render/model.ts";
import {
  readLocation,
  type LocationResult,
  type LocationUpdate,
} from "../location.ts";
import { readTelemetry, type Telemetry } from "../telemetry.ts";
import { firmwareResponse, otaVersion, type FirmwareAssets } from "../ota.ts";
import { studioApp, type StudioServices } from "./studio.ts";

export interface StoredFrame {
  semanticSha256: string;
  frameSha256: string;
  bytes: ArrayBuffer;
  renderedAt?: string;
}

export interface FrameServices {
  deviceTokens?: string;
  now(): Date;
  buildDashboard(telemetry: Telemetry, now: Date): Promise<Dashboard>;
  allowed(id: string): Promise<boolean>;
  read(id: string): Promise<StoredFrame | null>;
  write(id: string, stored: StoredFrame): Promise<void>;
  render(html: string): Promise<Uint8Array>;
  studio?: StudioServices;
  frameRefreshGeneration?(id: string): Promise<string | null>;
  firmware?: FirmwareAssets;
  location?: {
    tokenHash: string;
    allowed(): Promise<boolean>;
    write(update: LocationUpdate): Promise<LocationResult>;
  };
}

export const frameApp = new Hono<{ Bindings: FrameServices }>();
type FrameContext = Context<{ Bindings: FrameServices }>;

function recoverRenderTime(value: unknown, now: Date, day: string) {
  if (typeof value !== "string") return undefined;
  const previous = new Date(value);
  if (
    !Number.isFinite(previous.getTime()) ||
    previous > now ||
    jstDate(previous) !== day
  )
    return undefined;
  return previous.toISOString();
}

frameApp.use("*", async (context, next) => {
  await next();
  context.header("Cache-Control", "private, no-store, no-transform");
  context.header("X-Content-Type-Options", "nosniff");
});

frameApp.get("/healthz", (context) => context.json({ status: "ok" }));

async function deviceAccess(context: FrameContext, id: string) {
  if (!context.req.url.startsWith("https://"))
    return context.json({ error: "https_required" }, 403);
  const service = context.env;
  const auth = await authorizeDevice(
    id,
    context.req.header("authorization") ?? null,
    service.deviceTokens,
    service.location?.tokenHash,
  );
  if (auth === 401) {
    context.header("WWW-Authenticate", "Bearer");
    return context.json({ error: "authentication_required" }, 401);
  }
  if (auth === 403) return context.json({ error: "forbidden" }, 403);
  if (auth === 503) return context.json({ error: "unavailable" }, 503);
  if (!(await service.allowed(id))) {
    context.header("Retry-After", "60");
    return context.json({ error: "rate_limited" }, 429);
  }
  return null;
}

async function firmwareRequest(
  context: FrameContext,
  id: string,
  version?: string,
) {
  const assets = context.env.firmware;
  if (!assets) return context.notFound();
  try {
    const rejected = await deviceAccess(context, id);
    if (rejected) return rejected;
    if (version !== undefined && !otaVersion(version))
      return context.notFound();
    return (await firmwareResponse(assets, version)) ?? context.notFound();
  } catch {
    return context.json({ error: "unavailable" }, 503);
  }
}

frameApp.get("/v1/devices/:id/firmware/manifest", (context) =>
  firmwareRequest(context, context.req.param("id")),
);
frameApp.get("/v1/devices/:id/firmware/image/:version", (context) =>
  firmwareRequest(
    context,
    context.req.param("id"),
    context.req.param("version"),
  ),
);

frameApp.post("/v1/location", async (context) => {
  if (!context.req.url.startsWith("https://"))
    return context.json({ error: "https_required" }, 403);
  const service = context.env.location;
  if (!service) return context.notFound();
  try {
    if (
      !(await authorizeLocation(
        context.req.header("authorization") ?? null,
        service.tokenHash,
        context.env.deviceTokens,
      ))
    ) {
      context.header("WWW-Authenticate", "Bearer");
      return context.json({ error: "authentication_required" }, 401);
    }
    if (!(await service.allowed())) {
      context.header("Retry-After", "60");
      return context.json({ error: "rate_limited" }, 429);
    }
    const update = await readLocation(
      context.req.raw,
      context.env.now().getTime(),
    );
    if (!update) return context.json({ error: "invalid_location" }, 422);
    if ((await service.write(update)) === "conflict")
      return context.json({ error: "stale_location" }, 409);
    return context.body(null, 204);
  } catch {
    return context.json({ error: "unavailable" }, 503);
  }
});
frameApp.post("/v1/devices/:id/frame", async (context) => {
  const service = context.env;
  const id = context.req.param("id");
  try {
    const rejected = await deviceAccess(context, id);
    if (rejected) return rejected;
    const telemetry = await readTelemetry(context.req.raw);
    if (!telemetry) return context.json({ error: "invalid_telemetry" }, 422);

    const now = service.now();
    const [dashboard, generation] = await Promise.all([
      service.buildDashboard(telemetry, now),
      service.frameRefreshGeneration?.(id),
    ]);
    const day = jstDate(now);
    const canonicalTime = new Date(day + "T00:00:00+09:00").toISOString();
    // Includes displayed content and the layout. The local raster pipeline
    // revision covers font and color-conversion changes outside the HTML.
    const semanticSha256 = await sha256(
      "noto-jp-c2f3b4d/raster-v2\n" +
        (generation ? generation + "\n" : "") +
        dashboardHtml({ ...dashboard, renderedAt: canonicalTime }),
    );
    let frame = await service.read(id);
    if (
      !frame ||
      frame.semanticSha256 !== semanticSha256 ||
      !(await verifiedFramePayload(frame.bytes, frame.frameSha256))
    ) {
      // Repairing storage alone need not advance the dashboard clock or repaint
      // a device that already has the same valid image.
      const previousTime =
        frame?.semanticSha256 === semanticSha256
          ? recoverRenderTime(frame.renderedAt, now, day)
          : undefined;
      const renderedAt = previousTime ?? dashboard.renderedAt;
      const bytes = encodeFrame(
        await service.render(dashboardHtml({ ...dashboard, renderedAt })),
      ).buffer;
      frame = {
        bytes,
        semanticSha256,
        frameSha256: await sha256(bytes),
        renderedAt,
      };
      await service.write(id, frame);
    }
    if (telemetry.last_frame_sha256 === frame.frameSha256)
      return context.body(null, 204);
    return new Response(frame.bytes, {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(frameLength),
        "X-Frame-Format": frameFormat,
        "X-Frame-SHA256": frame.frameSha256,
      },
    });
  } catch {
    return context.json({ error: "unavailable" }, 503);
  }
});

frameApp.route("/", studioApp);
