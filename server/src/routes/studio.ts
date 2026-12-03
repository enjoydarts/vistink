import { Hono, type Context } from "hono";
import { html } from "hono/html";
import { registeredDeviceIds } from "../auth/device.ts";
import { readBounded } from "../body.ts";
import { verifiedFramePayload } from "../frame.ts";
import { locationFields, type LocationUpdate } from "../location.ts";
import { height, width } from "../render/dashboard.ts";
import { palette } from "../render/palette.ts";
import type { FrameServices } from "./frame.ts";

export interface StudioServices {
  origin: string;
  openMeteoEnabled?: boolean;
  reverseGeocodingEnabled?: boolean;
  verify(assertion: string): Promise<boolean>;
  allowed(): Promise<boolean>;
  locationObservedAt(): Promise<number | null>;
  updateLocation(update: LocationUpdate): Promise<void>;
  requestRefresh(id: string): Promise<void>;
}

type StudioEnv = {
  Bindings: FrameServices;
  Variables: { studio: StudioServices };
};
type StudioContext = Context<StudioEnv>;
const locationClock = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
export const studioApp = new Hono<StudioEnv>();
studioApp.onError((_error, context) =>
  context.json({ error: "unavailable" }, 503),
);

async function studioAccess(context: StudioContext, studio: StudioServices) {
  const assertion = context.req.header("cf-access-jwt-assertion");
  if (!assertion || !(await studio.verify(assertion)))
    return context.json({ error: "authentication_required" }, 401);
  if (
    context.req.method === "POST" &&
    context.req.header("origin") !== studio.origin
  )
    return context.json({ error: "forbidden" }, 403);
  if (!(await studio.allowed())) {
    context.header("Retry-After", "60");
    return context.json({ error: "rate_limited" }, 429);
  }
  return null;
}

function studioService(context: StudioContext) {
  const studio = context.env.studio;
  return studio && new URL(context.req.url).origin === studio.origin
    ? studio
    : null;
}

function previewPath(id: string) {
  return "/v1/devices/" + encodeURIComponent(id) + "/preview";
}

function studioResponse(context: StudioContext) {
  const nonce = crypto.randomUUID();
  context.header(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'nonce-" +
      nonce +
      "'; script-src 'nonce-" +
      nonce +
      "'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  );
  context.header("Referrer-Policy", "same-origin");
  return nonce;
}

function layout(nonce: string, content: ReturnType<typeof html>) {
  return html`<!doctype html>
    <html lang="ja">
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>Vistink Studio</title>
      <style nonce="${nonce}">
        :root {
          color-scheme: light;
          font:
            16px/1.6 system-ui,
            sans-serif;
          color: #181b1c;
          background: #f3f1eb;
        }
        body {
          margin: 0;
        }
        main {
          width: min(50rem, calc(100% - 2rem));
          margin: 2.5rem auto;
          overflow-wrap: anywhere;
        }
        h1 {
          font-size: clamp(1.6rem, 4vw, 2rem);
          letter-spacing: -0.025em;
        }
        h2 {
          font-size: 1.1rem;
          margin-top: 0;
        }
        section {
          padding: 1rem;
          margin: 1rem 0;
          background: #fff;
          border: 1px solid #d9d9ce;
          border-radius: 0.65rem;
        }
        canvas {
          display: block;
          width: 100%;
          height: auto;
          border: 1px solid #d9d9ce;
          box-sizing: border-box;
        }
        .coordinates {
          display: grid;
          gap: 0.65rem 1rem;
          grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
        }
        label {
          display: block;
        }
        input,
        button {
          font: inherit;
          box-sizing: border-box;
          border: 1px solid #797c73;
          border-radius: 0.3rem;
          padding: 0.4rem 0.55rem;
        }
        input {
          display: block;
          width: 100%;
        }
        button {
          margin-top: 0.7rem;
          background: #253c32;
          border-color: #253c32;
          color: white;
          cursor: pointer;
        }
        a {
          color: #253c32;
        }
        [role="status"] {
          padding-left: 0.75rem;
          border-left: 3px solid #257049;
        }
      </style>
      <main>
        <h1>Vistink Studio</h1>
        ${content}
      </main>
    </html>`;
}

function previewPage(
  context: StudioContext,
  id: string,
  payload: Uint8Array | null,
  observedAt: number | null | undefined,
) {
  const nonce = studioResponse(context);
  const path = previewPath(id);
  const saved = context.req.query("saved");
  const locationDate = observedAt == null ? null : new Date(observedAt);
  const message =
    saved === "location"
      ? "地点を保存しました。"
      : saved === "refresh"
        ? "次回のフレーム取得で再生成します。"
        : null;
  return context.html(
    layout(
      nonce,
      html`
        <p><a href="/">端末一覧</a> / ${id}</p>
        ${message ? html`<p role="status">${message}</p>` : ""}
        <section aria-labelledby="frame-heading">
          <h2 id="frame-heading">最新生成フレーム</h2>
          ${
            payload
              ? html`
                  <canvas
                    id="frame"
                    width="${width}"
                    height="${height}"
                    role="img"
                    aria-label="最新生成フレーム"
                    data-packed="${Buffer.from(payload).toString("base64")}"
                  ></canvas>
                  ${
                    context.var.studio.openMeteoEnabled
                      ? html`<p>
                          天気データの出典
                          <a href="https://open-meteo.com/">Open-Meteo</a>
                          （表示用に加工・<a
                            href="https://creativecommons.org/licenses/by/4.0/"
                            >CC BY 4.0</a
                          >）
                        </p>`
                      : ""
                  }
                  ${
                    context.var.studio.reverseGeocodingEnabled
                      ? html`<p>
                          地点名の出典
                          <a href="https://nlftp.mlit.go.jp/isj/"
                            >「位置参照情報ダウンロードサービス」（国土交通省）</a
                          >を加工して作成
                        </p>`
                      : ""
                  }
                  <script nonce="${nonce}">
                    const canvas = document.getElementById("frame");
                    const context = canvas.getContext("2d");
                    const image = context.createImageData(
                      canvas.width,
                      canvas.height,
                    );
                    const packed = atob(canvas.dataset.packed);
                    const palette = ${JSON.stringify(palette)};
                    for (let index = 0; index < packed.length; index++) {
                      const byte = packed.charCodeAt(index);
                      const offset = index * 8;
                      image.data.set(palette[byte >> 4], offset);
                      image.data[offset + 3] = 255;
                      image.data.set(palette[byte & 15], offset + 4);
                      image.data[offset + 7] = 255;
                    }
                    context.putImageData(image, 0, 0);
                    delete canvas.dataset.packed;
                  </script>
                `
              : html`<p>次回のフレーム取得後にプレビューを表示します。</p>`
          }
          <form method="post" action="${path}/refresh">
            <button>次回取得時に再生成</button>
          </form>
        </section>
        <section aria-labelledby="location-heading">
          <h2 id="location-heading">滞在先の変更</h2>
          <p>
            最終位置更新
            ${
              locationDate
                ? html`<time datetime="${locationDate.toISOString()}"
                    >${locationClock.format(locationDate)}（JST）</time
                  >`
                : observedAt === null
                  ? "未登録"
                  : "取得不可"
            }
          </p>
          <form method="post" action="${path}/location">
            <div class="coordinates">
              <label
                >緯度<input
                  name="latitude"
                  type="number"
                  min="-90"
                  max="90"
                  step="any"
                  required
              /></label>
              <label
                >経度<input
                  name="longitude"
                  type="number"
                  min="-180"
                  max="180"
                  step="any"
                  required
              /></label>
            </div>
            <label>地点名（任意）<input name="label" maxlength="80" /></label>
            <button>地点を保存</button>
          </form>
        </section>
      `,
    ),
  );
}

studioApp.get("/", async (context) => {
  const studio = studioService(context);
  if (!studio) return context.notFound();
  const rejected = await studioAccess(context, studio);
  if (rejected) return rejected;
  const ids = registeredDeviceIds(context.env.deviceTokens);
  if (ids.length === 1) return context.redirect(previewPath(ids[0]), 303);
  const nonce = studioResponse(context);
  return context.html(
    layout(
      nonce,
      ids.length
        ? html`<ul>
            ${ids.map((id) => html`<li><a href="${previewPath(id)}">${id}</a></li>`)}
          </ul>`
        : html`<p>登録済みの端末がありません。</p>`,
    ),
  );
});

studioApp.use("/v1/devices/:id/preview/*", async (context, next) => {
  const studio = studioService(context);
  if (!studio) return context.notFound();
  try {
    const rejected = await studioAccess(context, studio);
    if (rejected) return rejected;
    if (
      !registeredDeviceIds(context.env.deviceTokens).includes(
        context.req.param("id"),
      )
    )
      return context.notFound();
    context.set("studio", studio);
    await next();
  } catch {
    return context.json({ error: "unavailable" }, 503);
  }
});

studioApp.get("/v1/devices/:id/preview", async (context) => {
  const id = context.req.param("id");
  const [frame, observedAt] = await Promise.all([
    context.env.read(id),
    context.var.studio.locationObservedAt().catch(() => undefined),
  ]);
  const payload = frame
    ? await verifiedFramePayload(frame.bytes, frame.frameSha256)
    : null;
  return previewPage(context, id, payload, observedAt);
});

studioApp.post("/v1/devices/:id/preview/location", async (context) => {
  if (
    context.req.header("content-type")?.split(";")[0] !==
    "application/x-www-form-urlencoded"
  )
    return context.json({ error: "invalid_location" }, 422);
  const fields = await readBounded(context.req.raw.body, 1024).then(
    (body) => new URLSearchParams(new TextDecoder().decode(body)),
    () => null,
  );
  const latitude = fields?.get("latitude")?.trim();
  const longitude = fields?.get("longitude")?.trim();
  const update =
    latitude &&
    longitude &&
    locationFields(
      {
        latitude: Number(latitude),
        longitude: Number(longitude),
        label: fields?.get("label") ?? null,
      },
      context.env.now().getTime(),
    );
  if (!update) return context.json({ error: "invalid_location" }, 422);
  await context.var.studio.updateLocation(update);
  return context.redirect(
    previewPath(context.req.param("id")) + "?saved=location",
    303,
  );
});

studioApp.post("/v1/devices/:id/preview/refresh", async (context) => {
  const id = context.req.param("id");
  await context.var.studio.requestRefresh(id);
  return context.redirect(previewPath(id) + "?saved=refresh", 303);
});
