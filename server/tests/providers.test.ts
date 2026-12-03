import assert from "node:assert/strict";
import { test } from "node:test";
import {
  getForecast,
  presentWeather,
  wmo,
} from "../src/providers/open-meteo.ts";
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

test("Open-Meteo uses JST timestamps and the containing hourly interval across midnight", async () => {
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
          time: [
            "2026-12-02T13:00",
            "2026-12-02T15:00",
            "2026-12-02T14:00",
            "2026-12-03T00:00",
            "2026-12-03T01:00",
          ],
          precipitation_probability: [2, 50, 30, 65, 70],
        },
        daily: {
          time: ["2026-12-02", "2026-12-03"],
          temperature_2m_max: [17, 16],
          temperature_2m_min: [7, 5],
        },
      },
      (url) => {
        assert.equal(url.hostname, "api.open-meteo.com");
        assert.equal(url.searchParams.get("forecast_days"), "2");
        assert.equal(
          url.searchParams.get("daily"),
          "temperature_2m_max,temperature_2m_min",
        );
        assert.equal(url.searchParams.get("timezone"), "Asia/Tokyo");
        assert.equal(url.searchParams.get("wind_speed_unit"), "ms");
        assert.equal(url.searchParams.get("latitude"), "35.37");
      },
    ),
  );
  const display = presentWeather(model, now);
  assert.equal(display.rainChance, 30);
  assert.equal(display.high, 17);
  assert.equal("forecast" in display, false);
  assert.equal(
    presentWeather(model, new Date("2026-12-02T05:00:00Z")).rainChance,
    50,
  );
  const beforeMidnight = presentWeather(
    model,
    new Date("2026-12-02T14:59:00Z"),
  );
  assert.equal(beforeMidnight.rainChance, 65);
  assert.equal(beforeMidnight.high, 17);
  const afterMidnight = presentWeather(model, new Date("2026-12-02T15:10:00Z"));
  assert.equal(afterMidnight.rainChance, 70);
  assert.equal(afterMidnight.high, 16);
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
