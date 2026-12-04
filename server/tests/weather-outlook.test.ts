import assert from "node:assert/strict";
import { test } from "node:test";
import { fixtureWeatherOutlook } from "../fixtures/weather-outlook.ts";
import {
  weatherOutlookHtml,
  weatherOutlookParts,
} from "../src/render/weather-outlook.ts";

const fixture = fixtureWeatherOutlook(new Date("2026-12-04T02:00:00Z"));

test("paginates the original text, including paragraphs and unique headlines", () => {
  const headline = "強風に注意してください。";
  const body = (
    "　雲が広がり、夜遅くには雨の降る所があるでしょう。\n\n" +
    "　沿岸の海上では、うねりを伴って波が高くなる見込みです。\n"
  ).repeat(11);
  const model = {
    ...fixture,
    overview: {
      ...fixture.overview,
      value: { ...fixture.overview.value!, headline, body },
    },
  };
  const parts = weatherOutlookParts(model);
  assert.ok(parts.length > 1);
  assert.equal(parts.join(""), `${headline}\n\n${body}`);
  assert.ok(parts.slice(0, -1).every((part) => /[。\n]$/.test(part)));

  model.overview.value.body = `${headline}\n\n${body}`;
  assert.equal(weatherOutlookParts(model).join(""), model.overview.value.body);
});

test("keeps all characters of a sentence that exceeds a page", () => {
  const body = "あア𠮷".repeat(1000);
  const parts = weatherOutlookParts({
    ...fixture,
    overview: {
      ...fixture.overview,
      value: { ...fixture.overview.value!, headline: "", body },
    },
  });
  assert.ok(parts.length > 2 && parts.length <= 254);
  assert.equal(parts.join(""), body);
  assert.ok(parts.every((part) => part.isWellFormed()));
});

test("long runs of source whitespace do not create empty display pages", () => {
  const body = "文章のはじまり。\n" + "　\n".repeat(40) + "　文章のおわり。";
  const model = {
    ...fixture,
    overview: {
      ...fixture.overview,
      value: { ...fixture.overview.value!, headline: "", body },
    },
  };
  const parts = weatherOutlookParts(model);
  assert.equal(parts.join(""), body);
  assert.ok(parts.every((part) => part.trim()));
  assert.match(
    weatherOutlookHtml(model, parts, parts.length),
    /<p class="overview-body">　文章のおわり。<\/p>/,
  );
});

test("shows the render time separately from the independent JST source times", () => {
  const parts = weatherOutlookParts(fixture);
  const html = weatherOutlookHtml(fixture, parts, 1);
  assert.match(html, /発表 12\/04 11:00 JST/);
  assert.match(html, /観測 12\/04 09:00 JST/);
  assert.match(html, /更新 2026\/12\/04 11:00/);
  assert.match(html, /2 \/ 8/);
  assert.match(html, /サンプル・模擬天気図/);
  const attributed = weatherOutlookHtml(
    { ...fixture, sample: false },
    parts,
    1,
  );
  assert.match(attributed, /出典：気象庁/);
  assert.match(attributed, /表示用に加工/);
  const rerendered = weatherOutlookHtml(
    { ...fixture, renderedAt: "2026-12-04T02:59:00Z" },
    parts,
    1,
  );
  assert.match(rerendered, /発表 12\/04 11:00 JST/);
  assert.match(rerendered, /観測 12\/04 09:00 JST/);
  assert.match(rerendered, /更新 2026\/12\/04 11:59/);
});

test("renders blank overview and map fallback independently", () => {
  const unknown = {
    ...fixture,
    areaUnknown: true,
    overview: { value: null, failed: false, stale: false },
    map: { ...fixture.map, failed: true, stale: true },
  };
  const html = weatherOutlookHtml(unknown, weatherOutlookParts(unknown), 1);
  assert.match(html, /対象地域不明/);
  assert.match(html, /実況地上天気図<span class="status">取得失敗・古い情報/);
  assert.match(html, /data:image\/png;base64,/);
  const blank = {
    ...fixture,
    overview: {
      ...fixture.overview,
      value: { ...fixture.overview.value!, body: "\n　\n", headline: "" },
    },
    map: { value: null, failed: true, stale: false },
  };
  assert.deepEqual(weatherOutlookParts(blank), [""]);
  const noMap = weatherOutlookHtml(blank, weatherOutlookParts(blank), 1);
  assert.match(noMap, /概況本文なし/);
  assert.match(noMap, /実況地上天気図<span class="status">取得失敗/);
  assert.doesNotMatch(noMap, /data:image\/png;base64,/);
});
