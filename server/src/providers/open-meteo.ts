import { calendarDate, jstDate } from "../jst.ts";
import type { ForecastDay, WeatherIcon, WeatherView } from "../render/model.ts";
import {
  isObject,
  nullableNumber,
  providerJson,
  type FetchJson,
} from "./json.ts";

export interface WeatherData {
  current: {
    observedAt: number;
    code: number | null;
    isDay: number | null;
    temperature: number | null;
    wind: number | null;
  };
  hourly: { end: number; chance: number | null }[];
  daily: ForecastDay[];
}

const conditions: Record<number, [WeatherIcon, string]> = {
  0: ["sun", "晴れ"],
  1: ["sun", "快晴に近い"],
  2: ["partly-cloudy", "晴れ時々曇り"],
  3: ["cloud", "曇り"],
  45: ["cloud", "霧"],
  48: ["cloud", "着氷性の霧"],
  51: ["rain", "弱い霧雨"],
  53: ["rain", "霧雨"],
  55: ["rain", "強い霧雨"],
  56: ["rain", "弱い着氷性の霧雨"],
  57: ["rain", "着氷性の霧雨"],
  61: ["rain", "弱い雨"],
  63: ["rain", "雨"],
  65: ["rain", "強い雨"],
  66: ["rain", "弱い着氷性の雨"],
  67: ["rain", "着氷性の雨"],
  71: ["snow", "弱い雪"],
  73: ["snow", "雪"],
  75: ["snow", "強い雪"],
  77: ["snow", "雪あられ"],
  80: ["rain", "弱いにわか雨"],
  81: ["rain", "にわか雨"],
  82: ["rain", "激しいにわか雨"],
  85: ["snow", "弱いにわか雪"],
  86: ["snow", "強いにわか雪"],
  95: ["rain", "雷雨"],
  96: ["rain", "ひょうを伴う雷雨"],
  99: ["rain", "激しいひょうを伴う雷雨"],
};

export function wmo(code: number | null, isDay: number | null = 1) {
  const [icon, description] = (code !== null
    ? conditions[code]
    : undefined) ?? ["unknown", "不明"];
  return {
    icon: icon === "sun" && isDay === 0 ? ("moon" as const) : icon,
    description,
  };
}

function timestamp(value: unknown): number {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/.test(value) ||
    !calendarDate(value.slice(0, 10))
  )
    throw new Error("Invalid Open-Meteo timestamp");
  return Date.parse(value + ":00+09:00");
}

function series(
  section: Record<string, unknown>,
  key: string,
  maximum: number,
): unknown[] {
  const values = section[key];
  if (!Array.isArray(values) || values.length === 0 || values.length > maximum)
    throw new Error("Invalid Open-Meteo series");
  return values;
}

export async function getForecast(
  location: { latitude: number; longitude: number },
  fetcher: FetchJson = fetch,
): Promise<WeatherData> {
  const url = new URL("https://api.open-meteo.com/v1/forecast");
  url.search = new URLSearchParams({
    latitude: String(location.latitude),
    longitude: String(location.longitude),
    timezone: "Asia/Tokyo",
    forecast_days: "8",
    timeformat: "iso8601",
    temperature_unit: "celsius",
    wind_speed_unit: "ms",
    current: "temperature_2m,weather_code,wind_speed_10m,is_day",
    hourly: "precipitation_probability",
    daily: "weather_code,temperature_2m_max,temperature_2m_min",
  }).toString();
  const raw = await providerJson(fetcher, url, 32 * 1024);
  if (
    !isObject(raw) ||
    raw.timezone !== "Asia/Tokyo" ||
    raw.utc_offset_seconds !== 32400 ||
    !isObject(raw.current) ||
    !isObject(raw.hourly) ||
    !isObject(raw.daily)
  ) {
    throw new Error("Invalid Open-Meteo response");
  }
  const { current, hourly, daily } = raw;
  const hours = series(hourly, "time", 192);
  const chances = series(hourly, "precipitation_probability", 192);
  const days = series(daily, "time", 8);
  const highs = series(daily, "temperature_2m_max", 8);
  const lows = series(daily, "temperature_2m_min", 8);
  const codes = series(daily, "weather_code", 8);
  if (
    hours.length !== chances.length ||
    [highs, lows, codes].some((items) => items.length !== days.length)
  ) {
    throw new Error("Mismatched Open-Meteo series");
  }
  return {
    current: {
      observedAt: timestamp(current.time),
      code: nullableNumber(current.weather_code, 0, 99),
      isDay:
        current.is_day === 0 || current.is_day === 1 ? current.is_day : null,
      temperature: nullableNumber(current.temperature_2m, -100, 80),
      wind: nullableNumber(current.wind_speed_10m, 0, 150),
    },
    hourly: hours
      .map((value, index) => ({
        end: timestamp(value),
        chance: nullableNumber(chances[index], 0, 100),
      }))
      .sort((a, b) => a.end - b.end),
    daily: days.map((date, index) => {
      if (!calendarDate(date)) throw new Error("Invalid Open-Meteo date");
      return {
        date,
        icon: wmo(nullableNumber(codes[index], 0, 99)).icon,
        high: nullableNumber(highs[index], -100, 80),
        low: nullableNumber(lows[index], -100, 80),
      };
    }),
  };
}

export function presentWeather(data: WeatherData, now: Date): WeatherView {
  const day = jstDate(now);
  const today = data.daily.find((entry) => entry.date === day);
  const time = now.getTime();
  const age = time - data.current.observedAt;
  const current =
    age >= -15 * 60_000 && age <= 6 * 3_600_000 ? data.current : null;
  const hour = data.hourly.find(
    (entry) => entry.end > time && entry.end - time <= 3_600_000,
  );
  return {
    ...wmo(current?.code ?? null, current?.isDay ?? null),
    outside: current?.temperature ?? null,
    wind: current?.wind ?? null,
    high: today?.high ?? null,
    low: today?.low ?? null,
    rainChance: hour?.chance ?? null,
    forecast: data.daily.filter(
      (entry) => entry.date > day && entry.date <= jstDate(now, 7),
    ),
    source: "Open-Meteo",
  };
}
