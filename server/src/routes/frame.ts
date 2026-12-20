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
import {
  weatherOutlookHtml,
  weatherOutlookParts,
  type WeatherOutlook,
} from "../render/weather-outlook.ts";
import type { Dashboard } from "../render/model.ts";
import {
  defaultPageConfig,
  maxWeatherParts,
  pageOrder,
  pageRequest,
  targetPage,
  type MarketPageId,
  type PageConfig,
  type PageId,
} from "../pages.ts";
import {
  readLocation,
  type Location,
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

export interface AmbientReading {
  temperatureC: number | null;
  humidityPct: number | null;
  observedAt: string;
  history: { at: string; temperatureC: number | null }[];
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
  buildWeatherOutlook?(
    telemetry: Telemetry,
    now: Date,
    position: number,
    pageCount: number,
  ): Promise<WeatherOutlook>;
  allowed(id: string): Promise<boolean>;
  read(id: string, page?: PageId, part?: number): Promise<StoredFrame | null>;
  write(
    id: string,
    stored: StoredFrame,
    page?: PageId,
    part?: number,
  ): Promise<void>;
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
  ambientRead?: {
    tokenHash: string;
    allowed(): Promise<boolean>;
    read(now: number): Promise<AmbientReading | null>;
  };
  recordAmbient?(id: string, telemetry: Telemetry, now: number): Promise<void>;
  locationRead?: {
    tokenHash: string;
    additionalTokenHash?: string;
    ambientTokenHash?: string;
    allowed(): Promise<boolean>;
    read(): Promise<Location | null>;
  };
}

export const frameApp = new Hono<{ Bindings: FrameServices }>();
type FrameContext = Context<{ Bindings: FrameServices }>;

function recoverRenderTime(value: unknown, now: Date, day?: string) {
  if (typeof value !== "string") return undefined;
  const previous = new Date(value);
  if (
    !Number.isFinite(previous.getTime()) ||
    previous > now ||
    (day !== undefined && jstDate(previous) !== day)
  )
    return undefined;
  return previous.toISOString();
}

async function frameLayout(
  service: FrameServices,
  telemetry: Telemetry,
  now: Date,
  order: readonly PageId[],
  page: PageId,
  requestedPart: number | "last",
) {
  if (page === "weather") {
    const model = await service.buildWeatherOutlook?.(
      telemetry,
      now,
      order.indexOf(page) + 1,
      order.length,
    );
    if (!model) return null;
    const parts = weatherOutlookParts(model);
    if (!parts.length || parts.length > maxWeatherParts) return null;
    const part =
      requestedPart === "last"
        ? parts.length
        : Math.min(requestedPart, parts.length);
    return {
      part,
      parts: parts.length,
      renderedAt: model.renderedAt,
      html: (renderedAt: string) =>
        weatherOutlookHtml({ ...model, renderedAt }, parts, part),
    };
  }
  if (page === "home") {
    const model = await service.buildDashboard(telemetry, now);
    return {
      renderedAt: model.renderedAt,
      html: (renderedAt: string) => dashboardHtml({ ...model, renderedAt }),
    };
  }
  const model = await service.buildMarketDetail?.(
    telemetry,
    now,
    page,
    order.indexOf(page) + 1,
  );
  if (!model) return null;
  return {
    renderedAt: model.renderedAt,
    html: (renderedAt: string, semantic: boolean) =>
      marketDetailHtml(
        { ...model, renderedAt },
        { includeFetchTimes: !semantic, pageCount: order.length },
      ),
  };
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

frameApp.get("/v1/location", async (context) => {
  if (!context.req.url.startsWith("https://"))
    return context.json({ error: "https_required" }, 403);
  const service = context.env.locationRead;
  if (!service) return context.notFound();
  try {
    const authorization = context.req.header("authorization") ?? null;
    const writerHash = context.env.location?.tokenHash;
    const validReadToken = await Promise.all(
      [service.tokenHash, service.additionalTokenHash, service.ambientTokenHash]
        .filter((tokenHash): tokenHash is string => !!tokenHash)
        .map(
          async (tokenHash) =>
            tokenHash !== writerHash &&
            (await authorizeLocation(
              authorization,
              tokenHash,
              context.env.deviceTokens,
            )),
        ),
    ).then((results) => results.some(Boolean));
    if (!validReadToken) {
      context.header("WWW-Authenticate", "Bearer");
      return context.json({ error: "authentication_required" }, 401);
    }
    if (!(await service.allowed())) {
      context.header("Retry-After", "60");
      return context.json({ error: "rate_limited" }, 429);
    }
    const location = await service.read();
    if (!location) return context.notFound();
    return context.json({
      latitude: location.latitude,
      longitude: location.longitude,
      label: location.label,
      observedAt: new Date(location.observedAt).toISOString(),
    });
  } catch {
    return context.json({ error: "unavailable" }, 503);
  }
});

frameApp.get("/v1/ambient", async (context) => {
  if (!context.req.url.startsWith("https://"))
    return context.json({ error: "https_required" }, 403);
  const service = context.env.ambientRead;
  if (!service) return context.notFound();
  try {
    if (
      service.tokenHash === context.env.location?.tokenHash ||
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
    const reading = await service.read(context.env.now().getTime());
    return reading ? context.json(reading) : context.notFound();
  } catch {
    return context.json({ error: "unavailable" }, 503);
  }
});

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
    // Sensor readings are measured by the device immediately before submission.
    // The protocol has no device observation clock; the server receipt is used.
    await service
      .recordAmbient?.(id, telemetry, now.getTime())
      .catch(() => undefined);
    const config =
      (!requested.legacy && (await service.pageConfig?.(id))) ||
      defaultPageConfig;
    const weather = requested.weather && !!service.buildWeatherOutlook;
    if (!weather && requested.page === "weather")
      return context.json({ error: "invalid_page" }, 422);
    const order = pageOrder(config.order, weather);
    const { page, revision } = targetPage({ ...requested, weather }, config);
    const [layout, generation] = await Promise.all([
      frameLayout(
        service,
        telemetry,
        now,
        order,
        page,
        revision ? 1 : requested.part,
      ),
      service.frameRefreshGeneration?.(id, page),
    ]);
    if (!layout) return context.json({ error: "unavailable" }, 503);
    const { html: makeHtml, part, parts } = layout;
    // Midnight alone should not regenerate a weather page. Its footer clock
    // records the last render, alongside the independent JMA source times.
    const day = page === "weather" ? undefined : jstDate(now);
    const canonicalTime = new Date(
      (day ?? "1970-01-01") + "T00:00:00+09:00",
    ).toISOString();
    // Includes displayed content and the layout. The local raster pipeline
    // revision covers font and color-conversion changes outside the HTML.
    const semanticSha256 = await sha256(
      "noto-jp-c2f3b4d/raster-v2\n" +
        (generation ? generation + "\n" : "") +
        makeHtml(canonicalTime, true),
    );
    let frame = await service.read(id, page, part);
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
      const renderedAt = previousTime ?? layout.renderedAt;
      const bytes = encodeFrame(
        await service.render(makeHtml(renderedAt, false)),
      ).buffer;
      frame = {
        bytes,
        semanticSha256,
        frameSha256: await sha256(bytes),
        renderedAt,
      };
      await service.write(id, frame, page, part);
    }
    const headers = new Headers();
    if (!requested.legacy) {
      headers.set("X-Frame-Page", page);
      headers.set("X-Vistink-Page-Order", order.join(","));
      if (revision) headers.set("X-Vistink-Page-Selection", revision);
      if (part !== undefined)
        headers.set("X-Vistink-Weather-Parts", `${part}/${parts}`);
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
