import type { SurfaceWeatherMap, WeatherOverview } from "../providers/jma.ts";
import type { WeatherSource } from "../storage/weather-cache.ts";
import { embedDashboardFont, escape } from "./dashboard.ts";

export interface WeatherOutlook {
  renderedAt: string;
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
main { width: 800px; height: 480px; padding-inline: 16px; display: grid; grid-template-rows: 48px 392px 40px; font-variant-numeric: tabular-nums; }
header { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 14px; border-bottom: 2px solid; }
h1 { font-size: 25px; letter-spacing: .02em; white-space: nowrap; }
.region { min-width: 0; font-size: 20px; font-weight: 700; text-align: right; line-height: 1.1; overflow-wrap: anywhere; }
time { font-size: 15px; white-space: nowrap; }
.panels { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); grid-template-rows: minmax(0, 1fr); }
.overview, .map { display: grid; grid-template-rows: 30px minmax(0, 1fr) 25px; padding-block: 10px 6px; }
.overview { padding-right: 14px; border-right: 1px solid; }
.map { padding-left: 14px; }
h2 { font-size: 19px; line-height: 26px; }
.overview-body { font-size: 21px; line-height: 29px; white-space: pre-wrap; line-break: anywhere; tab-size: 1; }
.detail { font-size: 15px; align-self: end; text-align: right; }
.map img { width: 100%; height: 100%; object-fit: contain; filter: grayscale(1) brightness(.76) contrast(2); }
.placeholder { display: grid; place-items: center; font-size: 20px; border-block: 1px dashed; }
footer { border-top: 2px solid; display: grid; grid-template-columns: max-content minmax(46px, 1fr) max-content; gap: 12px; align-items: center; font-size: 13px; }
.page-position { justify-self: center; font-size: 14px; }
.status { text-align: right; }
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
  // The left column fits 11 rows of 29px. Allow at most 16 em per
  // estimated row, leaving room for font fallback and edge punctuation.
  let line = 1;
  let width = 0;
  for (const { segment, index } of graphemes.segment(text)) {
    const newline = /^[\r\n]/.test(segment);
    const columns = /\p{Extended_Pictographic}/u.test(segment) ? 2 : 1;
    if (newline || width + columns > 16) {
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
  if (!value) return `<span>${label} —</span>`;
  return `<time datetime="${escape(value)}">${label} ${jst.format(new Date(value))} JST</time>`;
}

function sourceStatus(source: WeatherSource<unknown>) {
  return [source.failed ? "取得失敗" : "", source.stale ? "古い情報" : ""]
    .filter(Boolean)
    .join("・");
}

export function weatherOutlookHtml(
  model: WeatherOutlook,
  parts: readonly string[],
  part: number,
  fontDataBase64?: string,
) {
  const overview = model.overview.value;
  const surface = model.map.value;
  const body = parts[part - 1]?.replace(
    /^(?:[^\S\r\n]*[\r\n])+|(?:[\r\n][^\S\r\n]*)+$/g,
    "",
  );
  const area = overview?.areaName ?? (model.areaUnknown ? "対象地域不明" : "");
  const overviewStatus = sourceStatus(model.overview);
  const mapStatus = sourceStatus(model.map);
  const status = [
    overviewStatus && `概況：${overviewStatus}`,
    mapStatus && `天気図：${mapStatus}`,
  ]
    .filter(Boolean)
    .join("　");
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
<header><h1>WEATHER OUTLOOK</h1><span class="region">${escape(area)}</span>${sourceTime("発表", overview?.reportedAt)}</header>
<div class="panels"><section class="overview"><h2>天気概況</h2>
${body?.trim() ? `<p class="overview-body">${escape(body)}</p>` : `<p class="placeholder">${emptyBody}</p>`}
<p class="detail">${parts.length > 1 ? `${part} / ${parts.length}` : ""}</p></section>
<figure class="map"><h2>日本周辺・実況地上天気図</h2>${map}
<figcaption class="detail">${sourceTime("観測", surface?.observedAt)}</figcaption></figure></div>
<footer><span>${attribution}</span><span class="page-position">${model.position} / ${model.pageCount}</span><span class="status">${status}</span></footer>
</main></body></html>`;
  return fontDataBase64 ? embedDashboardFont(html, fontDataBase64) : html;
}
