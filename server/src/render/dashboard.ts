import { currencyAmount } from "./money.ts";
import { weatherIcon } from "./icons.ts";
import type { Dashboard, ForecastDay, Renewal, Section } from "./model.ts";

export const width = 800;
export const height = 480;

const tokyo = "Asia/Tokyo";
const dateLabel = new Intl.DateTimeFormat("ja-JP", {
  timeZone: tokyo,
  month: "long",
  day: "numeric",
  weekday: "long",
});
const weekday = new Intl.DateTimeFormat("ja-JP", {
  timeZone: tokyo,
  weekday: "short",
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

const css = `
:root { color-scheme: light; font-family: 'Vistink Noto', 'Noto Sans JP', 'Noto Sans CJK JP', 'Hiragino Sans', sans-serif; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body { color: #000; background: #fff; }
#dashboard { position: relative; width: 800px; height: 480px; overflow: hidden; font-variant-numeric: tabular-nums; }
h1, h2, p { margin: 0; }
.red { color: #c00000; } .blue { color: #0000c0; }
.cut { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
header, .current, .forecast, .subscriptions { position: absolute; left: 20px; width: 760px; }
header { height: 48px; border-bottom: 2px solid; display: flex; align-items: center; justify-content: space-between; gap: 16px; }
h1 { font-size: 25px; white-space: nowrap; }
.location { max-width: 432px; font-size: 19px; text-align: right; }
.current { top: 48px; height: 142px; }
.current > svg { position: absolute; top: 29px; left: 7px; width: 84px; height: 84px; }
.outside { position: absolute; left: 96px; top: 17px; width: 182px; font-size: 82px; line-height: 1.25; font-weight: 700; white-space: nowrap; }
.outside.compact { font-size: 62px; top: 38px; }
.weather { position: absolute; left: 282px; top: 20px; width: 240px; }
.conditions { height: 34px; font-size: 25px; font-weight: 700; line-height: 34px; }
.conditions.source { display: flex; gap: 5px; align-items: baseline; }
.conditions.source .weather-status { flex-shrink: 0; }
.conditions.compact { font-size: 17px; }
.weather-status, .sub-status { font-size: 12px; font-weight: 400; }
.extrema { display: flex; justify-content: space-between; padding-right: 46px; font-size: 21px; font-weight: 700; line-height: 28px; white-space: nowrap; }
.details { display: grid; grid-template-columns: 150px 1fr; margin: 4px 0 0; font-size: 13px; line-height: 19px; white-space: nowrap; }
.details dt small { font-size: 12px; }
.details dd { margin: 0; font-size: 24px; font-weight: 700; line-height: 32px; }
.details dd small { margin-left: 3px; font-size: 14px; }
.metrics { position: absolute; top: 16px; left: 530px; width: 230px; height: 121px; border-left: 1px solid; padding: 8px 0 0 19px; }
.indoor { display: grid; grid-template-columns: 1fr 80px; font-size: 14px; line-height: 19px; }
.indoor strong { display: block; font-size: 29px; line-height: 35px; }
.indoor div:last-child strong { text-align: right; }
.fx { margin-top: 8px; font-size: 14px; white-space: nowrap; }
.fx-caption, .fx-rate { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
.fx-caption { line-height: 19px; }
.fx-rate strong { font-size: 28px; line-height: 32px; }
.fx-rate span { font-weight: 700; line-height: 19px; }
.forecast { top: 190px; height: 107px; border-top: 1px solid; border-bottom: 2px solid; display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); padding: 13px 0 14px; }
.day { text-align: center; display: grid; grid-template-rows: 16px 42px 23px; place-items: center; }
.day + .day { border-left: 1px solid; }
.day time { font-size: 17px; font-weight: 700; }
.day svg { width: 43px; height: 42px; }
.day p { font-size: 17px; font-weight: 700; white-space: nowrap; }
.subscriptions { top: 297px; height: 153px; }
.sub-heading { position: absolute; top: 6px; width: 100%; }
h2 { font-size: 17px; }
.sub-status { margin-left: 12px; }
.renewals { position: absolute; inset: 32px 0 0; display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); }
.renewal { display: grid; grid-template-rows: 24px 56px 33px; place-items: center; }
.renewal time { font-size: 14px; }
.badge { width: 56px; height: 56px; border-radius: 8px; display: grid; place-items: center; color: #fff; font-weight: 700; font-size: 24px; }
.logo { width: 56px; height: 56px; object-fit: contain; background: #fff; }
.badge-black { background: #000; } .badge-red { background: #c00000; }
.badge-blue { background: #0000c0; } .badge-green { background: #008000; }
.amount { margin-top: 3px; font-weight: 700; font-size: 22px; white-space: nowrap; }
.amount.medium { font-size: 16px; }
.amount.long { font-size: 12px; }
.amount.extra-long { font-size: 9px; }
footer { position: absolute; bottom: 0; width: 800px; height: 30px; background: #000; color: #fff; padding: 0 20px; display: grid; grid-template-columns: 156px 112px 78px 1fr 68px 133px; align-items: center; gap: 8px; font-size: 12px; white-space: nowrap; }
footer time, .version { text-align: right; }
.network, .battery { display: flex; gap: 6px; align-items: center; }
.signal { flex: 0 0 19px; width: 19px; height: 17px; }
.battery { justify-content: end; }
.battery svg { width: 34px; height: 16px; }
`;

const statuses = {
  ready: "",
  stale: "古い情報",
  unavailable: "取得不可",
  unconfigured: "未設定",
} as const;

function escape(value: string) {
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

function sectionItems<T>(section: Section<T>): T | null {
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

function forecastCell(date: string, forecast?: ForecastDay) {
  const label = `${weekday.format(asJstDate(date))} ${Number(date.slice(8))}`;
  return `<div class="day"><time datetime="${date}">${label}</time>${weatherIcon(forecast?.icon ?? "unknown")}
  <p><span class="red">${measure(forecast?.high, "°")}</span> / <span class="blue">${measure(forecast?.low, "°")}</span></p></div>`;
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

function deviceFooter(
  device: Dashboard["device"],
  timestamp: Date,
  today: string,
) {
  const { battery, ssid, ipv4, rssi, version } = device;
  const fill =
    battery == null || !Number.isFinite(battery)
      ? 0
      : Math.max(0, Math.min(26, Math.round(battery * 0.26)));
  return `<footer aria-label="端末情報">
  <span class="network"><svg class="signal" viewBox="0 0 19 17" aria-hidden="true"><path d="M0 17v-4h3v4zm5 0V9h3v8zm5 0V5h3v12zm5 0V1h3v16z" fill="#fff"/></svg>
  <span class="cut" data-field="ssid" title="${escape(ssid ?? "--")}">${escape(ssid ?? "--")}</span></span>
  <span data-field="ipv4">${escape(ipv4 ?? "--")}</span><span>${measure(rssi, " dBm")}</span>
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
  const weather = sectionItems(data.weather);
  const fx = sectionItems(data.fx);
  const fxDate = fx?.observedAt;
  const fxStatus = statuses[data.fx.status];
  const renewals = sectionItems(data.renewals);
  const outside = measure(weather?.outside, "°");
  const wind = measure(weather?.wind, "", 1);
  const location = escape(data.location ?? "未設定");
  const forecastByDate = new Map(
    weather?.forecast.map((day) => [day.date, day]) ?? [],
  );
  const forecast = Array.from({ length: 7 }, (_, index) => {
    const date = dayOffset(today, index + 1);
    return forecastCell(date, forecastByDate.get(date));
  }).join("");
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
<header><h1>${dateLabel.format(timestamp).replace("日", "日 ")}</h1><span class="location cut" title="${location}">${location}</span></header>
<section class="current" aria-label="現在の天気と室内環境">
${weatherIcon(weather?.icon ?? "unknown")}
<div class="outside${outside.length > 3 ? " compact" : ""}" data-field="outside">${outside}</div>
<div class="weather">
<p class="conditions cut${weather?.source ? " source" : ""}${(weather?.description.length ?? 0) > 7 ? " compact" : ""}"><span class="cut">${escape(weather?.description ?? "--")}</span> <span class="weather-status">${statuses[data.weather.status]}</span></p>
<p class="extrema"><span class="red">最高 ${measure(weather?.high, "°")}</span><span class="blue">最低 ${measure(weather?.low, "°")}</span></p>
<dl class="details">
<div><dt>降水確率<small>（${weather?.source ? "現在の時間帯" : "次の1h"}）</small></dt><dd>${measure(weather?.rainChance, "%")}</dd></div>
<div><dt>風速</dt><dd>${wind}${wind === "--" ? "" : "<small>m/s</small>"}</dd></div>
</dl></div>
<div class="metrics"><div class="indoor"><div>室温<strong>${measure(data.inside.temperature, "°C", 1)}</strong></div><div>湿度<strong>${measure(data.inside.humidity, "%")}</strong></div></div>
<div class="fx">
<p class="fx-caption"><span>USD/JPY</span>${fxDate ? `<time datetime="${escape(fxDate)}">日次基準値 ${escape(fxDate.slice(5).replace("-", "/"))}</time>` : fxStatus ? "" : "<span>日次基準値</span>"}</p>
<p class="fx-rate"><strong>${measure(fx?.rate, "", 2)}</strong>${fxStatus ? `<span>${fxStatus}</span>` : ""}</p>
</div></div></section>
<section class="forecast" aria-label="翌日から7日間の予報">${forecast}</section>
<section class="subscriptions" aria-label="サブスクリプション更新予定">
<div class="sub-heading"><h2>サブスクリプション更新予定<span class="sub-status">${renewalStatus}</span></h2></div>
<div class="renewals">${sorted
    .slice(0, 5)
    .map((item) => renewalCell(item, today, urgentThrough))
    .join("")}</div></section>
${deviceFooter(data.device, timestamp, today)}
</main></body></html>`;
}
