import { Hono, type Context } from "hono";
import { html } from "hono/html";
import { registeredDeviceIds } from "../auth/device.ts";
import { readBounded } from "../body.ts";
import { verifiedFramePayload } from "../frame.ts";
import { locationFields, type LocationUpdate } from "../location.ts";
import { marketIds, marketInstruments, type MarketId } from "../market.ts";
import type {
  MarketFailure,
  MarketHistoryEntry,
  MarketSnapshot,
  MarketUsageOutcome,
  MarketUsageSummary,
} from "../market-refresh.ts";
import { presentMarket } from "../market-view.ts";
import {
  defaultPageOrder,
  isPageId,
  marketPageId,
  pageConfig,
  type PageConfig,
  type PageId,
} from "../pages.ts";
import { height, width } from "../render/dashboard.ts";
import { palette } from "../render/palette.ts";
import type { FrameServices } from "./frame.ts";

export interface StudioServices {
  origin: string;
  openMeteoEnabled?: boolean;
  reverseGeocodingEnabled?: boolean;
  market?(): Promise<MarketSnapshot | null>;
  marketUsage?(): Promise<MarketUsageSummary | null>;
  marketHistory?(id: MarketId): Promise<MarketHistoryEntry | null>;
  refreshMarketUsage?(): Promise<MarketUsageOutcome>;
  verify(assertion: string): Promise<boolean>;
  allowed(): Promise<boolean>;
  locationObservedAt(): Promise<number | null>;
  updateLocation(update: LocationUpdate): Promise<void>;
  requestRefresh(id: string, page?: PageId): Promise<void>;
  pages?: {
    read(id: string): Promise<PageConfig>;
    update(id: string, config: PageConfig): Promise<void>;
    select(id: string, page: PageId): Promise<void>;
  };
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

function pageLabel(page: PageId) {
  if (page === "home") return "ホーム";
  if (page === "nasdaq") return "NASDAQ総合";
  return marketInstruments[marketPageId(page)].name;
}

function studioPage(query: string | undefined): PageId | null {
  return query === undefined ? "home" : isPageId(query) ? query : null;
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
        .market-table {
          overflow-x: auto;
        }
        .market-table table {
          width: 100%;
          border-collapse: collapse;
          white-space: nowrap;
        }
        .market-table :is(th, td) {
          padding: 0.25rem 0.65rem 0.25rem 0;
          text-align: left;
          border-bottom: 1px solid #d9d9ce;
        }
        label {
          display: block;
        }
        input,
        select,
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
        input[type="checkbox"] {
          display: inline;
          width: auto;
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

function marketError(error: MarketFailure | "missing" | "older" | null) {
  if (!error) return "";
  return {
    auth: "キーまたは利用権限を確認してください",
    balance: "利用枠を使い切りました",
    "rate-limit": "EODHDの呼び出し制限により待機中",
    transient: "通信またはEODHDの一時障害",
    invalid: "EODHDの応答が無効",
    missing: "応答に銘柄のデータがありません",
    older: "以前より古い価格時点を受信",
  }[error];
}

const usageMessages = {
  updated: "EODHDの使用量と追加残高を更新しました。",
  recent: "直近1分以内に照会したため、前回の結果を表示しています。",
  busy: "市場データの取得処理中です。少し待ってから再度確認してください。",
  failed:
    "EODHDの使用量を取得できませんでした。前回の結果があれば表示しています。",
} satisfies Record<MarketUsageOutcome, string>;

function marketPanel(
  snapshot: MarketSnapshot | null,
  now: number,
  usageAction: string | undefined,
  history: MarketHistoryEntry | null | undefined,
  currentUsage: MarketUsageSummary | null | undefined,
  outcome: string | undefined,
) {
  const view = presentMarket(snapshot, now);
  const usage = currentUsage ? currentUsage.usage : snapshot?.usage;
  const account = usage?.data;
  const utcDate = new Date(now).toISOString().slice(0, 10);
  const budget = currentUsage?.budget ?? snapshot?.budget;
  const message =
    outcome && Object.hasOwn(usageMessages, outcome)
      ? usageMessages[outcome as MarketUsageOutcome]
      : null;
  const dateTime = (milliseconds: number | null | undefined) =>
    milliseconds == null ? "—" : locationClock.format(milliseconds);
  const warnings = {
    "stale-day": "使用量は前回の日次枠の値です。",
    "low-balance": "追加コールの残高が設定した閾値を下回りました。",
    "shared-usage": "アカウントの消費がVistinkの予約消費を上回っています。",
  };
  return html`
    <section aria-labelledby="market-heading">
      <h2 id="market-heading">市場データ</h2>
      ${message ? html`<p role="status">${message}</p>` : ""}
      <p>
        <a href="https://eodhd.com/">EODHD</a> ・ 最終処理
        ${dateTime(snapshot?.refreshedAt || null)}
      </p>
      ${
        snapshot
          ? html`
              <div
                class="market-table"
                tabindex="0"
                role="region"
                aria-label="取得状況"
              >
                <table>
                  <thead>
                    <tr>
                      <th scope="col">銘柄</th>
                      <th scope="col">取得日時</th>
                      <th scope="col">価格時点</th>
                      <th scope="col">種別</th>
                      <th scope="col">市場</th>
                      <th scope="col">状態</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${marketIds.map((id) => {
                      const entry = snapshot.quotes[id];
                      const item = view[id];
                      const quote = "items" in item ? item.items : null;
                      const marketState = quote
                        ? {
                            open: "取引時間内",
                            closed: "休場",
                            unknown: "不明",
                          }[quote.marketState]
                        : "—";
                      const quoteAt =
                        quote?.kind === "daily"
                          ? new Date(quote.quoteAt).toISOString().slice(0, 10)
                          : dateTime(quote?.quoteAt);
                      const status =
                        item.status === "ready"
                          ? "取得済み"
                          : item.status === "stale"
                            ? "古い情報"
                            : "未取得";
                      return html`
                        <tr>
                          <th scope="row">${marketInstruments[id].symbol}</th>
                          <td>${dateTime(entry.fetchedAt)}</td>
                          <td>${quoteAt}</td>
                          <td>
                            ${quote ? (quote.kind === "daily" ? "日次終値" : "遅延値") : "—"}
                          </td>
                          <td>${marketState}</td>
                          <td>${status} ${marketError(entry.error)}</td>
                        </tr>
                      `;
                    })}
                  </tbody>
                </table>
              </div>
            `
          : html`<p>市場データはまだ取得されていません。</p>`
      }
      ${snapshot?.failure ? html`<p role="status">${marketError(snapshot.failure)}</p>` : ""}
      ${
        budget
          ? html`
              <p>
                Vistinkの予約消費（UTC ${budget.day}） 通常
                ${budget.normalUnits} / 150 ・予備 ${budget.reserveUnits} / 12
                コール
              </p>
            `
          : ""
      }
      ${
        account
          ? html`
              <p>
                EODHDの日次枠の消費
                ${account.apiRequests.toLocaleString("ja-JP")} /
                ${account.dailyRateLimit.toLocaleString("ja-JP")} コール （UTC
                ${account.apiRequestsDate}
                ${account.apiRequestsDate < utcDate ? "・前回の日次枠" : ""}）
                ・追加残高 ${account.extraLimit.toLocaleString("ja-JP")} コール
              </p>
              <p>残高の取得日時 ${dateTime(usage?.observedAt)}</p>
            `
          : ""
      }
      ${usage?.warnings.filter((warning) => warning !== "stale-day").map((warning) => html`<p role="status">${warnings[warning]}</p>`) ?? ""}
      ${usage?.failure ? html`<p role="status">残高取得 ${marketError(usage.failure)}</p>` : ""}
      ${
        history !== undefined
          ? html`<p>
              選択ページの日次履歴 最終取引日 ${history?.lastTradingDate ?? "—"}
              ・取得日時 ${dateTime(history?.fetchedAt)}
              ${history?.status === "stale" ? "・古い情報" : ""}
              ${history?.error ? marketError(history.error) : ""}
            </p>`
          : ""
      }
      ${usageAction ? html`<form method="post" action="${usageAction}"><button>使用量を確認</button></form>` : ""}
    </section>
  `;
}

function pageControls(path: string, page: PageId, config: PageConfig) {
  return html`
    <section aria-labelledby="pages-heading">
      <h2 id="pages-heading">端末のページ</h2>
      <form method="get" action="${path}">
        <label for="preview-page">プレビューするページ</label>
        <select id="preview-page" name="page">
          ${config.order.map((item) => html`<option value="${item}" ${item === page ? "selected" : ""}>${pageLabel(item)}</option>`)}
        </select>
        <button>保存済み画像を表示</button>
      </form>
      <form method="post" action="${path}/page">
        <input type="hidden" name="page" value="${page}" />
        <button>次回通信で ${pageLabel(page)} を表示</button>
      </form>
      <details>
        <summary>切替順と定期更新の設定</summary>
        <form method="post" action="${path}/page-order">
          <div class="coordinates">
            ${config.order.map(
              (selected, index) => html`
                <label
                  >${index + 1}番目
                  <select name="order">
                    ${defaultPageOrder.map((item) => html`<option value="${item}" ${item === selected ? "selected" : ""}>${pageLabel(item)}</option>`)}
                  </select>
                </label>
              `,
            )}
          </div>
          <label
            ><input
              type="checkbox"
              name="homeOnSchedule"
              value="1"
              ${config.homeOnSchedule ? "checked" : ""}
            />
            定期更新時にホームに戻る</label
          >
          <button>ページ設定を保存</button>
        </form>
      </details>
    </section>
  `;
}

function previewPage(
  context: StudioContext,
  id: string,
  payload: Uint8Array | null,
  observedAt: number | null | undefined,
  market: MarketSnapshot | null | undefined,
  page: PageId,
  config: PageConfig | undefined,
  history: MarketHistoryEntry | null | undefined,
  currentUsage: MarketUsageSummary | null | undefined,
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
        : saved === "page"
          ? "端末の次回通信時に表示するページを指定しました。"
          : saved === "page-order"
            ? "ページ設定を保存しました。"
            : null;
  return context.html(
    layout(
      nonce,
      html`
        <p><a href="/">端末一覧</a> / ${id}</p>
        ${message ? html`<p role="status">${message}</p>` : ""}
        ${config ? pageControls(path, page, config) : ""}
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
          <form
            method="post"
            action="${path}/refresh${page === "home" ? "" : "?page=" + page}"
          >
            <button>次回取得時に再生成</button>
          </form>
        </section>
        ${
          market !== undefined
            ? marketPanel(
                market,
                context.env.now().getTime(),
                context.var.studio.refreshMarketUsage
                  ? path +
                      "/market-usage" +
                      (page === "home" ? "" : "?page=" + page)
                  : undefined,
                history,
                currentUsage,
                context.req.query("usage"),
              )
            : ""
        }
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
  const page = studioPage(context.req.query("page"));
  if (!page) return context.json({ error: "invalid_page" }, 422);
  const [frame, observedAt, market, config, history, usage] = await Promise.all(
    [
      context.env.read(id, page),
      context.var.studio.locationObservedAt().catch(() => undefined),
      context.var.studio.market?.().catch(() => null),
      context.var.studio.pages?.read(id),
      page === "home"
        ? undefined
        : context.var.studio
            .marketHistory?.(marketPageId(page))
            .catch(() => null),
      context.var.studio.marketUsage?.().catch(() => null),
    ],
  );
  const payload = frame
    ? await verifiedFramePayload(frame.bytes, frame.frameSha256)
    : null;
  return previewPage(
    context,
    id,
    payload,
    observedAt,
    market,
    page,
    config,
    history,
    usage,
  );
});

async function readStudioForm(context: StudioContext) {
  if (
    context.req.header("content-type")?.split(";")[0] !==
    "application/x-www-form-urlencoded"
  )
    return null;
  return readBounded(context.req.raw.body, 1024).then(
    (body) => new URLSearchParams(new TextDecoder().decode(body)),
    () => null,
  );
}

studioApp.post("/v1/devices/:id/preview/page", async (context) => {
  const pages = context.var.studio.pages;
  if (!pages) return context.notFound();
  const fields = await readStudioForm(context);
  const page = fields?.get("page");
  if (!page || !isPageId(page) || fields?.getAll("page").length !== 1)
    return context.json({ error: "invalid_page" }, 422);
  const id = context.req.param("id");
  await pages.select(id, page);
  return context.redirect(previewPath(id) + "?saved=page&page=" + page, 303);
});

studioApp.post("/v1/devices/:id/preview/page-order", async (context) => {
  const pages = context.var.studio.pages;
  if (!pages) return context.notFound();
  const fields = await readStudioForm(context);
  const config = fields && pageConfig(fields);
  if (!config) return context.json({ error: "invalid_page_order" }, 422);
  const id = context.req.param("id");
  await pages.update(id, config);
  return context.redirect(previewPath(id) + "?saved=page-order", 303);
});

studioApp.post("/v1/devices/:id/preview/market-usage", async (context) => {
  const refresh = context.var.studio.refreshMarketUsage;
  if (!refresh) return context.notFound();
  const page = studioPage(context.req.query("page"));
  if (!page) return context.json({ error: "invalid_page" }, 422);
  const outcome = await refresh().catch((): MarketUsageOutcome => "failed");
  const query = new URLSearchParams({ usage: outcome });
  if (page !== "home") query.set("page", page);
  return context.redirect(
    previewPath(context.req.param("id")) +
      "?" +
      query.toString() +
      "#market-heading",
    303,
  );
});

studioApp.post("/v1/devices/:id/preview/location", async (context) => {
  const fields = await readStudioForm(context);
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
  const page = studioPage(context.req.query("page"));
  if (!page) return context.json({ error: "invalid_page" }, 422);
  await context.var.studio.requestRefresh(id, page);
  return context.redirect(
    previewPath(id) +
      "?saved=refresh" +
      (page === "home" ? "" : "&page=" + page),
    303,
  );
});
