import { calendarDate, jstDate } from "../jst.ts";
import {
  marketInstruments,
  type MarketId,
  type MarketQuote,
} from "../market.ts";
import {
  deviceFooter,
  embedDashboardFont,
  escape,
  marketValue,
  sectionItems,
  valueSize,
} from "./dashboard.ts";
import type { Dashboard, Section } from "./model.ts";

export interface MarketDetail {
  id: MarketId;
  position: number;
  renderedAt: string;
  location: string | null;
  device: Dashboard["device"];
  quote: Section<MarketQuote>;
  quoteFetchedAt: number | null;
  history: Section<{
    points: readonly { date: string; close: number }[];
    fetchedAt: number;
    from: string;
    to: string;
  }>;
}

export interface MarketDetailOptions {
  fontDataBase64?: string;
  includeFetchTimes?: boolean;
  pageCount?: number;
}

const css = `
:root { color-scheme: light; font-family: 'Vistink Noto', 'Noto Sans JP', 'Noto Sans CJK JP', 'Hiragino Sans', sans-serif; }
* { box-sizing: border-box; }
body, h1, h2, p, figure, dl, dd { margin: 0; }
body { color: #000; background: #fff; }
#dashboard { position: relative; width: 800px; height: 480px; overflow: hidden; font-variant-numeric: tabular-nums; }
.cut { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
header, .summary, .quote-notes, figure, .stats { position: absolute; left: 20px; width: 760px; }
header { height: 47px; border-bottom: 1px solid; display: flex; align-items: center; gap: 14px; }
h1 { font-size: 27px; white-space: nowrap; }
.location { margin-left: auto; font-size: 15px; text-align: right; }
.symbol { font-size: 16px; white-space: nowrap; }
.summary { top: 59px; display: grid; grid-template-columns: minmax(0, 1fr) 250px; gap: 18px; }
.latest span { display: block; font-size: 14px; line-height: 16px; }
.latest strong { position: relative; top: -9px; display: block; line-height: 70px; white-space: nowrap; }
.gain { --trend: #008000; }
.loss { --trend: #c00000; }
.change-card { height: 86px; display: grid; grid-template-columns: 48px minmax(0, 1fr); grid-template-rows: 42px 25px; align-items: end; gap: 0 8px; padding: 8px 15px; border-radius: 4px; color: #fff; background: var(--trend, #000); white-space: nowrap; }
.change-card span { align-self: start; font-size: 14px; }
.change-card strong { grid-column: 2; text-align: right; line-height: 1.05; }
.quote-notes { top: 146px; display: flex; align-items: baseline; gap: 12px; font-size: 12px; line-height: 19px; white-space: nowrap; }
figure { top: 165px; height: 223px; }
figcaption { height: 21px; display: flex; justify-content: space-between; align-items: baseline; gap: 10px; font-size: 12px; white-space: nowrap; }
h2 { font-size: 15px; }
.history-notes { display: flex; gap: 10px; }
figure svg { display: block; width: 760px; height: 200px; }
.empty-chart { height: 173px; margin-top: 6px; border-top: 1px dashed; border-bottom: 1px dashed; display: grid; place-items: center; font-size: 24px; }
.stats { top: 389px; border-top: 1px solid; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); font-size: 14px; text-align: center; padding-top: 5px; white-space: nowrap; }
.stats div + div { border-left: 1px solid; }
.stats dd { font-weight: 700; line-height: 31px; color: var(--trend, #000); }
footer { position: absolute; bottom: 0; width: 800px; height: 28px; background: #000; color: #fff; padding: 0 16px; display: grid; grid-template-columns: 148px 102px 78px 78px 1fr 68px 119px; align-items: center; gap: 7px; font-size: 12px; white-space: nowrap; }
footer time, .version { text-align: right; }
.network, .battery { display: flex; gap: 6px; align-items: center; }
.signal { flex: 0 0 19px; width: 19px; height: 17px; }
.battery { justify-content: end; }
.battery svg { width: 34px; height: 16px; }
.page-position { text-align: center; }
`;

const dateTime = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const statusText = {
  ready: "",
  stale: "古い情報",
  unavailable: "取得不可",
  unconfigured: "未設定",
} as const;

const marketState = {
  open: "取引中",
  closed: "休場",
  unknown: "市場状態不明",
} as const;
const plotWidth = 680;
const plotTop = 6;
const plotHeight = 160;

function shortDate(date: string) {
  return date.slice(5).replace("-", "/");
}

function marketTime(time: number | null) {
  return time == null || !Number.isFinite(new Date(time).getTime())
    ? "—"
    : dateTime.format(time);
}

function trend(id: MarketId, change: number | null) {
  if (!change) return "";
  const improves = id === "vix" ? change < 0 : change > 0;
  return improves ? "gain" : "loss";
}

function historyPoints(history: MarketDetail["history"]) {
  const items = sectionItems(history);
  if (
    !items ||
    !calendarDate(items.from) ||
    !calendarDate(items.to) ||
    items.from >= items.to
  ) {
    return null;
  }
  const byDate = new Map<string, number>();
  for (const { date, close } of items.points) {
    if (
      calendarDate(date) &&
      date >= items.from &&
      date <= items.to &&
      Number.isFinite(close) &&
      close >= 0
    ) {
      byDate.set(date, close);
    }
  }
  const points = [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b));
  return { from: items.from, to: items.to, points };
}

type Series = NonNullable<ReturnType<typeof historyPoints>>;

function monthLabels(from: number, to: number, x: (date: number) => number) {
  const month = new Date(from);
  const labels: string[] = [];
  const startMonth = month.getUTCMonth() + 1;
  month.setUTCMonth(month.getUTCMonth() + 1, 1);
  if (x(month.getTime()) >= 30) {
    labels.push(`<text x="0" y="189">${startMonth}月</text>`);
  }
  while (month.getTime() <= to) {
    const at = Math.min(plotWidth - 27, x(month.getTime()));
    labels.push(
      `<text x="${at.toFixed(1)}" y="189">${month.getUTCMonth() + 1}月</text>`,
    );
    month.setUTCMonth(month.getUTCMonth() + 1);
  }
  return labels.join("");
}

function chart(series: Series | null, low: number, high: number) {
  if (!series?.points.length) return '<div class="empty-chart">—</div>';
  const from = Date.parse(series.from);
  const to = Date.parse(series.to);
  const x = (date: number) => ((date - from) / (to - from)) * plotWidth;
  const padding =
    high === low ? Math.max(high * 0.02, 0.01) : (high - low) * 0.07;
  const floor = Math.max(0, low - padding);
  const ceiling = Math.min(Number.MAX_VALUE, high + padding);
  const range = ceiling - floor;
  const y = (close: number) =>
    plotTop + ((ceiling - close) / range) * plotHeight;
  const horizontalGrid = Array.from({ length: 5 }, (_, index) => {
    const at = plotTop + (plotHeight * index) / 4;
    const price = marketValue(ceiling - range * (index / 4));
    return `<path d="M0 ${at}H${plotWidth}" stroke="#777" stroke-dasharray="3 6" shape-rendering="crispEdges"/><text x="760" y="${at + 5}" text-anchor="end" font-size="${valueSize(price, 12, 73)}">${price}</text>`;
  }).join("");
  const points = series.points.map(
    ([date, close]) => [x(Date.parse(date)), y(close)] as const,
  );
  const trace =
    points.length === 1
      ? `<circle cx="${points[0][0].toFixed(2)}" cy="${points[0][1].toFixed(2)}" r="3" fill="#0000c0"/>`
      : `<polyline points="${points.map(([left, top]) => left.toFixed(2) + "," + top.toFixed(2)).join(" ")}" fill="none" stroke="#0000c0" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`;
  return `<svg viewBox="0 0 760 200" aria-label="3か月の日次終値グラフ" role="img" font-size="13">${horizontalGrid}${trace}${monthLabels(from, to, x)}</svg>`;
}

function statistic(label: string, value: string, tone = "") {
  return `<div><dt>${label}</dt><dd class="${tone}" style="font-size:${valueSize(value, 24, 175)}px">${value}</dd></div>`;
}

export function marketDetailHtml(
  detail: MarketDetail,
  options: MarketDetailOptions = {},
): string {
  const timestamp = new Date(detail.renderedAt);
  const { id } = detail;
  const instrument = marketInstruments[id];
  const title = id === "nasdaq" ? "NASDAQ総合" : instrument.name;
  const quote = sectionItems(detail.quote);
  const price = marketValue(quote?.price);
  const direction = quote?.change ?? quote?.changePercent ?? null;
  const arrow =
    direction == null ? "" : direction > 0 ? "▲ " : direction < 0 ? "▼ " : "→ ";
  const change = marketValue(quote?.change, true);
  const percent = arrow + marketValue(quote?.changePercent, true, "%");
  const series = historyPoints(detail.history);
  const points = series?.points ?? [];
  const closes = points.map(([, close]) => close);
  const low = Math.min(...closes);
  const high = Math.max(...closes);
  const first = closes[0];
  const last = closes.at(-1);
  const performance =
    last != null && closes.length > 1 && first > 0
      ? (last / first - 1) * 100
      : NaN;
  const periodChange = Number.isFinite(performance) ? performance : null;
  const historyStatus = statusText[detail.history.status];
  const showFetchTimes = options.includeFetchTimes !== false;
  const referenceTime =
    quote?.kind === "daily"
      ? marketTime(quote.quoteAt).split(" ")[0]
      : marketTime(quote?.quoteAt ?? null);
  const html = `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:">
<title>Vistink ${escape(title)}</title><style>${css}</style></head><body><main id="dashboard">
<header><h1>${escape(title)}</h1><span class="location cut">${escape(detail.location ?? "")}</span><span class="symbol">${escape(instrument.symbol)}</span></header>
<section class="summary" aria-label="現在値と前日比">
<p class="latest"><span>最新価格</span><strong style="font-size:${valueSize(price, 72, 486)}px">${price}</strong></p>
<p class="change-card ${trend(id, direction)}"><span>前日比</span><strong style="font-size:${valueSize(change, 32, 164)}px">${change}</strong><strong style="font-size:${valueSize(percent, 23, 164)}px">${percent}</strong></p></section>
<div class="quote-notes"><span>価格基準 ${referenceTime}</span>${showFetchTimes ? `<span>価格取得 ${marketTime(detail.quoteFetchedAt)}</span>` : ""}${quote ? `<span>${quote.kind === "daily" ? "日次終値" : "遅延価格"}</span><span>${marketState[quote.marketState]}</span>` : ""}${statusText[detail.quote.status] ? `<strong>${statusText[detail.quote.status]}</strong>` : ""}</div>
<figure><figcaption><h2>3か月の終値</h2><div class="history-notes">${series ? `<span>${shortDate(series.from)} – ${shortDate(series.to)}</span>` : ""}${points.length ? `<span>最終取引日 ${shortDate(points.at(-1)![0])}</span>` : ""}${showFetchTimes && "items" in detail.history ? `<span>履歴取得 ${marketTime(detail.history.items.fetchedAt)}</span>` : ""}${historyStatus ? `<strong>履歴 ${historyStatus}</strong>` : ""}</div></figcaption>${chart(series, low, high)}</figure>
<dl class="stats">${statistic("前日終値", marketValue(quote?.previousClose))}${statistic("3か月最高終値", marketValue(high))}${statistic("3か月最低終値", marketValue(low))}${statistic("3か月騰落率", marketValue(periodChange, true, "%"), trend(id, periodChange))}</dl>
${deviceFooter(detail.device, timestamp, jstDate(timestamp), detail.position, options.pageCount)}
</main></body></html>`;
  return options.fontDataBase64
    ? embedDashboardFont(html, options.fontDataBase64)
    : html;
}
