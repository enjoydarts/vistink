import assert from "node:assert/strict";
import { test } from "node:test";
import { demo, stress } from "../fixtures/dashboard.ts";
import { dashboardHtml } from "../src/render/dashboard.ts";

test("renders Japanese date, five market indices and five subscription columns", () => {
  const html = dashboardHtml(demo);
  for (const name of ["日経平均", "S&amp;P 500", "NASDAQ", "SOX", "VIX"]) {
    assert.ok(html.includes(`>${name}</`), `missing ${name}`);
  }
  assert.match(html, /51,240\.00/);
  assert.match(html, /\+417\.00/);
  assert.match(
    html,
    /2026年（令和8年）12月2日 <span class="weekday">水曜日<\/span>/,
  );
  assert.match(html, /更新 2026\/12\/02 19:30/);
  assert.match(html, /Vistink v0\.1\.0/);
  assert.match(html, /¥33,600/);
  assert.match(html, /\$25\.00/);
  assert.match(html, /降水確率<small>（次の1h）<\/small>/);
  assert.doesNotMatch(html, /翌日から7日間の予報/);
  assert.equal(html.match(/class="renewal"/g)?.length, 5);
  assert.doesNotMatch(html, /<script/);
});

test("the Gregorian date and era year change together at midnight in JST", () => {
  const header = (renderedAt: string) => dashboardHtml({ ...demo, renderedAt });
  assert.match(header("2019-04-30T14:59:00Z"), /2019年（平成31年）4月30日/);
  assert.match(header("2019-04-30T15:00:00Z"), /2019年（令和元年）5月1日/);
});

test("keeps missing values and escapes untrusted display strings", () => {
  const html = dashboardHtml({ ...stress, location: "<img src=x>" });
  assert.match(html, /192\.0\.2\.245/);
  assert.match(html, /EUR\s+1,234,567\.89/);
  assert.match(html, /XAF\s+9,007,199,254,740,991/);
  assert.match(html, /−18°/);
  assert.match(html, /--/);
  assert.match(html, /&lt;img/);
  assert.doesNotMatch(html, /<img/);
});

test("renders weather and renewals without provider labels in the device image", () => {
  assert.ok("items" in demo.weather);
  const html = dashboardHtml({
    ...demo,
    weather: {
      ...demo.weather,
      items: { ...demo.weather.items, source: "Open-Meteo" },
    },
  });
  assert.equal(html.includes("天気 Open-Meteo"), false);
  assert.equal(html.includes(">Cycrio<"), false);
  assert.match(html, /降水確率<small>（現在の時間帯）<\/small>/);
  assert.match(html, /サブスクリプション更新予定/);
  assert.match(html, /\$5\.00/);
});

test("shows missing precipitation and wind readings without units", () => {
  assert.ok("items" in stress.weather);
  const html = dashboardHtml({
    ...stress,
    weather: {
      ...stress.weather,
      items: { ...stress.weather.items, wind: null },
    },
  });
  assert.match(html, /降水確率<small>[^<]+<\/small><\/dt><dd>--<\/dd>/);
  assert.match(html, /風速<\/dt><dd>--<\/dd>/);
});

test("distinguishes empty, stale, unavailable and unconfigured data", () => {
  assert.match(
    dashboardHtml({ ...demo, renewals: { status: "ready", items: [] } }),
    /更新予定なし/,
  );
  assert.match(
    dashboardHtml({ ...demo, renewals: { status: "stale", items: [] } }),
    /古い情報/,
  );
  assert.match(
    dashboardHtml({ ...demo, renewals: { status: "unavailable" } }),
    /取得不可/,
  );
  assert.match(
    dashboardHtml({ ...demo, renewals: { status: "unconfigured" } }),
    /未設定/,
  );
});
