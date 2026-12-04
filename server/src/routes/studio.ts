import { Hono, type Context } from "hono";
import { accepts } from "hono/accepts";
import { html } from "hono/html";
import { registeredDeviceIds } from "../auth/device.ts";
import { readBounded } from "../body.ts";
import { brandPath, tagline } from "../brand.ts";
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
  pageOrder,
  type PageConfig,
  type PageId,
} from "../pages.ts";
import { height, width } from "../render/dashboard.ts";
import { palette } from "../render/palette.ts";
import { studioLayout, type StudioSection } from "../render/studio.ts";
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
studioApp.onError((_error, context) => studioProblem(context, "unavailable"));

async function studioAccess(context: StudioContext, studio: StudioServices) {
  const assertion = context.req.header("cf-access-jwt-assertion");
  if (!assertion || !(await studio.verify(assertion)))
    return studioProblem(context, "authentication_required");
  if (
    context.req.method === "POST" &&
    context.req.header("origin") !== studio.origin
  )
    return context.json({ error: "forbidden" }, 403);
  if (!(await studio.allowed())) {
    context.header("Retry-After", "60");
    return studioProblem(context, "rate_limited");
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
  if (page === "weather") return "天気概況・天気図";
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
      "'; img-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  );
  context.header("Referrer-Policy", "same-origin");
  return nonce;
}

const studioProblems = {
  authentication_required: [
    401,
    "管理画面にアクセスするにはログインしてください。",
  ],
  invalid_page: [422, "指定されたページを表示できません。"],
  not_found: [404, "指定されたページが見つかりません。"],
  rate_limited: [429, "少し待ってから管理画面を開き直してください。"],
  unavailable: [
    503,
    "管理画面を表示できません。時間をおいて再度お試しください。",
  ],
} as const;

function studioProblem(
  context: StudioContext,
  error: keyof typeof studioProblems,
) {
  const [status, message] = studioProblems[error];
  const studio = studioService(context);
  context.header("Vary", "Accept");
  if (
    studio &&
    context.req.method === "GET" &&
    accepts(context, {
      header: "Accept",
      supports: ["text/html", "application/json"],
      default: "application/json",
    }) === "text/html"
  ) {
    return context.html(
      studioLayout(
        studioResponse(context),
        studio.origin,
        html`<header class="page-header"><h1>${status}</h1></header>
          <section class="card info-card">
            <p>${message}</p>
            <a class="button button-secondary" href="/">端末一覧へ</a>
          </section>`,
      ),
      status,
    );
  }
  return error === "not_found"
    ? context.notFound()
    : context.json({ error }, status);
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
    <section class="card market-card" aria-labelledby="market-heading">
      <div class="section-header">
        <div>
          <h2 id="market-heading">市場データ</h2>
          <p class="frame-meta">
            <a href="https://eodhd.com/">EODHD</a> ・ 最終処理
            ${dateTime(snapshot?.refreshedAt || null)}
          </p>
        </div>
        ${usageAction ? html`<form method="post" action="${usageAction}"><button class="button-secondary">使用量を確認</button></form>` : ""}
      </div>
      ${message ? html`<p class="notice" role="status">${message}</p>` : ""}
      ${
        budget || account
          ? html`<dl class="market-stats">
              ${
                budget
                  ? html`<div class="stat">
                      <dt>Vistinkの予約消費（UTC ${budget.day}）</dt>
                      <dd>${budget.normalUnits} / 150 <small>コール</small></dd>
                      <dd class="stat-note">
                        予備 ${budget.reserveUnits} / 12 コール
                      </dd>
                    </div>`
                  : ""
              }
              ${
                account
                  ? html`<div class="stat">
                        <dt>EODHDの日次枠の消費</dt>
                        <dd>
                          ${account.apiRequests.toLocaleString("ja-JP")} /
                          ${account.dailyRateLimit.toLocaleString("ja-JP")}
                          <small>コール</small>
                        </dd>
                        <dd class="stat-note">
                          UTC
                          ${account.apiRequestsDate}${account.apiRequestsDate < utcDate ? "・前回の日次枠" : ""}
                        </dd>
                      </div>
                      <div class="stat">
                        <dt>追加残高</dt>
                        <dd>
                          ${account.extraLimit.toLocaleString("ja-JP")}
                          <small>コール</small>
                        </dd>
                        <dd class="stat-note">
                          残高の取得日時 ${dateTime(usage?.observedAt)}
                        </dd>
                      </div>`
                  : ""
              }
            </dl>`
          : ""
      }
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
                          <td>
                            <span
                              class="market-status"
                              data-status="${item.status}"
                              >${status}</span
                            >
                            ${marketError(entry.error)}
                          </td>
                        </tr>
                      `;
                    })}
                  </tbody>
                </table>
              </div>
            `
          : html`<p>市場データはまだ取得されていません。</p>`
      }
      <div class="market-notes">
        ${snapshot?.failure ? html`<p class="notice notice-warning" role="status">${marketError(snapshot.failure)}</p>` : ""}
        ${usage?.warnings.filter((warning) => warning !== "stale-day").map((warning) => html`<p class="notice notice-warning" role="status">${warnings[warning]}</p>`) ?? ""}
        ${usage?.failure ? html`<p class="notice notice-warning" role="status">残高取得 ${marketError(usage.failure)}</p>` : ""}
        ${
          history !== undefined
            ? html`<p class="muted">
                選択ページの日次履歴 最終取引日
                ${history?.lastTradingDate ?? "—"} ・取得日時
                ${dateTime(history?.fetchedAt)}
                ${history?.status === "stale" ? "・古い情報" : ""}
                ${history?.error ? marketError(history.error) : ""}
              </p>`
            : ""
        }
      </div>
    </section>
  `;
}

function pageControls(
  path: string,
  page: PageId,
  config: PageConfig,
  weather: boolean,
) {
  return html`
    <section class="card" aria-labelledby="pages-heading">
      <h2 id="pages-heading">端末のページ</h2>
      <form class="form-stack" method="get" action="${path}">
        <div>
          <label for="preview-page">プレビューするページ</label>
          <select id="preview-page" name="page">
            ${pageOrder(config.order, weather).map((item) => html`<option value="${item}" ${item === page ? "selected" : ""}>${pageLabel(item)}</option>`)}
          </select>
        </div>
        <button class="button-secondary">保存済み画像を表示</button>
      </form>
      <form class="form-stack" method="post" action="${path}/page">
        <input type="hidden" name="page" value="${page}" />
        <button>次回通信で ${pageLabel(page)} を表示</button>
      </form>
      <details>
        <summary>切替順と定期更新の設定</summary>
        ${weather ? html`<p>天気ページは対応ファームウェアでホームの直後に表示されます。</p>` : ""}
        <form class="form-stack" method="post" action="${path}/page-order">
          <div class="page-order">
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

function framePanel(
  nonce: string,
  path: string,
  page: PageId,
  payload: Uint8Array | null,
  renderedAt: string | undefined,
  studio: StudioServices,
) {
  const timestamp = renderedAt ? new Date(renderedAt) : null;
  const savedTime =
    payload && timestamp && Number.isFinite(timestamp.getTime())
      ? timestamp
      : null;
  const sources =
    page === "weather" ||
    studio.openMeteoEnabled ||
    studio.reverseGeocodingEnabled;
  return html`
    <section class="card frame-card" aria-labelledby="frame-heading">
      <div class="section-header">
        <div>
          <h2 id="frame-heading">最新生成フレーム</h2>
          <p class="frame-meta">
            <span class="frame-label">${pageLabel(page)}</span> · ${width} ×
            ${height}
            ${savedTime ? html` · <time datetime="${savedTime.toISOString()}">${locationClock.format(savedTime)} JST</time>` : ""}
          </p>
        </div>
        <form
          method="post"
          action="${path}/refresh${page === "home" ? "" : "?page=" + page}"
        >
          <button class="button-secondary">次回取得時に再生成</button>
        </form>
      </div>
      <figure class="frame-visual">
        <div class="frame-stage">
          ${
            payload
              ? html`<div class="frame-shell">
                  <canvas
                    id="frame"
                    width="${width}"
                    height="${height}"
                    role="img"
                    aria-label="最新生成フレーム"
                    data-packed="${Buffer.from(payload).toString("base64")}"
                  ></canvas>
                </div>`
              : html`<p class="frame-wait">
                  <img src="${brandPath.icon}" alt="" width="32" height="32" />
                  次回のフレーム取得後にプレビューを表示します。
                </p>`
          }
        </div>
        ${
          payload && sources
            ? html`<figcaption class="frame-caption">
                ${
                  page === "weather"
                    ? html`<p class="source">
                        出典：気象庁
                        <a href="https://www.jma.go.jp/bosai/forecast/"
                          >天気概況</a
                        >・
                        <a href="https://www.jma.go.jp/bosai/weather_map/"
                          >実況地上天気図</a
                        >（天気図は表示用に加工）
                      </p>`
                    : studio.openMeteoEnabled
                      ? html`<p class="source">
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
                  studio.reverseGeocodingEnabled
                    ? html`<p class="source">
                        地点名の出典
                        <a href="https://nlftp.mlit.go.jp/isj/"
                          >「位置参照情報ダウンロードサービス」（国土交通省）</a
                        >を加工して作成
                      </p>`
                    : ""
                }
              </figcaption>`
            : ""
        }
      </figure>
      ${
        payload
          ? html`<script nonce="${nonce}">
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
            </script>`
          : ""
      }
    </section>
  `;
}

function locationPanel(path: string, observedAt: number | null | undefined) {
  const locationDate = observedAt == null ? null : new Date(observedAt);
  return html`
    <section class="card" aria-labelledby="location-heading">
      <h2 id="location-heading">滞在先の変更</h2>
      <p class="muted location-meta">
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
      <form class="form-stack" method="post" action="${path}/location">
        <div class="coordinate-grid">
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
        <button class="button-secondary">地点を保存</button>
      </form>
    </section>
  `;
}

function previewPage(
  context: StudioContext,
  id: string,
  payload: Uint8Array | null,
  renderedAt: string | undefined,
  observedAt: number | null | undefined,
  market: MarketSnapshot | null | undefined,
  page: PageId,
  config: PageConfig | undefined,
  history: MarketHistoryEntry | null | undefined,
  currentUsage: MarketUsageSummary | null | undefined,
) {
  const nonce = studioResponse(context);
  const studio = context.var.studio;
  const path = previewPath(id);
  const saved = context.req.query("saved");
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
  const sections: StudioSection[] = ["frame"];
  if (config) sections.push("pages");
  sections.push("location");
  if (market !== undefined) sections.push("market");

  return context.html(
    studioLayout(
      nonce,
      studio.origin,
      html`
        <header class="page-header">
          <p class="breadcrumb">
            <a href="/">端末一覧</a><span aria-hidden="true">/</span
            ><span>reTerminal E1002</span>
          </p>
          <h1>${id}</h1>
        </header>
        ${message ? html`<p class="notice" role="status">${message}</p>` : ""}
        <div class="device-workspace">
          ${framePanel(nonce, path, page, payload, renderedAt, studio)}
          <div class="device-tools">
            ${config ? pageControls(path, page, config, !!context.env.buildWeatherOutlook) : ""}
            ${locationPanel(path, observedAt)}
          </div>
        </div>
        ${
          market !== undefined
            ? marketPanel(
                market,
                context.env.now().getTime(),
                studio.refreshMarketUsage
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
      `,
      sections,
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
  return context.html(
    studioLayout(
      studioResponse(context),
      studio.origin,
      html`
        <header class="page-header"><h1>端末一覧</h1></header>
        ${
          ids.length
            ? html`<ul class="device-list">
                ${ids.map(
                  (id) =>
                    html`<li>
                      <a class="card" href="${previewPath(id)}"
                        >${id}<span aria-hidden="true">→</span></a
                      >
                    </li>`,
                )}
              </ul>`
            : html`<section class="card info-card">
                <h2>初期セットアップ</h2>
                <p>登録済みの端末がありません。</p>
                <a
                  class="button"
                  href="https://github.com/enjoydarts/vistink/blob/main/docs/setup.md#e1002をusbで登録する"
                  >E1002をUSBで登録する</a
                >
              </section>`
        }
      `,
    ),
  );
});

studioApp.get("/about", async (context) => {
  const studio = studioService(context);
  if (!studio) return context.notFound();
  const rejected = await studioAccess(context, studio);
  if (rejected) return rejected;
  return context.html(
    studioLayout(
      studioResponse(context),
      studio.origin,
      html`
        <header class="page-header"><h1>Vistinkについて</h1></header>
        <section class="card info-card">
          <h2>${tagline}</h2>
          <p>必要な情報を、いつもそこに。</p>
          <p>
            <a href="https://vistink.com/">vistink.com</a>
            ・ <a href="https://github.com/enjoydarts/vistink">ソースコード</a>
          </p>
        </section>
      `,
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
      return studioProblem(context, "not_found");
    context.set("studio", studio);
    await next();
  } catch {
    return studioProblem(context, "unavailable");
  }
});

studioApp.get("/v1/devices/:id/preview", async (context) => {
  const id = context.req.param("id");
  const page = studioPage(context.req.query("page"));
  if (!page) return studioProblem(context, "invalid_page");
  const [frame, observedAt, market, config, history, usage] = await Promise.all(
    [
      context.env.read(id, page),
      context.var.studio.locationObservedAt().catch(() => undefined),
      context.var.studio.market?.().catch(() => null),
      context.var.studio.pages?.read(id),
      page === "home" || page === "weather"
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
    frame?.renderedAt,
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

studioApp.get("*", (context) =>
  studioService(context) && !/^\/v1(?:\/|$)/.test(context.req.path)
    ? studioProblem(context, "not_found")
    : context.notFound(),
);
