import {
  marketIndexIds,
  marketInstruments,
  type MarketQuote,
} from "../market.ts";
import { currencyAmount } from "./money.ts";
import { weatherIcon } from "./icons.ts";
import type { Dashboard, Renewal, Section } from "./model.ts";

export const width = 800;
export const height = 480;

const tokyo = "Asia/Tokyo";
const dateLabel = new Intl.DateTimeFormat("ja-JP", {
  timeZone: tokyo,
  month: "long",
  day: "numeric",
});
const eraYear = new Intl.DateTimeFormat("ja-JP", {
  timeZone: tokyo,
  calendar: "japanese",
  era: "long",
  year: "numeric",
});
const weekday = new Intl.DateTimeFormat("ja-JP", {
  timeZone: tokyo,
  weekday: "long",
});
const dateKey = new Intl.DateTimeFormat("sv-SE", {
  timeZone: tokyo,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const clock = new Intl.DateTimeFormat("ja-JP", {
  timeZone: tokyo,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const marketNumber = new Intl.NumberFormat("ja-JP", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const marketDate = new Intl.DateTimeFormat("ja-JP", {
  timeZone: tokyo,
  month: "2-digit",
  day: "2-digit",
});

export const deviceFooterCss = `footer { position: absolute; bottom: 0; width: 800px; height: 28px; background: #000; color: #fff; padding: 0 16px; display: grid; grid-template-columns: 156px 112px 78px 1fr 68px 133px; align-items: center; gap: 8px; font-size: 12px; white-space: nowrap; }
footer time, .version { text-align: right; }
.network, .battery { display: flex; gap: 6px; align-items: center; }
.signal { flex: 0 0 19px; width: 19px; height: 17px; }
.battery { justify-content: end; }
.battery svg { width: 34px; height: 16px; }`;

const css = `
:root { color-scheme: light; font-family: 'Vistink Noto', 'Noto Sans JP', 'Noto Sans CJK JP', 'Hiragino Sans', sans-serif; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body { color: #000; background: #fff; }
#dashboard { position: relative; width: 800px; height: 480px; overflow: hidden; font-variant-numeric: tabular-nums; }
h1, h2, h3, p { margin: 0; }
.red { color: #c00000; } .blue { color: #0000c0; }
.cut { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
header, .current, .market, .subscriptions { position: absolute; left: 16px; width: 768px; }
header { height: 45px; border-bottom: 2px solid; display: flex; align-items: center; justify-content: space-between; gap: 16px; }
h1 { font-size: 27px; white-space: nowrap; }
.weekday { margin-left: 9px; font-size: 21px; font-weight: 400; }
.location { max-width: 432px; font-size: 19px; text-align: right; }
.current { top: 56px; height: 132px; display: grid; grid-template-columns: 490px 1fr; gap: 12px; }
.weather-card { position: relative; background: #fff; border: 1px solid #000; border-radius: 5px; }
.weather-card.sun { background: #ff0; border-color: #ff0; }
.weather-card.rain { background: #0000c0; border-color: #0000c0; color: #fff; }
.weather-card.sun svg circle { fill: #fff; stroke: none; }
.weather-card.sun svg path { stroke: #fff; stroke-width: 3px; }
.weather-card.rain svg [fill="#0000c0"] { fill: #fff; }
.weather-card.rain svg [stroke="#0000c0"] { stroke: #fff; }
.weather-card > svg, .outside { position: absolute; top: 50%; translate: 0 -50%; }
.weather-card > svg { left: 5px; width: 107px; height: 107px; }
.outside { left: 109px; width: 172px; font-size: 82px; line-height: 104px; font-weight: 700; text-align: center; white-space: nowrap; }
.outside.compact { font-size: 58px; }
.weather { position: absolute; left: 284px; top: 5px; right: 16px; }
.conditions { height: 32px; display: flex; gap: 5px; align-items: baseline; font-size: 24px; font-weight: 700; line-height: 32px; }
.weather-status { flex-shrink: 0; }
.conditions.compact { font-size: 17px; }
.weather-status, .sub-status { font-size: 12px; font-weight: 400; }
.extrema { display: flex; justify-content: space-between; gap: 8px; font-size: 22px; line-height: 27px; white-space: nowrap; }
.extrema small { font-size: 14px; }
.details { margin: 0; font-size: 13px; line-height: 26px; white-space: nowrap; }
.details > div { display: flex; justify-content: space-between; align-items: baseline; gap: 4px; }
.details dt small { font-size: 11px; }
.details dd { margin: 0; font-size: 18px; font-weight: 700; }
.details dd small { margin-left: 3px; font-size: 14px; }
.indoor { height: 90px; border: 2px solid; border-radius: 5px; padding: 10px 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); font-size: 14px; line-height: 19px; }
.indoor div { display: grid; align-content: center; justify-items: center; white-space: nowrap; }
.indoor div + div { border-left: 1px solid; }
.indoor strong { display: block; font-size: 34px; line-height: 45px; }
.indoor strong.compact { font-size: 26px; }
.fx { height: 34px; margin-top: 8px; padding: 0 10px 0 12px; background: #0000c0; color: #fff; border-radius: 3px; display: flex; align-items: center; gap: 8px; font-size: 15px; font-weight: 700; white-space: nowrap; }
.fx strong { margin-left: auto; line-height: 32px; }
.fx small { display: grid; font-size: 11px; font-weight: 400; line-height: 13px; }
.market { top: 197px; }
.market-heading { height: 27px; display: flex; justify-content: space-between; align-items: baseline; }
.market-heading span { font-size: 12px; }
.quotes { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 7px; }
.quote { height: 104px; color: var(--movement, #000); border: 2px solid; border-radius: 5px; text-align: center; white-space: nowrap; }
.quote.gain { --movement: #008000; }
.quote.loss { --movement: #c00000; }
.quote h3 { height: 24px; background: var(--movement, #000); color: #fff; font-size: 15px; line-height: 22px; }
.quote-price { color: #000; font-weight: 700; line-height: 29px; }
.quote-change { line-height: 19px; }
.quote-percent { font-weight: 700; line-height: 24px; }
.quote.has-note .quote-price { line-height: 27px; }
.quote.has-note .quote-change, .quote.has-note .quote-percent { line-height: 17px; }
.quote-note { color: #000; font-size: 11px; line-height: 13px; }
.subscriptions { top: 334px; height: 118px; }
h2 { font-size: 15px; }
.sub-status { margin-left: 12px; }
.renewals { position: absolute; inset: 24px 0 0; display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); }
.renewal { display: grid; grid-template-rows: 16px 48px 26px; place-items: center; }
.renewal time { font-size: 13px; }
.badge { width: 48px; height: 43px; border-radius: 7px; display: grid; place-items: center; color: #fff; font-weight: 700; font-size: 19px; }
.logo { width: 48px; height: 48px; object-fit: contain; background: #fff; }
.badge-black { background: #000; } .badge-red { background: #c00000; }
.badge-blue { background: #0000c0; } .badge-green { background: #008000; }
.amount { font-weight: 700; font-size: 20px; white-space: nowrap; }
.amount.medium { font-size: 16px; }
.amount.long { font-size: 12px; }
.amount.extra-long { font-size: 9px; }
${deviceFooterCss}
`;

const statuses = {
  ready: "",
  stale: "古い情報",
  unavailable: "取得不可",
  unconfigured: "未設定",
} as const;

export function escape(value: string) {
  return value.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character];
  });
}

export function sectionItems<T>(section: Section<T>): T | null {
  return "items" in section ? section.items : null;
}

function measure(value: number | null | undefined, unit: string, digits = 0) {
  return value == null || !Number.isFinite(value)
    ? "--"
    : `${value.toFixed(digits).replace("-", "−")}${unit}`;
}

function asJstDate(date: string) {
  return new Date(`${date}T00:00:00+09:00`);
}

function dayOffset(date: string, offset: number) {
  return dateKey.format(asJstDate(date).getTime() + offset * 86_400_000);
}

export function marketValue(value?: number | null, signed = false, unit = "") {
  if (value == null || !Number.isFinite(value)) return "—";
  const magnitude = Math.abs(value);
  const formatted =
    magnitude >= 1e12
      ? magnitude.toExponential(2)
      : marketNumber.format(magnitude);
  const sign = value < 0 ? "−" : signed && value > 0 ? "+" : "";
  return `${sign}${formatted}${unit}`;
}

function marketNotes(section: Section<MarketQuote>) {
  const quote = sectionItems(section);
  const notes: string[] = [];
  if (quote?.kind === "daily") {
    const day = new Date(quote.quoteAt);
    notes.push(
      Number.isNaN(day.getTime()) ? "日次" : `日次 ${marketDate.format(day)}`,
    );
  }
  if (section.status === "stale") notes.push(statuses.stale);
  return notes;
}

export function valueSize(value: string, preferred: number, space: number) {
  return Math.min(preferred, Math.floor(space / (value.length * 0.66)));
}

function indexCard(
  id: (typeof marketIndexIds)[number],
  section: Section<MarketQuote>,
) {
  const quote = sectionItems(section);
  const direction = quote?.change ?? quote?.changePercent ?? null;
  const rising = direction != null && direction > 0;
  const falling = direction != null && direction < 0;
  const gain = id === "vix" ? falling : rising;
  const loss = id === "vix" ? rising : falling;
  const tone = gain ? " gain" : loss ? " loss" : "";
  const arrow = rising ? "▲ " : falling ? "▼ " : direction === 0 ? "→ " : "";
  const price = marketValue(quote?.price);
  const change = marketValue(quote?.change, true);
  const percent = arrow + marketValue(quote?.changePercent, true, "%");
  const note = marketNotes(section).join("・");
  return `<article class="quote${tone}${note ? " has-note" : ""}">
<h3>${escape(marketInstruments[id].name)}</h3>
<p class="quote-price" style="font-size:${valueSize(price, 25, 134)}px">${price}</p>
<p class="quote-change" style="font-size:${valueSize(change, 14, 134)}px">${change}</p>
<p class="quote-percent" style="font-size:${valueSize(percent, 17, 134)}px">${percent}</p>
${note ? `<p class="quote-note">${note}</p>` : ""}</article>`;
}

function renewalCell(renewal: Renewal, today: string, urgentThrough: string) {
  const date = renewal.date.slice(5).replace("-", "/");
  const urgent = renewal.date >= today && renewal.date <= urgentThrough;
  const amount = currencyAmount(renewal);
  const amountSize =
    amount.length > 21
      ? "extra-long"
      : amount.length > 16
        ? "long"
        : amount.length > 10
          ? "medium"
          : "";
  const initials = [...renewal.initials.trim()].slice(0, 2).join("") || "--";
  const logo = renewal.logoPng;
  const mark =
    logo &&
    logo.length <= 20_000 &&
    /^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(logo)
      ? `<img class="logo" src="data:image/png;base64,${logo}" alt="${escape(initials)}">`
      : `<div class="badge badge-${renewal.badgeColor}">${escape(initials)}</div>`;
  const fit =
    amount.length > 26
      ? ` style="font-size:${Math.floor(225 / amount.length)}px"`
      : "";
  return `<div class="renewal"><time datetime="${escape(renewal.date)}"${urgent ? ' class="red"' : ""}>${escape(date)}</time>
  ${mark}
  <div class="amount ${amountSize}"${fit}>${escape(amount)}</div></div>`;
}

export function deviceFooter(
  device: Dashboard["device"],
  timestamp: Date,
  today: string,
  position?: number,
  pageCount = 7,
) {
  const { battery, ssid, ipv4, rssi, version } = device;
  const fill =
    battery == null || !Number.isFinite(battery)
      ? 0
      : Math.max(0, Math.min(26, Math.round(battery * 0.26)));
  return `<footer aria-label="端末情報">
  <span class="network"><svg class="signal" viewBox="0 0 19 17" aria-hidden="true"><path d="M0 17v-4h3v4zm5 0V9h3v8zm5 0V5h3v12zm5 0V1h3v16z" fill="#fff"/></svg>
  <span class="cut" data-field="ssid" title="${escape(ssid ?? "--")}">${escape(ssid ?? "--")}</span></span>
  <span data-field="ipv4">${escape(ipv4 ?? "--")}</span><span>${measure(rssi, " dBm")}</span>${position === undefined ? "" : `<span class="page-position">${position} / ${pageCount}</span>`}
  <time datetime="${timestamp.toISOString()}">更新 ${today.replaceAll("-", "/")} ${clock.format(timestamp)}</time>
  <span class="battery"><svg viewBox="0 0 34 16" aria-hidden="true"><rect x="1" y="1.5" width="29" height="13" rx="1" fill="none" stroke="#fff" stroke-width="1.5"/><rect x="31" y="5" width="3" height="6" fill="#fff"/><rect x="3" y="4" width="${fill}" height="8" fill="#008000"/></svg>${measure(battery, "%")}</span>
  <span class="version cut" title="Vistink v${escape(version ?? "--")}">Vistink v${escape(version ?? "--")}</span></footer>`;
}

function fontCss(base64?: string) {
  return base64 && /^[A-Za-z0-9+/]+={0,2}$/.test(base64)
    ? `@font-face { font-family: 'Vistink Noto'; src: url(data:font/woff2;base64,${base64}) format('woff2'); font-weight: 100 900; }`
    : "";
}

export function embedDashboardFont(html: string, base64: string) {
  return html.replace("<style>", () => "<style>" + fontCss(base64));
}

export function dashboardHtml(
  data: Dashboard,
  fontDataBase64?: string,
): string {
  const timestamp = new Date(data.renderedAt);
  const today = dateKey.format(timestamp);
  const headerDate = `${today.slice(0, 4)}年（${eraYear.format(timestamp)}）${dateLabel.format(timestamp)}`;
  const weather = sectionItems(data.weather);
  const icon = weather?.icon ?? "unknown";
  const fx = data.market.usdJpy;
  const fxValue = marketValue(sectionItems(fx)?.price);
  const fxNotes = marketNotes(fx);
  const delayed = marketIndexIds.some(
    (id) => sectionItems(data.market[id])?.kind === "delayed",
  );
  const renewals = sectionItems(data.renewals);
  const outside = measure(weather?.outside, "°");
  const inside = measure(data.inside.temperature, "°C", 1);
  const wind = measure(weather?.wind, "", 1);
  const location = escape(data.location ?? "未設定");
  const sorted = [...(renewals ?? [])]
    .filter((item) => item.date >= today)
    .sort((a, b) => a.date.localeCompare(b.date));
  const renewalStatus =
    statuses[data.renewals.status] ||
    (sorted.length === 0 ? "更新予定なし" : "");
  const urgentThrough = dayOffset(today, 3);
  const font = fontCss(fontDataBase64);

  return `<!doctype html>
<html lang="ja">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:">
<title>Vistink ダッシュボード</title><style>${font}\n${css}</style></head>
<body><main id="dashboard">
<header><h1>${headerDate} <span class="weekday">${weekday.format(timestamp)}</span></h1><span class="location cut" title="${location}">${location}</span></header>
<section class="current" aria-label="現在の天気と室内環境">
<div class="weather-card ${icon}">${weatherIcon(icon)}
<div class="outside${outside.length > 3 ? " compact" : ""}" data-field="outside">${outside}</div>
<div class="weather">
<p class="conditions${(weather?.description.length ?? 0) > 7 ? " compact" : ""}"><span class="cut">${escape(weather?.description ?? "--")}</span> <span class="weather-status">${statuses[data.weather.status]}</span></p>
<p class="extrema"><span><small>最高</small> <strong>${measure(weather?.high, "°")}</strong></span><span><small>最低</small> <strong>${measure(weather?.low, "°")}</strong></span></p>
<dl class="details">
<div><dt>降水確率<small>（${weather?.source ? "現在の時間帯" : "次の1h"}）</small></dt><dd>${measure(weather?.rainChance, "%")}</dd></div>
<div><dt>風速</dt><dd>${wind}${wind === "--" ? "" : "<small>m/s</small>"}</dd></div>
</dl></div></div>
<div class="metrics"><div class="indoor"><div>室温<strong class="red${inside.length > 6 ? " compact" : ""}">${inside}</strong></div><div>湿度<strong class="blue">${measure(data.inside.humidity, "%")}</strong></div></div>
<div class="fx"><span>USD/JPY</span>${fxNotes.length ? `<small>${fxNotes.map((note) => `<span>${note}</span>`).join("")}</small>` : ""}<strong style="font-size:${valueSize(fxValue, 25, fxNotes.length ? 100 : 170)}px">${fxValue}</strong></div>
</div></section>
<section class="market" aria-labelledby="market-heading">
<div class="market-heading"><h2 id="market-heading">主要市場指数</h2>${delayed ? "<span>遅延値</span>" : ""}</div>
<div class="quotes">${marketIndexIds.map((id) => indexCard(id, data.market[id])).join("")}</div></section>
<section class="subscriptions" aria-label="サブスクリプション更新予定">
<div class="sub-heading"><h2>サブスクリプション更新予定<span class="sub-status">${renewalStatus}</span></h2></div>
<div class="renewals">${sorted
    .slice(0, 5)
    .map((item) => renewalCell(item, today, urgentThrough))
    .join("")}</div></section>
${deviceFooter(data.device, timestamp, today)}
</main></body></html>`;
}
