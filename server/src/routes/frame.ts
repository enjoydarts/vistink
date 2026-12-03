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
import {
  marketDetailHtml,
  type MarketDetail,
} from "../render/market-detail.ts";
import type { Dashboard } from "../render/model.ts";
import {
  defaultPageConfig,
  pageRequest,
  targetPage,
  type MarketPageId,
  type PageConfig,
  type PageId,
} from "../pages.ts";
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
  buildMarketDetail?(
    telemetry: Telemetry,
    now: Date,
    page: MarketPageId,
    position: number,
  ): Promise<MarketDetail>;
  allowed(id: string): Promise<boolean>;
  read(id: string, page?: PageId): Promise<StoredFrame | null>;
  write(id: string, stored: StoredFrame, page?: PageId): Promise<void>;
  render(html: string): Promise<Uint8Array>;
  studio?: StudioServices;
  frameRefreshGeneration?(id: string, page: PageId): Promise<string | null>;
  pageConfig?(id: string): Promise<PageConfig>;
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
    const requested = pageRequest(new URL(context.req.url).searchParams);
    if (!requested) return context.json({ error: "invalid_page" }, 422);
    const telemetry = await readTelemetry(context.req.raw);
    if (!telemetry) return context.json({ error: "invalid_telemetry" }, 422);

    const now = service.now();
    const config =
      (!requested.legacy && (await service.pageConfig?.(id))) ||
      defaultPageConfig;
    const { page, revision } = targetPage(requested, config);
    const [model, generation] = await Promise.all([
      page === "home"
        ? service.buildDashboard(telemetry, now)
        : service.buildMarketDetail?.(
            telemetry,
            now,
            page,
            config.order.indexOf(page) + 1,
          ),
      service.frameRefreshGeneration?.(id, page),
    ]);
    if (!model) return context.json({ error: "unavailable" }, 503);
    const makeHtml = (renderedAt: string, semantic: boolean) =>
      "weather" in model
        ? dashboardHtml({ ...model, renderedAt })
        : marketDetailHtml(
            { ...model, renderedAt },
            { includeFetchTimes: !semantic },
          );
    const day = jstDate(now);
    const canonicalTime = new Date(day + "T00:00:00+09:00").toISOString();
    // Includes displayed content and the layout. The local raster pipeline
    // revision covers font and color-conversion changes outside the HTML.
    const semanticSha256 = await sha256(
      "noto-jp-c2f3b4d/raster-v2\n" +
        (generation ? generation + "\n" : "") +
        makeHtml(canonicalTime, true),
    );
    let frame = await service.read(id, page);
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
      const renderedAt = previousTime ?? model.renderedAt;
      const bytes = encodeFrame(
        await service.render(makeHtml(renderedAt, false)),
      ).buffer;
      frame = {
        bytes,
        semanticSha256,
        frameSha256: await sha256(bytes),
        renderedAt,
      };
      await service.write(id, frame, page);
    }
    const headers = new Headers();
    if (!requested.legacy) {
      headers.set("X-Frame-Page", page);
      headers.set("X-Vistink-Page-Order", config.order.join(","));
      if (revision) headers.set("X-Vistink-Page-Selection", revision);
    }
    if (
      requested.displayed === page &&
      telemetry.last_frame_sha256 === frame.frameSha256
    )
      return new Response(null, { status: 204, headers });
    headers.set("Content-Type", "application/octet-stream");
    headers.set("Content-Length", String(frameLength));
    headers.set("X-Frame-Format", frameFormat);
    headers.set("X-Frame-SHA256", frame.frameSha256);
    return new Response(frame.bytes, { headers });
  } catch {
    return context.json({ error: "unavailable" }, 503);
  }
});

frameApp.route("/", studioApp);
