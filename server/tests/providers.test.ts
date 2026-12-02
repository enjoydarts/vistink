import assert from "node:assert/strict";
import { test } from "node:test";
import {
  getForecast,
  presentWeather,
  wmo,
} from "../src/providers/open-meteo.ts";
import { getUsdJpy } from "../src/providers/frankfurter.ts";
import { getUpcoming } from "../src/providers/cycrio.ts";

const uuid = (n: number) => "11111111-1111-4111-8111-11111111111" + n;
const now = new Date("2026-12-02T04:18:00Z");
const fetchJson =
  (
    value: unknown,
    inspect: (url: URL, init?: RequestInit) => void = () => {},
  ) =>
  async (input: string | URL, init?: RequestInit) => {
    inspect(new URL(input), init);
    return Response.json(value);
  };

test("Open-Meteo uses JST timestamps, the containing hourly interval, and seven days from tomorrow", async () => {
  const model = await getForecast(
    { latitude: 35.37, longitude: 140.37 },
    fetchJson(
      {
        timezone: "Asia/Tokyo",
        utc_offset_seconds: 32400,
        current: {
          time: "2026-12-02T13:15",
          temperature_2m: 15,
          weather_code: 0,
          wind_speed_10m: 3.2,
          is_day: 1,
        },
        hourly: {
          time: ["2026-12-02T13:00", "2026-12-02T15:00", "2026-12-02T14:00"],
          precipitation_probability: [2, 50, 30],
        },
        daily: {
          time: [
            "2026-12-02",
            "2026-12-03",
            "2026-12-04",
            "2026-12-05",
            "2026-12-06",
            "2026-12-07",
            "2026-12-08",
            "2026-12-09",
          ],
          weather_code: [0, 2, 3, 71, 48, 9999, 63, 0],
          temperature_2m_max: [17, 16, 15, null, 14, 14, 13, 14],
          temperature_2m_min: [7, 5, 4, 3, 4, null, 5, 6],
        },
      },
      (url) => {
        assert.equal(url.hostname, "api.open-meteo.com");
        assert.equal(url.searchParams.get("forecast_days"), "8");
        assert.equal(url.searchParams.get("timezone"), "Asia/Tokyo");
        assert.equal(url.searchParams.get("wind_speed_unit"), "ms");
        assert.equal(url.searchParams.get("latitude"), "35.37");
      },
    ),
  );
  const display = presentWeather(model, now);
  assert.equal(display.rainChance, 30);
  assert.equal(display.high, 17);
  assert.equal(display.forecast.length, 7);
  assert.equal(display.forecast[0].date, "2026-12-03");
  assert.equal(display.forecast[2].high, null);
  assert.equal(display.forecast[4].icon, "unknown");
  assert.equal(
    presentWeather(model, new Date("2026-12-02T05:00:00Z")).rainChance,
    50,
  );
});

test("every Open-Meteo documented WMO code has a Japanese condition and known icon", () => {
  const groups = {
    sun: [0, 1],
    "partly-cloudy": [2],
    cloud: [3, 45, 48],
    rain: [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99],
    snow: [71, 73, 75, 77, 85, 86],
  };
  for (const [icon, codes] of Object.entries(groups))
    for (const code of codes) {
      assert.equal(wmo(code).icon, icon, String(code));
      assert.notEqual(wmo(code).description, "不明");
    }
  assert.equal(wmo(0, 0).icon, "moon");
  assert.deepEqual(wmo(42), { icon: "unknown", description: "不明" });
});

test("malformed weather arrays or a non-JST response fail closed", async () => {
  await assert.rejects(
    getForecast(
      { latitude: 0, longitude: 0 },
      fetchJson({ timezone: "GMT", current: {}, daily: {}, hourly: {} }),
    ),
  );
});

test("Frankfurter returns the reference date even when the request is made on a holiday", async () => {
  const result = await getUsdJpy(
    fetchJson(
      { date: "2026-11-27", base: "USD", quote: "JPY", rate: 158.418 },
      (url) => {
        assert.equal(
          url.toString(),
          "https://api.frankfurter.dev/v2/rate/usd/jpy",
        );
      },
    ),
  );
  assert.deepEqual(result, {
    rate: 158.418,
    observedAt: "2026-11-27",
    source: "Frankfurter",
    kind: "daily-reference",
  });
  await assert.rejects(
    getUsdJpy(
      fetchJson({ date: "2026-02-31", base: "USD", quote: "JPY", rate: 12 }),
    ),
  );
});

test("Cycrio uses the documented route, selects up to five active renewals and preserves amount strings", async () => {
  const entries = Array.from({ length: 6 }, (_, n) => ({
    subscription_id: uuid(5 - n),
    service: "サービス",
    display_name: null,
    date: n < 3 ? "2026-12-03" : "2026-12-04",
    amount: "5.0000",
    currency: "USD",
    status: "active",
    logo_url: null,
  }));
  const parse = (upcoming: unknown[]) =>
    getUpcoming(
      { origin: "https://cycrio-api.example.invalid", token: "fixture" },
      now,
      fetchJson(
        {
          from: "2026-12-02",
          until: "2027-12-02",
          timezone: "Asia/Tokyo",
          upcoming,
        },
        (url, init) => {
          assert.equal(url.pathname, "/v1/external/subscriptions/upcoming");
          assert.equal(url.searchParams.get("days"), "365");
          assert.equal(
            new Headers(init?.headers).get("authorization"),
            "Bearer fixture",
          );
          assert.equal(init?.redirect, "manual");
        },
      ),
    );
  assert.deepEqual(await parse([]), []);
  const result = await parse([
    ...entries,
    { ...entries[0], subscription_id: uuid(9), status: "ended" },
  ]);
  assert.equal(result.length, 5);
  assert.deepEqual(
    result.map((item) => item.id),
    [3, 4, 5, 0, 1].map(uuid),
  );
  assert.equal(result[0].amountDecimal, "5.0000");
  assert.equal(result[0].initials, "サー");
  assert.equal(
    (await parse([{ ...entries[0], status: "unknown" }]))[0].currency,
    "USD",
  );
});
