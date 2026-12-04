import type { WeatherOutlook } from "../src/render/weather-outlook.ts";
import { demo } from "./dashboard.ts";

const hour = 3_600_000;
const day = 24 * hour;
const headline = "沿岸では、風が強まる見込みです。";
const body =
  "　高気圧に覆われて晴れている所が多くなっています。沿岸では、湿った空気の影響で雲が広がっています。\n\n" +
  "　夜は次第に雲が広がり、ところにより弱い雨が降るでしょう。海上では波がやや高くなる見込みです。";
const continuation =
  "\n\n　翌日は、低気圧が海上を東に進む見込みです。朝まで雨の降る所がありますが、日中はおおむね曇りとなるでしょう。\n" +
  "　午後は内陸から次第に晴れ間が広がる見込みです。朝晩と日中の気温差が大きくなるでしょう。";

export function fixtureWeatherOutlook(
  now: Date,
  position = 2,
  pageCount = 8,
  long = false,
): WeatherOutlook {
  // 11:00 JST is 02:00 UTC. Keep the sample stable between daily issues.
  const report = Math.floor((now.getTime() - 2 * hour) / day) * day + 2 * hour;
  return {
    renderedAt: now.toISOString(),
    device: demo.device,
    position,
    pageCount,
    areaUnknown: false,
    sample: true,
    overview: {
      value: {
        areaCode: "120000",
        areaName: "サンプル地域",
        publishingOffice: "サンプル発表元",
        reportedAt: new Date(report).toISOString(),
        headline,
        body: long ? body + continuation : body,
        sourceUrl: "https://example.com/overview",
      },
      failed: false,
      stale: false,
    },
    map: {
      value: {
        observedAt: new Date(report - 2 * hour).toISOString(),
        imageUrl: "https://example.com/chart.png",
        sourceId: "sample-surface-chart",
        pngBase64: sampleChartPng,
      },
      failed: false,
      stale: false,
    },
  };
}

// One-bit PNG of a schematic chart drawn for the synthetic preview.
const sampleChartPng =
  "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";
