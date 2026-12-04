import { Hono, type Context } from "hono";
import { accepts } from "hono/accepts";
import { html } from "hono/html";
import { registeredDeviceIds } from "../auth/device.ts";
import { readBounded } from "../body.ts";
import { brandPath, studioTitle, tagline } from "../brand.ts";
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

function layout(
  nonce: string,
  origin: string,
  content: ReturnType<typeof html>,
) {
  return html`<!doctype html>
    <html lang="ja" prefix="og: https://ogp.me/ns#">
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>${studioTitle}</title>
      <link rel="icon" href="${brandPath.favicon}" />
      <link
        rel="apple-touch-icon"
        sizes="180x180"
        href="${brandPath.appleTouchIcon}"
      />
      <link
        rel="manifest"
        href="${brandPath.manifest}"
        crossorigin="use-credentials"
      />
      <meta property="og:title" content="${studioTitle}" />
      <meta property="og:description" content="${tagline}" />
      <meta property="og:type" content="website" />
      <meta property="og:url" content="${origin}/" />
      <meta property="og:image" content="${origin + brandPath.socialImage}" />
      <meta property="og:image:width" content="1200" />
      <meta property="og:image:height" content="630" />
      <meta property="og:image:alt" content="Vistink" />
      <style nonce="${nonce}">
        :root {
          color-scheme: light;
          font:
            16px/1.6 system-ui,
            sans-serif;
          --text: #181b1c;
          --page: #f3f1eb;
          --surface: #fff;
          --border: #d9d9ce;
          --control-border: #797c73;
          --action: #253c32;
          --action-text: #fff;
          --status: #257049;
          color: var(--text);
          background: var(--page);
        }
        @media (prefers-color-scheme: dark) {
          :root {
            color-scheme: dark;
            --text: #f3f1eb;
            --page: #181b1c;
            --surface: #232827;
            --border: #54605a;
            --control-border: #8e9b94;
            --action: #c4e0d0;
            --action-text: #253c32;
            --status: #8fbc9f;
          }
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
        .studio-brand {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 0.5rem 0.75rem;
        }
        .studio-brand img,
        .frame-wait img {
          display: block;
          height: auto;
        }
        @media (prefers-color-scheme: dark) {
          .studio-logo {
            /* The 240px artwork has a gap at x=80 between the mark and type. */
            --wordmark-start: calc(100% / 3);
            position: relative;
          }
          .studio-logo img {
            clip-path: inset(0 calc(100% - var(--wordmark-start)) 0 0);
          }
          .studio-logo::after {
            content: "";
            position: absolute;
            inset: 0;
            background: url("${brandPath.logo}") 0 0 / 100% 100% no-repeat;
            clip-path: inset(0 0 0 var(--wordmark-start));
            filter: invert(1);
          }
        }
        .frame-wait {
          display: flex;
          align-items: center;
          gap: 0.65rem;
        }
        h2 {
          font-size: 1.1rem;
          margin-top: 0;
        }
        section {
          padding: 1rem;
          margin: 1rem 0;
          background: var(--surface);
          border: 1px solid var(--border);
          border-radius: 0.65rem;
        }
        canvas {
          display: block;
          width: 100%;
          height: auto;
          border: 1px solid var(--border);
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
          border-bottom: 1px solid var(--border);
        }
        label {
          display: block;
        }
        input,
        select,
        button {
          font: inherit;
          box-sizing: border-box;
          border: 1px solid var(--control-border);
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
          background: var(--action);
          border-color: var(--action);
          color: var(--action-text);
          cursor: pointer;
        }
        a {
          color: var(--action);
        }
        [role="status"] {
          padding-left: 0.75rem;
          border-left: 3px solid var(--status);
        }
      </style>
      <main>
        <header>
          <h1 class="studio-brand">
            <span class="studio-logo">
              <img
                src="${brandPath.logo}"
                alt="Vistink"
                width="120"
                height="32"
              />
            </span>
            <span>Studio</span>
          </h1>
        </header>
        ${content}
        <footer><a href="/about">Vistinkについて</a></footer>
      </main>
    </html>`;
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
      layout(
        studioResponse(context),
        studio.origin,
        html`<section>
          <h2>${status}</h2>
          <p>${message}</p>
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

function pageControls(
  path: string,
  page: PageId,
  config: PageConfig,
  weather: boolean,
) {
  return html`
    <section aria-labelledby="pages-heading">
      <h2 id="pages-heading">端末のページ</h2>
      <form method="get" action="${path}">
        <label for="preview-page">プレビューするページ</label>
        <select id="preview-page" name="page">
          ${pageOrder(config.order, weather).map((item) => html`<option value="${item}" ${item === page ? "selected" : ""}>${pageLabel(item)}</option>`)}
        </select>
        <button>保存済み画像を表示</button>
      </form>
      <form method="post" action="${path}/page">
        <input type="hidden" name="page" value="${page}" />
        <button>次回通信で ${pageLabel(page)} を表示</button>
      </form>
      <details>
        <summary>切替順と定期更新の設定</summary>
        ${weather ? html`<p>天気ページは対応ファームウェアでホームの直後に表示されます。</p>` : ""}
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
      context.var.studio.origin,
      html`
        <p><a href="/">端末一覧</a> / ${id}</p>
        ${message ? html`<p role="status">${message}</p>` : ""}
        ${config ? pageControls(path, page, config, !!context.env.buildWeatherOutlook) : ""}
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
                    page === "weather"
                      ? html`<p>
                          出典：気象庁
                          <a href="https://www.jma.go.jp/bosai/forecast/"
                            >天気概況</a
                          >・
                          <a href="https://www.jma.go.jp/bosai/weather_map/"
                            >実況地上天気図</a
                          >（天気図は表示用に加工）
                        </p>`
                      : context.var.studio.openMeteoEnabled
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
              : html`<p class="frame-wait">
                  <img src="${brandPath.icon}" alt="" width="24" height="24" />
                  次回のフレーム取得後にプレビューを表示します。
                </p>`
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
      studio.origin,
      ids.length
        ? html`<ul>
            ${ids.map((id) => html`<li><a href="${previewPath(id)}">${id}</a></li>`)}
          </ul>`
        : html`<section>
            <h2>初期セットアップ</h2>
            <p>登録済みの端末がありません。</p>
            <p>
              <a
                href="https://github.com/enjoydarts/vistink/blob/main/docs/setup.md#e1002をusbで登録する"
                >E1002をUSBで登録する</a
              >
            </p>
          </section>`,
    ),
  );
});

studioApp.get("/about", async (context) => {
  const studio = studioService(context);
  if (!studio) return context.notFound();
  const rejected = await studioAccess(context, studio);
  if (rejected) return rejected;
  return context.html(
    layout(
      studioResponse(context),
      studio.origin,
      html`
        <p><a href="/">端末一覧</a></p>
        <section>
          <h2>Vistinkについて</h2>
          <p>${tagline}</p>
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
