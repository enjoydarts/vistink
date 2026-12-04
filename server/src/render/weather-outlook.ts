import { jstDate } from "../jst.ts";
import type { SurfaceWeatherMap, WeatherOverview } from "../providers/jma.ts";
import type { WeatherSource } from "../storage/weather-cache.ts";
import {
  deviceFooter,
  deviceFooterCss,
  embedDashboardFont,
  escape,
} from "./dashboard.ts";
import type { Dashboard } from "./model.ts";

export interface WeatherOutlook {
  renderedAt: string;
  device: Dashboard["device"];
  position: number;
  pageCount: number;
  overview: WeatherSource<WeatherOverview>;
  map: WeatherSource<SurfaceWeatherMap>;
  areaUnknown: boolean;
  sample?: boolean;
}

const css = `
:root { color-scheme: light; font-family: 'Vistink Noto', 'Noto Sans JP', 'Noto Sans CJK JP', 'Hiragino Sans', sans-serif; }
* { box-sizing: border-box; }
body, h1, h2, p, figure { margin: 0; }
body { background: #fff; color: #000; }
main { --blue: #0000c0; --yellow: #ff0; position: relative; width: 800px; height: 480px; padding-inline: 16px; display: grid; grid-template-rows: 45px 407px; font-variant-numeric: tabular-nums; }
header { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 16px; border-bottom: 2px solid; }
h1 { font-size: 27px; white-space: nowrap; }
.region { min-width: 0; font-size: 19px; text-align: right; line-height: 1.1; overflow-wrap: anywhere; }
.published time, .map time, .time-missing { font-size: 15px; white-space: nowrap; }
.published { color: var(--blue); font-weight: 700; }
.panels { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); grid-template-rows: minmax(0, 1fr); gap: 12px; padding-block: 11px 8px; }
.overview, .map { display: grid; grid-template-rows: 32px minmax(0, 1fr) 26px; border: 2px solid; border-radius: 5px; overflow: hidden; }
.overview { border-color: var(--yellow); }
.map { border-color: var(--blue); }
h2 { display: flex; justify-content: space-between; align-items: baseline; gap: 6px; font-size: 19px; line-height: 32px; padding-inline: 10px; }
h2 .status { font-size: 12px; font-weight: 400; white-space: nowrap; }
.overview h2 { background: var(--yellow); }
.map h2 { background: var(--blue); color: #fff; }
.overview-body { padding: 7px 12px 0; font-size: 21px; line-height: 29px; white-space: pre-wrap; line-break: strict; overflow-wrap: anywhere; tab-size: 1; }
.detail { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding-inline: 10px; font-size: 15px; line-height: 24px; white-space: nowrap; }
.attribution, .page-position { font-size: 12px; font-weight: 400; }
.part-number { padding: 0 6px; border-radius: 3px; background: var(--yellow); font-weight: 700; }
.map .detail { color: var(--blue); font-weight: 700; }
.map img { width: 100%; height: 100%; padding: 4px 8px 0; object-fit: contain; filter: grayscale(1) brightness(.76) contrast(2); }
.placeholder { display: grid; place-items: center; font-size: 20px; }
${deviceFooterCss}
footer { left: 0; }
footer .cut { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
`;

const jst = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const sentences = new Intl.Segmenter("ja", { granularity: "sentence" });
const graphemes = new Intl.Segmenter("ja", { granularity: "grapheme" });

function pageEnd(text: string) {
  // The left column fits 11 rows of 29px. Leave room for font fallback
  // and for Japanese line breaking to keep punctuation off the next line.
  let line = 1;
  let width = 0;
  for (const { segment, index } of graphemes.segment(text)) {
    const newline = /^[\r\n]/.test(segment);
    const columns = /\p{Extended_Pictographic}/u.test(segment) ? 2 : 1;
    if (newline || width + columns > 15) {
      if (line === 11) return index;
      line++;
      width = 0;
    }
    if (!newline) width += columns;
  }
  return text.length;
}

export function weatherOutlookParts(model: WeatherOutlook): readonly string[] {
  const overview = model.overview.value;
  if (!overview) return [""];
  const { headline, body } = overview;
  const text =
    headline.trim() && !body.includes(headline.trim())
      ? body.trim()
        ? headline + "\n\n" + body
        : headline
      : body;
  if (!text.trim()) return [""];

  const parts: string[] = [];
  let current = "";
  for (const { segment } of sentences.segment(text)) {
    const combined = current + segment;
    if (pageEnd(combined) === combined.length) {
      current = combined;
      continue;
    }
    if (current) parts.push(current);
    // An unusually long single sentence can require a grapheme-safe
    // break inside the sentence. The original chunks still join verbatim.
    current = segment;
    let end = pageEnd(current);
    while (end < current.length) {
      parts.push(current.slice(0, end));
      current = current.slice(end);
      end = pageEnd(current);
    }
  }
  if (current) parts.push(current);
  // Keep source whitespace in the original sequence, even when a run of
  // blank lines falls between screens.
  const content: string[] = [];
  let blank = "";
  for (const part of parts) {
    if (part.trim()) {
      content.push(blank + part);
      blank = "";
    } else {
      blank += part;
    }
  }
  content[content.length - 1] += blank;
  return content;
}

function sourceTime(label: string, value: string | undefined) {
  if (!value) return `<span class="time-missing">${label} —</span>`;
  return `<time datetime="${escape(value)}">${label} ${jst.format(new Date(value))} JST</time>`;
}

function sourceStatus(source: WeatherSource<unknown>) {
  const status = [
    source.failed ? "取得失敗" : "",
    source.stale ? "古い情報" : "",
  ]
    .filter(Boolean)
    .join("・");
  return status ? `<span class="status">${status}</span>` : "";
}

export function weatherOutlookHtml(
  model: WeatherOutlook,
  parts: readonly string[],
  part: number,
  fontDataBase64?: string,
) {
  const overview = model.overview.value;
  const surface = model.map.value;
  const timestamp = new Date(model.renderedAt);
  const body = parts[part - 1]?.replace(
    /^(?:[^\S\r\n]*[\r\n])+|(?:[\r\n][^\S\r\n]*)+$/g,
    "",
  );
  const area = overview?.areaName ?? (model.areaUnknown ? "対象地域不明" : "");
  const map =
    surface && /^[A-Za-z0-9+/]+={0,2}$/.test(surface.pngBase64)
      ? `<img src="data:image/png;base64,${surface.pngBase64}" alt="日本周辺の実況地上天気図">`
      : '<p class="placeholder">天気図を取得できません</p>';
  const emptyBody = model.areaUnknown
    ? "予報区域を特定できません"
    : overview
      ? "概況本文なし"
      : "概況を取得できません";
  const attribution = model.sample
    ? "サンプル・模擬天気図"
    : surface
      ? "出典：気象庁（天気図は表示用に加工）"
      : "出典：気象庁";
  const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=800, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:">
<title>Vistink 天気概況</title><style>${css}</style></head><body><main>
<header><h1>WEATHER OUTLOOK</h1><span class="region">${escape(area)}</span><span class="published">${sourceTime("発表", overview?.reportedAt)}</span></header>
<div class="panels"><section class="overview"><h2>天気概況${sourceStatus(model.overview)}</h2>
${body?.trim() ? `<p class="overview-body">${escape(body)}</p>` : `<p class="placeholder">${emptyBody}</p>`}
<p class="detail"><span class="attribution">${attribution}</span>${parts.length > 1 ? `<span class="part-number">${part} / ${parts.length}</span>` : ""}</p></section>
<figure class="map"><h2>日本周辺・実況地上天気図${sourceStatus(model.map)}</h2>${map}
<figcaption class="detail"><span class="page-position">${model.position} / ${model.pageCount}</span>${sourceTime("観測", surface?.observedAt)}</figcaption></figure></div>
${deviceFooter(model.device, timestamp, jstDate(timestamp))}
</main></body></html>`;
  return fontDataBase64 ? embedDashboardFont(html, fontDataBase64) : html;
}
